// Encodes rows back into a WDB3 to WDC5 file. The layout of the original file is kept (format,
// flags, field sizes, compression of each column, sections); what depends on the values is
// rebuilt: bit widths that became too small, pallets, common values, string tables, ID lists,
// copy tables, offset maps and relationship maps. Follows DBCD's writers (MIT).
import { signedBits, unsignedBits, writeBits } from '../bits.js';
import { DbcError } from '../errors.js';
import { decodeUtf8, encodeUtf8, type StringPool } from '../strings.js';
import {
  COMMON,
  FLAG_SECONDARY_KEY,
  FLAG_SPARSE,
  IMMEDIATE,
  NONE,
  PALLET,
  PALLET_ARRAY,
  SIGNED_IMMEDIATE,
  type ColumnMeta,
  type Db2Layout,
  emptySection,
  sectionHeader,
  type SectionData,
  type SectionHeader,
} from './layout.js';
import {
  concat,
  type CanonicalColumn,
  type FieldPlan,
  type ModernTable,
  type RowInfo,
} from './read.js';

/** What the writer needs from an open table: its original layout and its current rows. */
export interface ModernSource extends Omit<ModernTable, 'rows' | 'info' | 'pool'> {
  rows: readonly Uint8Array[];
  info: readonly RowInfo[];
  pool: StringPool;
}

const OLD = new Set(['WDB3', 'WDB4', 'WDB5', 'WDB6']);

/** Grows as bytes are appended. */
class Out {
  private parts: Uint8Array[] = [];
  length = 0;

  bytes(data: Uint8Array): this {
    this.parts.push(data);
    this.length += data.length;
    return this;
  }

  // Takes an array: spreading a large list into arguments overflows the stack.
  u32s(values: readonly number[]): this {
    const b = new Uint8Array(values.length * 4);
    const dv = new DataView(b.buffer);
    values.forEach((v, i) => dv.setUint32(i * 4, v >>> 0, true));
    return this.bytes(b);
  }

  u32(...values: number[]): this {
    return this.u32s(values);
  }

  u16(...values: number[]): this {
    const b = new Uint8Array(values.length * 2);
    const dv = new DataView(b.buffer);
    values.forEach((v, i) => dv.setUint16(i * 2, v & 0xffff, true));
    return this.bytes(b);
  }

  u64(value: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, value, true);
    return this.bytes(b);
  }

  done(): Uint8Array {
    return concat(this.parts);
  }
}

/**
 * Interns strings into a block. It starts from the original block of the file, so strings that
 * are still there keep their offsets, or from a single empty string.
 */
class StringTable {
  private readonly offsets = new Map<string, number>();
  private readonly parts: Uint8Array[] = [];
  size = 0;

  constructor(original: Uint8Array | undefined) {
    if (!original || original.length === 0) return;
    this.parts.push(original);
    this.size = original.length;
    let start = 0;
    while (start < original.length) {
      let end = original.indexOf(0, start);
      if (end < 0) {
        // An unterminated last string: terminate it so appended strings stay separate.
        this.parts.push(new Uint8Array(1));
        this.size++;
        end = original.length;
      }
      const text = decodeUtf8(original.subarray(start, end));
      if (!this.offsets.has(text)) this.offsets.set(text, start);
      start = end + 1;
    }
  }

  offset(text: string): number {
    const known = this.offsets.get(text);
    if (known !== undefined) return known;
    const bytes = encodeUtf8(text);
    const entry = new Uint8Array(bytes.length + 1);
    entry.set(bytes);
    const at = this.size;
    this.offsets.set(text, at);
    this.parts.push(entry);
    this.size += entry.length;
    return at;
  }

  bytes(): Uint8Array {
    return concat(this.parts);
  }
}

