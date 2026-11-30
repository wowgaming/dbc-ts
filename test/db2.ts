// Assembles WDB3 to WDC5 files block by block from the format descriptions (wowdev.wiki DB2,
// DBCD's readers), independently of the library's writer. Records are packed by the tests.
import type { DbcTable } from '../src/index.js';
import { Bytes } from './build.js';

export function rowsOf(table: DbcTable): Record<string, unknown>[] {
  return Array.from({ length: table.rowCount }, (_, i) => table.getRow(i));
}

/** Packs `[value, bits]` pairs little-endian, bit after bit, into `size` bytes. */
export function packBits(fields: [number | bigint, number][], size?: number): Uint8Array {
  const total = fields.reduce((n, [, bits]) => n + bits, 0);
  const out = new Uint8Array(size ?? Math.ceil(total / 8));
  let at = 0;
  for (const [value, bits] of fields) {
    const v = BigInt.asUintN(bits, BigInt(value));
    for (let i = 0; i < bits; i++, at++) {
      if ((v >> BigInt(i)) & 1n) out[at >> 3]! |= 1 << (at & 7);
    }
  }
  return out;
}

export function cat(...parts: Uint8Array[]): Uint8Array {
  const b = new Bytes();
  for (const p of parts) b.bytes(p);
  return b.done();
}

/** `field_storage_info` entry. */
export interface ColumnSpec {
  recordOffset: number;
  size: number;
  additionalDataSize?: number;
  compression: number;
  a?: number;
  b?: number;
  c?: number;
}

export const NONE = 0;
export const IMMEDIATE = 1;
export const COMMON = 2;
export const PALLET = 3;
export const PALLET_ARRAY = 4;
export const SIGNED = 5;

function columnBytes(columns: ColumnSpec[]): Uint8Array {
  const b = new Bytes();
  for (const c of columns) {
    b.u16(c.recordOffset, c.size).u32(c.additionalDataSize ?? 0, c.compression);
    b.u32(c.a ?? 0, c.b ?? 0, c.c ?? 0);
  }
  return b.done();
}

function metaBytes(meta: [number, number][]): Uint8Array {
  const b = new Bytes();
  for (const [bits, offset] of meta) b.u16(bits & 0xffff, offset);
  return b.done();
}

function u32s(values: number[]): Uint8Array {
  return new Bytes().u32(...values).done();
}

function offsetMapBytes(entries: [number, number][], base: number): Uint8Array {
  const b = new Bytes();
  for (const [offset, size] of entries) b.u32(size === 0 ? 0 : base + offset).u16(size);
  return b.done();
}

export interface OldSpec {
  format: 'WDB3' | 'WDB4' | 'WDB5' | 'WDB6';
  recordCount: number;
  fieldCount: number;
  recordSize: number;
  tableHash?: number;
  layoutHash?: number;
  build?: number;
  timestamp?: number;
  minId: number;
  maxId: number;
  locale?: number;
  flags?: number;
  idIndex?: number;
  totalFieldCount?: number;
  meta?: [number, number][];
  records: Uint8Array;
  strings?: Uint8Array;
  /** Sparse: `[offset in records, size]` per ID from minId to maxId (size 0 = no row). */
  offsetMap?: [number, number][];
  foreignKeys?: number[];
  ids?: number[];
  copies?: [number, number][];
  common?: Uint8Array;
}

export function oldFile(s: OldSpec): Uint8Array {
  const meta = s.meta ? metaBytes(s.meta) : new Uint8Array(0);
  const headerSize = { WDB3: 48, WDB4: 52, WDB5: 48, WDB6: 56 }[s.format] + meta.length;
  const strings = s.strings ?? new Uint8Array(0);
  const copies = u32s((s.copies ?? []).flat());
  const fk = u32s(s.foreignKeys ?? []);
  const ids = u32s(s.ids ?? []);
  const common = s.common ?? new Uint8Array(0);
  const sparse = s.offsetMap !== undefined;
  let stringTableSize = strings.length;
  if (sparse && s.format !== 'WDB3') stringTableSize = headerSize + s.records.length;
  const b = new Bytes().ascii(s.format);
  b.u32(s.recordCount, s.fieldCount, s.recordSize, stringTableSize, s.tableHash ?? 0);
  if (s.format === 'WDB3' || s.format === 'WDB4') b.u32(s.build ?? 0, s.timestamp ?? 0);
  else b.u32(s.layoutHash ?? 0);
  b.u32(s.minId, s.maxId, s.locale ?? 0, copies.length);
  if (s.format === 'WDB4') b.u32(s.flags ?? 0);
  else if (s.format !== 'WDB3') b.u16(s.flags ?? 0, s.idIndex ?? 0);
  if (s.format === 'WDB6') b.u32(s.totalFieldCount ?? s.fieldCount, common.length);
  b.bytes(meta);
  if (s.format === 'WDB3') {
    const mapSize = sparse ? s.offsetMap!.length * 6 : 0;
    const recordsAt = headerSize + mapSize + fk.length;
    if (sparse) b.bytes(offsetMapBytes(s.offsetMap!, recordsAt));
    b.bytes(fk).bytes(s.records).bytes(strings).bytes(ids).bytes(copies);
    return b.done();
  }
  b.bytes(s.records);
  if (sparse) b.bytes(offsetMapBytes(s.offsetMap!, headerSize));
  else b.bytes(strings);
  return b.bytes(fk).bytes(ids).bytes(copies).bytes(common).done();
}