function readRaw(
  row: Uint8Array,
  column: CanonicalColumn,
  e: number,
  signed: boolean,
): number | bigint {
  const dv = new DataView(row.buffer, row.byteOffset, row.byteLength);
  const at = column.offset + e * column.size;
  const size = column.size;
  if (size === 8) {
    const v = dv.getBigUint64(at, true);
    return signed ? BigInt.asIntN(64, v) : v;
  }
  const v = size === 4 ? dv.getUint32(at, true) : size === 2 ? dv.getUint16(at, true) : row[at]!;
  return signed && v >= 2 ** (size * 8 - 1) ? v - 2 ** (size * 8) : v;
}

function isSignedType(column: CanonicalColumn): boolean {
  return column.type.startsWith('int');
}

/** Raw 32-bit pattern of an element, as pallets and common data store it. */
function raw32(row: Uint8Array, column: CanonicalColumn, e: number): number {
  return Number(BigInt.asUintN(32, BigInt(readRaw(row, column, e, false))));
}

interface Storage {
  plan: FieldPlan;
  meta?: ColumnMeta;
  /** Bits the field takes in a record. */
  bits: number;
  width: number;
  palette?: number[][];
  paletteIndex?: Map<string, number>;
  common?: Map<number, number>;
}

interface OutSection {
  source: SectionData;
  header: SectionHeader;
  records: number[];
  copies: [number, number][];
}

export function encodeModern(t: ModernSource): Uint8Array {
  const l = t.layout;
  if (!OLD.has(l.format) && l.columnMeta.length !== l.fieldCount) {
    throw new DbcError(
      'UNSUPPORTED',
      'This empty table has no column descriptions, so rows cannot be written to it',
    );
  }
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const id = (row: Uint8Array) => (t.idColumn ? Number(readRaw(row, t.idColumn, 0, true)) : 0);
  const ids = t.rows.map(id);

  // Rows go back to their section; copies stay copies while they still match their source.
  // New rows join the first section that is not encrypted.
  const sectioned = !OLD.has(l.format) && l.format !== 'WDC1';
  const outs: OutSection[] = (sectioned ? l.sections : l.sections.slice(0, 1)).map((s) => ({
    source: s,
    header: { ...s.header },
    records: [],
    copies: [],
  }));
  let fallback = outs.findIndex((o) => !o.source.skipped && o.header.tactKeyLookup === 0n);
  const keys = outs.map(() => new Map<string, number>());
  t.rows.forEach((row, i) => {
    let s = t.info[i]!.section;
    if (s < 0 || outs[s]!.source.skipped) {
      if (fallback < 0) {
        if (l.format === 'WDC2' || l.format === 'CLS1') {
          throw new DbcError('UNSUPPORTED', 'Every section is encrypted: new rows have no place');
        }
        fallback = outs.length;
        const header = sectionHeader(0, 0);
        outs.push({ source: emptySection(header), header, records: [], copies: [] });
        keys.push(new Map());
      }
      s = fallback;
    }
    const key = contentKey(row, [
      t.idColumn,
      (l.flags & FLAG_SECONDARY_KEY) !== 0 && OLD.has(l.format) ? t.relationColumn : undefined,
    ]);
    const source = keys[s]!.get(key);
    if (t.info[i]!.copy && source !== undefined) {
      outs[s]!.copies.push([ids[i]!, ids[source]!]);
    } else {
      outs[s]!.records.push(i);
      if (!keys[s]!.has(key)) keys[s]!.set(key, i);
    }
  });
  const regular = outs.flatMap((o) => o.records);

  const storage = planStorage(t, regular, ids);
  const changed = storage.some(
    (s) =>
      s.meta &&
      s.meta.compression !== NONE &&
      s.meta.compression !== COMMON &&
      s.width !== s.meta.b,
  );
  const columnMeta = l.columnMeta.map((m) => ({ ...m }));
  let recordSize = l.recordSize;
  let packedDataOffset = l.packedDataOffset;
  const fieldMeta = l.fieldMeta.map((m) => ({ ...m }));
  if (changed) {
    let bit = 0;
    let packedBit = 0;
    packedDataOffset = -1;
    storage.forEach((s, f) => {
      const m = columnMeta[f]!;
      const packed = m.compression !== NONE && m.compression !== COMMON;
      if (packed && packedDataOffset < 0) packedDataOffset = Math.ceil(bit / 8);
      m.recordOffset = bit;
      if (packed) {
        m.a = packedBit;
        packedBit += s.bits;
      }
      fieldMeta[f]!.offset = bit >> 3;
      bit += s.bits;
    });
    packedDataOffset = Math.max(0, packedDataOffset);
    recordSize = Math.ceil(bit / 8);
  }
  storage.forEach((s, f) => {
    const m = columnMeta[f];
    if (!m) return;
    if (m.compression !== NONE) m.size = s.bits;
    if (m.compression === IMMEDIATE || m.compression === SIGNED_IMMEDIATE) m.b = s.width;
    if (m.compression === PALLET || m.compression === PALLET_ARRAY) {
      m.b = s.width;
      m.additionalDataSize = s.palette!.reduce((n, p) => n + p.length * 4, 0);
    }
    if (m.compression === COMMON) m.additionalDataSize = s.common!.size * 8;
  });

  // Totals over the output sections, for the string offsets of WDC2 and later.
  const sectionCounts = outs.map((o) =>
    o.source.skipped ? o.header.recordCount : o.records.length,
  );
  const totalRecords = sectionCounts.reduce((a, b) => a + b, 0);
  const relative = !sparse && sectioned;
  const wdc2Strings = l.format === 'WDC2' || l.format === 'CLS1';
  const singleTable = new StringTable(l.sections[0]?.strings);
  // A new string block starts with an empty string, as Blizzard's do.
  if (singleTable.size === 0 && t.plans.some((p) => p.isString)) singleTable.offset('');
  let stringsBefore = 0;
  let recordsBefore = 0;

  const encoded: EncodedSection[] = outs.map((o, k) => {
    if (o.source.skipped) {
      const placeholder = placeholderBytes(l, o.source, recordSize);
      const e: EncodedSection = {
        out: o,
        records: new Uint8Array(0),
        sizes: [],
        strings: new Uint8Array(0),
        placeholder,
      };
      stringsBefore += o.header.stringTableSize;
      recordsBefore += sectionCounts[k]!;
      return e;
    }
    const table = relative ? new StringTable(o.source.strings) : singleTable;
    const parts: Uint8Array[] = [];
    const sizes: number[] = [];
    o.records.forEach((rowIndex, r) => {
      const row = t.rows[rowIndex]!;
      const bytes = encodeRecord(t, storage, row, sparse, recordSize, (text, byteInRecord) => {
        if (!relative) return table.offset(text);
        // WDC3+ store 0 for an empty string; WDC2 points at one.
        if (text === '' && !wdc2Strings) return 0;
        const position = stringsBefore + table.offset(text) + totalRecords * recordSize;
        return position - ((recordsBefore + r) * recordSize + byteInRecord);
      });
      parts.push(bytes);
      sizes.push(bytes.length);
    });
    const e: EncodedSection = {
      out: o,
      records: concat(parts),
      sizes,
      strings: relative ? table.bytes() : new Uint8Array(0),
    };
    if (relative) stringsBefore += e.strings.length;
    recordsBefore += sectionCounts[k]!;
    return e;
  });
  if (!relative && !sparse) encoded[0]!.strings = singleTable.bytes();

  let minId = 0;
  let maxId = 0;
  if (ids.length > 0) {
    minId = ids.reduce((a, b) => Math.min(a, b));
    maxId = ids.reduce((a, b) => Math.max(a, b));
  }
  // The IDs of skipped encrypted sections are unknown: keep the range the file declared.
  if (l.sections.some((s) => s.skipped)) {
    minId = ids.length > 0 ? Math.min(minId, l.minId) : l.minId;
    maxId = Math.max(maxId, l.maxId);
  }
  const ctx: WriteContext = {
    t,
    storage,
    columnMeta,
    fieldMeta,
    recordSize,
    packedDataOffset,
    minId,
    maxId,
    ids,
    totalRecords,
  };
  if (OLD.has(l.format)) return writeOld(ctx, encoded[0]!);
  if (l.format === 'WDC1') return writeWdc1(ctx, encoded[0]!);
  return writeSectioned(ctx, encoded);
}