/** WDB6 common data: per column, `[type, [id, value][]]`; values padded to 4 bytes or not. */
export function wdb6Common(columns: [number, [number, number][]][], aligned = true): Uint8Array {
  const sizes = [4, 2, 1, 4, 4];
  const b = new Bytes().u32(columns.length);
  for (const [type, entries] of columns) {
    b.u32(entries.length).u8(type);
    for (const [id, value] of entries) {
      b.u32(id);
      const size = aligned ? 4 : sizes[type]!;
      if (size === 1) b.u8(value);
      else if (size === 2) b.u16(value);
      else b.u32(value);
    }
  }
  return b.done();
}

export interface Wdc1Spec {
  recordCount: number;
  fieldCount: number;
  recordSize: number;
  tableHash?: number;
  layoutHash?: number;
  minId: number;
  maxId: number;
  locale?: number;
  flags?: number;
  idIndex?: number;
  packedDataOffset?: number;
  meta: [number, number][];
  columns: ColumnSpec[];
  records: Uint8Array;
  strings?: Uint8Array;
  offsetMap?: [number, number][];
  ids?: number[];
  copies?: [number, number][];
  pallets?: number[];
  commons?: [number, number][];
  /** `[foreign ID, record index]` */
  relations?: [number, number][];
}

function relationBytes(relations: [number, number][] | undefined): Uint8Array {
  if (!relations || relations.length === 0) return new Uint8Array(0);
  const ids = relations.map(([id]) => id);
  return cat(u32s([relations.length, Math.min(...ids), Math.max(...ids)]), u32s(relations.flat()));
}

export function wdc1File(s: Wdc1Spec): Uint8Array {
  const meta = metaBytes(s.meta);
  const columns = columnBytes(s.columns);
  const pallets = u32s(s.pallets ?? []);
  const commons = u32s((s.commons ?? []).flat());
  const relations = relationBytes(s.relations);
  const ids = u32s(s.ids ?? []);
  const copies = u32s((s.copies ?? []).flat());
  const strings = s.strings ?? new Uint8Array(0);
  const recordsAt = 84 + meta.length;
  const sparse = s.offsetMap !== undefined;
  const b = new Bytes().ascii('WDC1');
  b.u32(s.recordCount, s.fieldCount, s.recordSize, strings.length, s.tableHash ?? 0);
  b.u32(s.layoutHash ?? 0, s.minId, s.maxId, s.locale ?? 0, copies.length);
  b.u16(s.flags ?? 0, s.idIndex ?? 0);
  b.u32(s.fieldCount, s.packedDataOffset ?? 0, relations.length > 0 ? 1 : 0);
  b.u32(sparse ? recordsAt + s.records.length : 0, ids.length, columns.length);
  b.u32(commons.length, pallets.length, relations.length);
  b.bytes(meta).bytes(s.records);
  b.bytes(sparse ? offsetMapBytes(s.offsetMap!, recordsAt) : strings);
  return b
    .bytes(ids)
    .bytes(copies)
    .bytes(columns)
    .bytes(pallets)
    .bytes(commons)
    .bytes(relations)
    .done();
}

export interface SectionSpec {
  tactKey?: bigint;
  recordCount: number;
  records: Uint8Array;
  strings?: Uint8Array;
  ids?: number[];
  copies?: [number, number][];
  /** WDC2: per ID from minId to maxId. WDC3+: per record. `[offset in records, size]`. */
  offsetMap?: [number, number][];
  relations?: [number, number][];
  sparseIds?: number[];
  /** Encrypted section without its data: this many zero bytes after the records. */
  zeroTail?: number;
}