interface WriteContext {
  t: ModernSource;
  storage: Storage[];
  columnMeta: ColumnMeta[];
  fieldMeta: { bits: number; offset: number }[];
  recordSize: number;
  packedDataOffset: number;
  minId: number;
  maxId: number;
  ids: number[];
  totalRecords: number;
}

interface EncodedSection {
  out: OutSection;
  records: Uint8Array;
  sizes: number[];
  strings: Uint8Array;
  placeholder?: Uint8Array;
}

// Canonical row bytes without the ID, to recognize copies.
function contentKey(row: Uint8Array, skip: (CanonicalColumn | undefined)[]): string {
  const copy = row.slice();
  for (const c of skip) if (c) copy.fill(0, c.offset, c.offset + c.size);
  return copy.join(',');
}

function planStorage(t: ModernSource, regular: number[], ids: number[]): Storage[] {
  const l = t.layout;
  return t.plans.map((plan, f): Storage => {
    const column = plan.column;
    const meta = l.columnMeta[f];
    const s: Storage = { plan, bits: 0, width: plan.bits };
    if (meta) s.meta = meta;
    if (plan.kind === 'common' || plan.kind === 'wdb6common') {
      const fallback = plan.kind === 'common' ? meta!.a : 0;
      s.common = new Map();
      for (const i of regular) {
        const value = raw32(t.rows[i]!, column, 0);
        if (value !== fallback >>> 0) s.common.set(ids[i]!, value);
      }
      return s;
    }
    if (plan.kind === 'pallet' || plan.kind === 'palletArray') {
      // The original pallet stays as it is, so indexes do not move; new values are appended.
      const original = l.pallets[f]!;
      const palette: number[][] = [];
      const index = new Map<string, number>();
      const add = (tuple: number[], always: boolean) => {
        const key = tuple.join(',');
        if (!index.has(key)) index.set(key, palette.length);
        else if (!always) return;
        palette.push(tuple);
      };
      for (let p = 0; p + column.count <= original.length; p += column.count) {
        add(original.slice(p, p + column.count), true);
      }
      for (const i of regular) {
        add(
          Array.from({ length: column.count }, (_, e) => raw32(t.rows[i]!, column, e)),
          false,
        );
      }
      s.palette = palette;
      s.paletteIndex = index;
      s.width = Math.max(meta!.b, unsignedBits(Math.max(0, palette.length - 1)));
      s.bits = s.width;
      return s;
    }
    if (meta && (meta.compression === IMMEDIATE || meta.compression === SIGNED_IMMEDIATE)) {
      let needed = 0;
      for (const i of regular) {
        const v = readRaw(t.rows[i]!, column, 0, plan.signed);
        needed = Math.max(needed, plan.signed ? signedBits(v) : unsignedBits(v));
      }
      s.width = Math.max(meta.b, needed);
    } else if (!plan.isString && s.width < column.size * 8) {
      checkFits(t, plan, regular);
    }
    s.bits = plan.isString && (l.flags & FLAG_SPARSE) !== 0 ? 0 : s.width * column.count;
    return s;
  });
}

// Fixed-width fields (WDB5/WDB6 byte sizes, WDC1+ uncompressed fields) cannot grow.
function checkFits(t: ModernSource, plan: FieldPlan, regular: number[]): void {
  const column = plan.column;
  const signed = isSignedType(column);
  const max = 2n ** BigInt(plan.bits);
  const min = signed ? -(max / 2n) : 0n;
  for (const i of regular) {
    for (let e = 0; e < column.count; e++) {
      const v = BigInt(readRaw(t.rows[i]!, column, e, signed));
      if (v >= max || v < min) {
        throw new DbcError(
          'BAD_VALUE',
          `${column.name} = ${v} does not fit the ${plan.bits} bits the file stores it in`,
        );
      }
    }
  }
}

function encodeRecord(
  t: ModernSource,
  storage: Storage[],
  row: Uint8Array,
  sparse: boolean,
  recordSize: number,
  stringOffset: (text: string, byteInRecord: number) => number,
): Uint8Array {
  // Sparse records hold their strings inline, so their size depends on the row.
  const inline: Uint8Array[] = [];
  let size = recordSize;
  if (sparse) {
    size = 0;
    for (const s of storage) {
      const column = s.plan.column;
      if (s.plan.kind === 'common' || s.plan.kind === 'wdb6common') continue;
      if (!s.plan.isString) {
        size += s.bits;
        continue;
      }
      for (let e = 0; e < column.count; e++) {
        const bytes = encodeUtf8(t.pool.read(Number(readRaw(row, column, e, false))));
        inline.push(bytes);
        size += (bytes.length + 1) * 8;
      }
    }
    size = Math.ceil(size / 8);
  }
  const out = new Uint8Array(size);
  let bit = 0;
  let next = 0;
  for (const s of storage) {
    const column = s.plan.column;
    if (s.plan.kind === 'common' || s.plan.kind === 'wdb6common') continue;
    if (s.palette) {
      const tuple = Array.from({ length: column.count }, (_, e) => raw32(row, column, e));
      writeBits(out, bit, s.width, s.paletteIndex!.get(tuple.join(','))!);
      bit += s.width;
      continue;
    }
    for (let e = 0; e < column.count; e++) {
      if (s.plan.isString && sparse) {
        const bytes = inline[next++]!;
        out.set(bytes, bit >> 3);
        bit += (bytes.length + 1) * 8;
        continue;
      }
      let value: number | bigint = readRaw(row, column, e, false);
      if (s.plan.isString) value = stringOffset(t.pool.read(Number(value)), bit >> 3);
      writeBits(out, bit, s.width, value);
      bit += s.width;
    }
  }
  return out;
}

// An encrypted section that was not read is written back zero-filled, with its sizes.
function placeholderBytes(l: Db2Layout, s: SectionData, recordSize: number): Uint8Array {
  const h = s.header;
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const wdc2 = l.format === 'WDC2' || l.format === 'CLS1';
  let size = sparse
    ? h.sparseTableOffset - h.fileOffset
    : h.recordCount * recordSize + h.stringTableSize;
  size += h.indexDataSize + h.parentLookupDataSize;
  if (wdc2) size += h.copyTableSize + (sparse ? (l.maxId - l.minId + 1) * 6 : 0);
  else size += h.copyTableCount * 8 + h.offsetMapIdCount * 10;
  return new Uint8Array(size);
}

function relationOf(ctx: WriteContext, rowIndex: number): number {
  const c = ctx.t.relationColumn;
  return c ? Number(readRaw(ctx.t.rows[rowIndex]!, c, 0, true)) : 0;
}

// Records without a relation (0) get no entry, as a missing entry reads as 0.
function relationMap(ctx: WriteContext, records: number[], byId: boolean): Uint8Array {
  if (!ctx.t.relationColumn) return new Uint8Array(0);
  const entries: [number, number][] = [];
  records.forEach((i, r) => {
    const value = relationOf(ctx, i);
    if (value !== 0) entries.push([value, byId ? ctx.ids[i]! : r]);
  });
  if (entries.length === 0) return new Uint8Array(0);
  let min = entries[0]![0];
  let max = min;
  for (const [v] of entries) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return new Out().u32(entries.length, min, max).u32s(entries.flat()).done();
}

function idList(ctx: WriteContext, records: number[]): Uint8Array {
  return new Out().u32s(records.map((i) => ctx.ids[i]!)).done();
}

function copyTable(copies: [number, number][]): Uint8Array {
  return new Out().u32s(copies.flat()).done();
}