export interface WdcSpec {
  format: 'WDC2' | 'CLS1' | 'WDC3' | 'WDC4' | 'WDC5';
  fieldCount: number;
  recordSize: number;
  tableHash?: number;
  layoutHash?: number;
  minId: number;
  maxId: number;
  locale?: number;
  flags?: number;
  idIndex?: number;
  packedDataOffset?: number;
  lookupColumnCount?: number;
  meta: [number, number][];
  columns: ColumnSpec[];
  /** Pallet values in file order. */
  pallets?: number[];
  commons?: [number, number][];
  /** WDC4+: ID list of each encrypted section, in section order. */
  encryptedIds?: number[][];
  schemaString?: string;
  sections: SectionSpec[];
  /** Write the CLS1 magic in the byte order DBCD reads (`1SLC`). */
  reversedMagic?: boolean;
}

export function wdcFile(s: WdcSpec): Uint8Array {
  const wdc2 = s.format === 'WDC2' || s.format === 'CLS1';
  const meta = metaBytes(s.meta);
  const columns = columnBytes(s.columns);
  const pallets = u32s(s.pallets ?? []);
  const commons = u32s((s.commons ?? []).flat());
  const encrypted = cat(...(s.encryptedIds ?? []).map((ids) => u32s([ids.length, ...ids])));
  const headerSize = s.format === 'WDC5' ? 204 : 72;
  let offset =
    headerSize +
    s.sections.length * (wdc2 ? 36 : 40) +
    meta.length +
    columns.length +
    pallets.length +
    commons.length +
    encrypted.length;
  const headers = new Bytes();
  const bodies = new Bytes();
  let totalRecords = 0;
  let totalStrings = 0;
  for (const section of s.sections) {
    const strings = section.strings ?? new Uint8Array(0);
    const ids = u32s(section.ids ?? []);
    const copies = u32s((section.copies ?? []).flat());
    const relations = relationBytes(section.relations);
    const sparse = section.offsetMap !== undefined;
    const body = new Bytes().bytes(section.records);
    if (!sparse) body.bytes(strings);
    const end = offset + section.records.length;
    if (sparse && wdc2) body.bytes(offsetMapBytes(section.offsetMap!, offset));
    body.bytes(ids).bytes(copies);
    if (sparse && !wdc2) body.bytes(offsetMapBytes(section.offsetMap!, offset));
    body.bytes(relations);
    if (sparse && !wdc2) body.bytes(u32s(section.sparseIds ?? []));
    body.bytes(new Uint8Array(section.zeroTail ?? 0));
    headers.u64(section.tactKey ?? 0n).u32(offset, section.recordCount, strings.length);
    if (wdc2) {
      headers.u32(copies.length, sparse ? end : 0, ids.length, relations.length);
    } else {
      headers.u32(sparse ? end : 0, ids.length, relations.length);
      headers.u32(sparse ? section.offsetMap!.length : 0, (section.copies ?? []).length);
    }
    const bytes = body.done();
    bodies.bytes(bytes);
    offset += bytes.length;
    totalRecords += section.recordCount;
    totalStrings += strings.length;
  }
  const b = new Bytes();
  if (s.format === 'CLS1' && s.reversedMagic) b.ascii('1SLC');
  else b.ascii(s.format);
  if (s.format === 'WDC5') {
    const schema = new Uint8Array(128);
    schema.set(new TextEncoder().encode(s.schemaString ?? ''));
    b.u32(5).bytes(schema);
  }
  b.u32(totalRecords, s.fieldCount, s.recordSize, totalStrings, s.tableHash ?? 0);
  b.u32(s.layoutHash ?? 0, s.minId, s.maxId, s.locale ?? 0).u16(s.flags ?? 0, s.idIndex ?? 0);
  b.u32(s.fieldCount, s.packedDataOffset ?? 0, s.lookupColumnCount ?? 0, columns.length);
  b.u32(commons.length, pallets.length, s.sections.length);
  return b
    .bytes(headers.done())
    .bytes(meta)
    .bytes(columns)
    .bytes(pallets)
    .bytes(commons)
    .bytes(encrypted)
    .bytes(bodies.done())
    .done();
}

/** A string table holding the strings in order, each NUL-terminated, after a leading NUL. */
export function strings(...values: string[]): { block: Uint8Array; at: Record<string, number> } {
  const enc = new TextEncoder();
  const parts: number[] = [0];
  const at: Record<string, number> = { '': 0 };
  for (const v of values) {
    at[v] = parts.length;
    parts.push(...enc.encode(v), 0);
  }
  return { block: new Uint8Array(parts), at };
}

export function cstr(text: string): Uint8Array {
  return cat(new TextEncoder().encode(text), new Uint8Array(1));
}