// Offset map of WDB3 to WDC2 sparse tables: one entry per ID from minId to maxId.
function offsetMap(ctx: WriteContext, e: EncodedSection, recordsStart: number): Uint8Array {
  const count = ctx.maxId - ctx.minId + 1;
  const out = new Uint8Array(Math.max(0, count) * 6);
  const dv = new DataView(out.buffer);
  const at = new Map<number, [number, number]>();
  let offset = recordsStart;
  e.out.records.forEach((i, r) => {
    at.set(ctx.ids[i]!, [offset, e.sizes[r]!]);
    offset += e.sizes[r]!;
  });
  for (const [id, source] of e.out.copies) at.set(id, at.get(source)!);
  for (const [id, [o, size]] of at) {
    dv.setUint32((id - ctx.minId) * 6, o, true);
    dv.setUint16((id - ctx.minId) * 6 + 4, size, true);
  }
  return out;
}

function columnMetaBytes(ctx: WriteContext): Uint8Array {
  const out = new Out();
  for (const m of ctx.columnMeta) {
    out.u16(m.recordOffset, m.size).u32(m.additionalDataSize, m.compression, m.a, m.b, m.c);
  }
  return out.done();
}

function palletBytes(ctx: WriteContext): Uint8Array {
  const out = new Out();
  const order = ctx.columnMeta.map((_, i) => i);
  if (ctx.t.layout.format === 'WDC5') {
    order.sort(
      (x, y) =>
        Number(ctx.columnMeta[x]!.compression === PALLET_ARRAY) -
          Number(ctx.columnMeta[y]!.compression === PALLET_ARRAY) || x - y,
    );
  }
  for (const f of order) {
    const palette = ctx.storage[f]!.palette;
    if (palette) out.u32s(palette.flat());
  }
  return out.done();
}

function commonBytes(ctx: WriteContext): Uint8Array {
  const out = new Out();
  ctx.storage.forEach((s) => {
    if (s.plan.kind !== 'common') return;
    for (const [id, value] of s.common!) out.u32(id, value);
  });
  return out.done();
}

function fieldMetaBytes(ctx: WriteContext): Uint8Array {
  const out = new Out();
  for (const m of ctx.fieldMeta) out.u16(m.bits, m.offset);
  return out.done();
}

const WDB6_COMMON_BYTES = [4, 2, 1, 4, 4];

function wdb6CommonBytes(ctx: WriteContext): Uint8Array {
  const l = ctx.t.layout;
  if (l.commonTypes.length === 0) return new Uint8Array(0);
  const out = new Out().u32(l.commonTypes.length);
  l.commonTypes.forEach((type, f) => {
    const common = ctx.storage[f]?.common ?? new Map<number, number>();
    out.u32(common.size).bytes(Uint8Array.of(type));
    const bytes = l.commonAligned ? 4 : (WDB6_COMMON_BYTES[type] ?? 4);
    for (const [id, value] of common) {
      const b = new Uint8Array(4 + bytes);
      const dv = new DataView(b.buffer);
      dv.setInt32(0, id, true);
      if (bytes === 1) dv.setUint8(4, value);
      else if (bytes === 2) dv.setUint16(4, value, true);
      else dv.setUint32(4, value, true);
      out.bytes(b);
    }
  });
  return out.done();
}

function foreignKeys(ctx: WriteContext): Uint8Array {
  const count = ctx.maxId - ctx.minId + 1;
  const out = new Uint8Array(Math.max(0, count) * 4);
  const dv = new DataView(out.buffer);
  ctx.ids.forEach((id, i) => dv.setInt32((id - ctx.minId) * 4, relationOf(ctx, i), true));
  return out;
}

function writeOld(ctx: WriteContext, e: EncodedSection): Uint8Array {
  const l = ctx.t.layout;
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const recordCount = e.out.records.length;
  const fk = l.flags & FLAG_SECONDARY_KEY ? foreignKeys(ctx) : new Uint8Array(0);
  const ids = ctx.t.idList ? idList(ctx, e.out.records) : new Uint8Array(0);
  const copies = sparse ? new Uint8Array(0) : copyTable(e.out.copies);
  const common = l.format === 'WDB6' ? wdb6CommonBytes(ctx) : new Uint8Array(0);
  const meta = l.format === 'WDB3' || l.format === 'WDB4' ? new Uint8Array(0) : fieldMetaBytes(ctx);
  const headerSize = { WDB3: 48, WDB4: 52, WDB5: 48, WDB6: 56 }[l.format as 'WDB3'] + meta.length;
  const recordsStart =
    headerSize +
    (l.format === 'WDB3' && sparse ? Math.max(0, ctx.maxId - ctx.minId + 1) * 6 + fk.length : 0);
  const map = sparse ? offsetMap(ctx, e, recordsStart) : new Uint8Array(0);
  const stringTableSize = sparse
    ? l.format === 'WDB3'
      ? 0
      : headerSize + e.records.length
    : e.strings.length;

  const out = new Out()
    .bytes(l.magic)
    .u32(recordCount, l.fieldCount, ctx.recordSize, stringTableSize, l.tableHash);
  if (l.format === 'WDB3' || l.format === 'WDB4') out.u32(l.build, l.timestamp);
  else out.u32(l.layoutHash);
  out.u32(ctx.minId, ctx.maxId, l.locale, copies.length);
  if (l.format === 'WDB4') out.u32(l.flags);
  else if (l.format !== 'WDB3') out.u16(l.flags, l.idIndex);
  if (l.format === 'WDB6') out.u32(l.totalFieldCount, common.length);
  out.bytes(meta);
  if (l.format === 'WDB3') {
    out.bytes(map).bytes(fk).bytes(e.records).bytes(e.strings).bytes(ids).bytes(copies);
    return out.done();
  }
  out.bytes(e.records);
  if (sparse) out.bytes(map);
  else out.bytes(e.strings);
  return out.bytes(fk).bytes(ids).bytes(copies).bytes(common).done();
}

function writeWdc1(ctx: WriteContext, e: EncodedSection): Uint8Array {
  const l = ctx.t.layout;
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const ids = ctx.t.idList ? idList(ctx, e.out.records) : new Uint8Array(0);
  const copies = sparse ? new Uint8Array(0) : copyTable(e.out.copies);
  const meta = fieldMetaBytes(ctx);
  const columns = columnMetaBytes(ctx);
  const pallets = palletBytes(ctx);
  const commons = commonBytes(ctx);
  const relations = relationMap(ctx, e.out.records, false);
  const recordsStart = 84 + meta.length;
  const map = sparse ? offsetMap(ctx, e, recordsStart) : new Uint8Array(0);
  const out = new Out()
    .bytes(l.magic)
    .u32(e.out.records.length, l.fieldCount, ctx.recordSize, e.strings.length, l.tableHash)
    .u32(l.layoutHash, ctx.minId, ctx.maxId, l.locale, copies.length)
    .u16(l.flags, l.idIndex)
    .u32(l.totalFieldCount, ctx.packedDataOffset, l.lookupColumnCount)
    .u32(sparse ? recordsStart + e.records.length : 0, ids.length, columns.length)
    .u32(commons.length, pallets.length, relations.length);
  return out
    .bytes(meta)
    .bytes(e.records)
    .bytes(sparse ? map : e.strings)
    .bytes(ids)
    .bytes(copies)
    .bytes(columns)
    .bytes(pallets)
    .bytes(commons)
    .bytes(relations)
    .done();
}

function writeSectioned(ctx: WriteContext, sections: EncodedSection[]): Uint8Array {
  const l = ctx.t.layout;
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const wdc2 = l.format === 'WDC2' || l.format === 'CLS1';
  const wdc4 = l.format === 'WDC4' || l.format === 'WDC5';
  const meta = fieldMetaBytes(ctx);
  const columns = columnMetaBytes(ctx);
  const pallets = palletBytes(ctx);
  const commons = commonBytes(ctx);
  const encrypted = new Out();
  if (wdc4) {
    for (const e of sections) {
      if (e.out.header.tactKeyLookup === 0n) continue;
      const list = e.out.source.encryptedIds!;
      encrypted.u32(list.length).u32s(list);
    }
  }
  const headerSize = l.format === 'WDC5' ? 204 : 72;
  const sectionHeaderSize = wdc2 ? 36 : 40;
  let offset =
    headerSize +
    sections.length * sectionHeaderSize +
    meta.length +
    columns.length +
    pallets.length +
    commons.length +
    encrypted.length;

  const headers: SectionHeader[] = [];
  const bodies: Uint8Array[] = [];
  for (const e of sections) {
    const h = { ...e.out.header, fileOffset: offset };
    if (e.placeholder) {
      h.sparseTableOffset = sparse
        ? offset + (e.out.header.sparseTableOffset - e.out.header.fileOffset)
        : 0;
      headers.push(h);
      bodies.push(e.placeholder);
      offset += e.placeholder.length;
      continue;
    }
    const records = e.out.records;
    const relationById = wdc4 && (l.flags & FLAG_SECONDARY_KEY) !== 0;
    const ids = ctx.t.idList ? idList(ctx, records) : new Uint8Array(0);
    const relations = relationMap(ctx, records, relationById);
    const body = new Out().bytes(e.records);
    if (!sparse) body.bytes(e.strings);
    h.recordCount = records.length;
    h.stringTableSize = e.strings.length;
    h.indexDataSize = ids.length;
    h.parentLookupDataSize = relations.length;
    if (wdc2) {
      const copies = sparse ? new Uint8Array(0) : copyTable(e.out.copies);
      h.copyTableSize = copies.length;
      h.sparseTableOffset = sparse ? offset + e.records.length : 0;
      if (sparse) body.bytes(offsetMap(ctx, e, offset));
      body.bytes(ids).bytes(copies).bytes(relations);
    } else {
      h.sparseTableOffset = sparse ? offset + e.records.length : 0;
      h.copyTableCount = e.out.copies.length;
      h.offsetMapIdCount = sparse ? records.length : 0;
      body.bytes(ids).bytes(copyTable(e.out.copies));
      const sparseIds = idList(ctx, records);
      if (sparse) {
        let at = offset;
        const entries = new Out();
        e.sizes.forEach((size) => {
          entries.u32(at).u16(size);
          at += size;
        });
        body.bytes(entries.done());
      }
      if (sparse && relationById) body.bytes(sparseIds);
      body.bytes(relations);
      if (sparse && !relationById) body.bytes(sparseIds);
    }
    headers.push(h);
    const bytes = body.done();
    bodies.push(bytes);
    offset += bytes.length;
  }

  const out = new Out().bytes(l.magic);
  if (l.format === 'WDC5') out.u32(l.schemaVersion).bytes(l.schemaString);
  out
    .u32(ctx.totalRecords, l.fieldCount, ctx.recordSize)
    .u32(headers.reduce((n, h) => n + h.stringTableSize, 0))
    .u32(l.tableHash, l.layoutHash, ctx.minId, ctx.maxId, l.locale)
    .u16(l.flags, l.idIndex)
    .u32(l.totalFieldCount, ctx.packedDataOffset, l.lookupColumnCount, columns.length)
    .u32(commons.length, pallets.length, headers.length);
  for (const h of headers) {
    out.u64(h.tactKeyLookup).u32(h.fileOffset, h.recordCount, h.stringTableSize);
    if (wdc2) {
      out.u32(h.copyTableSize, h.sparseTableOffset, h.indexDataSize, h.parentLookupDataSize);
    } else {
      out.u32(h.sparseTableOffset, h.indexDataSize, h.parentLookupDataSize);
      out.u32(h.offsetMapIdCount, h.copyTableCount);
    }
  }
  out.bytes(meta).bytes(columns).bytes(pallets).bytes(commons).bytes(encrypted.done());
  for (const body of bodies) out.bytes(body);
  return out.done();
}
