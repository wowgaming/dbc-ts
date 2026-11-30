// Parses the structure of WDB3 to WDC5 files: header, field and column descriptions, and the
// blocks of each section. Ported from DBCD (https://github.com/wowdev/DBCD, MIT) and the
// wowdev.wiki DB2 page; record values are decoded in read.ts.
import { DbcError } from '../errors.js';

export type ModernFormat =
  'WDB3' | 'WDB4' | 'WDB5' | 'WDB6' | 'WDC1' | 'WDC2' | 'CLS1' | 'WDC3' | 'WDC4' | 'WDC5';

export const MODERN_FORMATS: readonly ModernFormat[] = [
  'WDB3',
  'WDB4',
  'WDB5',
  'WDB6',
  'WDC1',
  'WDC2',
  'CLS1',
  'WDC3',
  'WDC4',
  'WDC5',
];

export const FLAG_SPARSE = 0x1;
export const FLAG_SECONDARY_KEY = 0x2;
export const FLAG_INDEX = 0x4;

export const NONE = 0;
export const IMMEDIATE = 1;
export const COMMON = 2;
export const PALLET = 3;
export const PALLET_ARRAY = 4;
export const SIGNED_IMMEDIATE = 5;

/** `field_structure` entry of WDB5 and later: the field takes `(32 - bits) / 8` bytes. */
export interface FieldMeta {
  bits: number;
  offset: number;
}

/** `field_storage_info` entry of WDC1 and later. `a`, `b` and `c` depend on the compression. */
export interface ColumnMeta {
  recordOffset: number;
  size: number;
  additionalDataSize: number;
  compression: number;
  /** Bit offset in the packed data, or the default value of a common column (raw bits). */
  a: number;
  /** Bit width of an immediate value or pallet index. */
  b: number;
  /** Flags of an immediate value (1 = signed), or the cardinality of a pallet array. */
  c: number;
}

/** A section header of WDC2 and later; older formats get one synthesized section. */
export interface SectionHeader {
  tactKeyLookup: bigint;
  fileOffset: number;
  recordCount: number;
  stringTableSize: number;
  /** WDC2: copy table size in bytes and offset of the offset map. WDC3: end of sparse records. */
  copyTableSize: number;
  sparseTableOffset: number;
  indexDataSize: number;
  parentLookupDataSize: number;
  offsetMapIdCount: number;
  copyTableCount: number;
}

export interface Db2Layout {
  format: ModernFormat;
  /** The 4 magic bytes as found: CLS1 files exist with either byte order. */
  magic: Uint8Array;
  recordCount: number;
  fieldCount: number;
  recordSize: number;
  stringTableSize: number;
  tableHash: number;
  layoutHash: number;
  /** WDB3 and WDB4 only. */
  build: number;
  timestamp: number;
  minId: number;
  maxId: number;
  locale: number;
  flags: number;
  idIndex: number;
  totalFieldCount: number;
  packedDataOffset: number;
  lookupColumnCount: number;
  copyTableSize: number;
  /** WDC5 only. */
  schemaVersion: number;
  schemaString: Uint8Array;
  headerSize: number;
  /** Sections declared in the header (1 before WDC2). */
  sectionCount: number;
  fieldMeta: FieldMeta[];
  columnMeta: ColumnMeta[];
  /** Raw pallet values per column (WDC1+). */
  pallets: number[][];
  /** Common values per column, by row ID (WDB6, WDC1+). */
  commons: Map<number, number>[];
  /** WDC1+: default of each common column. WDB6: type of each common column. */
  commonTypes: number[];
  /** WDB6: whether common values are padded to 4 bytes (builds from 24473). */
  commonAligned: boolean;
  sections: SectionData[];
}

export interface SparseEntry {
  /** Start of the record in `SectionData.records`. */
  start: number;
  size: number;
}

export interface SectionData {
  header: SectionHeader;
  /** Encrypted and zero-filled: its records are not read. */
  skipped: boolean;
  /** Fixed-size records, or the variable-size records of a sparse table. */
  records: Uint8Array;
  strings: Uint8Array;
  /** Sparse tables: one entry per record, in record order. */
  sparse?: SparseEntry[];
  /** Sparse tables before WDC3: rows that share another row's record, `[id, source id]`. */
  sparseCopies: [number, number][];
  /** The ID list, when the IDs are not in the records. */
  ids?: number[];
  copies: [number, number][];
  /** Relationship map: record index (or row ID, see `relationById`) to foreign ID. */
  relations?: Map<number, number>;
  relationById: boolean;
  /** WDB3 to WDB6 secondary keys, by `id - minId`. */
  foreignKeys?: Int32Array;
  /** WDC3+ sparse tables: the offset map ID list, one ID per record. */
  offsetMapIds?: number[];
  /** WDC4+: IDs of the encrypted records of this section. */
  encryptedIds?: number[];
}

const MAGICS: Record<string, ModernFormat> = {
  WDB3: 'WDB3',
  WDB4: 'WDB4',
  WDB5: 'WDB5',
  WDB6: 'WDB6',
  WDC1: 'WDC1',
  WDC2: 'WDC2',
  CLS1: 'CLS1',
  '1SLC': 'CLS1',
  WDC3: 'WDC3',
  WDC4: 'WDC4',
  WDC5: 'WDC5',
};

// WDB3 files do not store flags: DBCD knows them for these table hashes.
const WDB3_FLAGS: Record<number, number> = {
  3348406326: FLAG_SPARSE, // ConversationLine
  2442913102: FLAG_SPARSE, // Item-sparse
  2982519032: FLAG_SPARSE | FLAG_SECONDARY_KEY, // WMOMinimapTexture
};

export function modernFormatOf(magic: string): ModernFormat | undefined {
  return MAGICS[magic];
}

/** Reads a file through a cursor, failing with TRUNCATED when it runs out. */
class Cursor {
  readonly view: DataView;
  pos = 0;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  need(count: number, what: string): void {
    if (count < 0 || this.pos + count > this.bytes.length) {
      throw new DbcError('TRUNCATED', `The file ends inside its ${what}`);
    }
  }

  u16(): number {
    this.need(2, 'header');
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  i16(): number {
    this.need(2, 'header');
    const v = this.view.getInt16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(): number {
    this.need(4, 'header');
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  u64(): bigint {
    this.need(8, 'header');
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }

  take(count: number, what: string): Uint8Array {
    this.need(count, what);
    const out = this.bytes.subarray(this.pos, this.pos + count);
    this.pos += count;
    return out;
  }

  u32s(count: number, what: string): number[] {
    this.need(count * 4, what);
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(this.view.getUint32(this.pos + i * 4, true));
    this.pos += count * 4;
    return out;
  }

  i32s(count: number, what: string): number[] {
    return this.u32s(count, what).map((v) => v | 0);
  }

  pairs(count: number, what: string): [number, number][] {
    const flat = this.i32s(count * 2, what);
    const out: [number, number][] = [];
    for (let i = 0; i < count; i++) out.push([flat[i * 2]!, flat[i * 2 + 1]!]);
    return out;
  }
}

function emptyLayout(format: ModernFormat, magic: Uint8Array): Db2Layout {
  return {
    format,
    magic,
    recordCount: 0,
    fieldCount: 0,
    recordSize: 0,
    stringTableSize: 0,
    tableHash: 0,
    layoutHash: 0,
    build: 0,
    timestamp: 0,
    minId: 0,
    maxId: 0,
    locale: 0,
    flags: 0,
    idIndex: 0,
    totalFieldCount: 0,
    packedDataOffset: 0,
    lookupColumnCount: 0,
    copyTableSize: 0,
    schemaVersion: 0,
    schemaString: new Uint8Array(128),
    headerSize: 0,
    sectionCount: 1,
    fieldMeta: [],
    columnMeta: [],
    pallets: [],
    commons: [],
    commonTypes: [],
    commonAligned: true,
    sections: [],
  };
}

export function emptySection(header: SectionHeader): SectionData {
  return {
    header,
    skipped: false,
    records: new Uint8Array(0),
    strings: new Uint8Array(0),
    sparseCopies: [],
    copies: [],
    relationById: false,
  };
}

export function sectionHeader(recordCount: number, stringTableSize: number): SectionHeader {
  return {
    tactKeyLookup: 0n,
    fileOffset: 0,
    recordCount,
    stringTableSize,
    copyTableSize: 0,
    sparseTableOffset: 0,
    indexDataSize: 0,
    parentLookupDataSize: 0,
    offsetMapIdCount: 0,
    copyTableCount: 0,
  };
}

/** Parses the header fields shared by every format, then the format-specific rest. */
export function parseLayout(bytes: Uint8Array, headerOnly = false): Db2Layout {
  const c = new Cursor(bytes);
  const magic = c.take(4, 'header');
  const format = MAGICS[String.fromCharCode(...magic)]!;
  const l = emptyLayout(format, magic.slice());
  if (format === 'WDC5') {
    l.schemaVersion = c.u32();
    l.schemaString = c.take(128, 'header').slice();
  }
  l.recordCount = c.u32();
  l.fieldCount = c.u32();
  l.recordSize = c.u32();
  l.stringTableSize = c.u32();
  l.tableHash = c.u32();
  if (format === 'WDB3' || format === 'WDB4') {
    l.build = c.u32();
    l.timestamp = c.u32();
  } else {
    l.layoutHash = c.u32();
  }
  l.minId = c.u32() | 0;
  l.maxId = c.u32() | 0;
  l.locale = c.u32();
  const old = format === 'WDB3' || format === 'WDB4' || format === 'WDB5' || format === 'WDB6';
  if (old || format === 'WDC1') l.copyTableSize = c.u32();
  if (format === 'WDB3') {
    l.flags = WDB3_FLAGS[l.tableHash] ?? 0;
  } else if (format === 'WDB4') {
    l.flags = c.u32();
  } else {
    l.flags = c.u16();
    l.idIndex = c.u16();
  }
  l.totalFieldCount = l.fieldCount;
  let commonDataSize = 0;
  let palletDataSize = 0;
  let sectionCount = 1;
  let wdc1: { sparseTableOffset: number; indexDataSize: number; referenceDataSize: number } = {
    sparseTableOffset: 0,
    indexDataSize: 0,
    referenceDataSize: 0,
  };
  if (format === 'WDB6') {
    l.totalFieldCount = c.u32();
    commonDataSize = c.u32();
  } else if (!old) {
    l.totalFieldCount = c.u32();
    l.packedDataOffset = c.u32();
    l.lookupColumnCount = c.u32();
    if (format === 'WDC1') {
      wdc1 = { sparseTableOffset: c.u32(), indexDataSize: c.u32(), referenceDataSize: 0 };
    }
    c.u32(); // column meta size: always 24 per field
    commonDataSize = c.u32();
    palletDataSize = c.u32();
    if (format === 'WDC1') wdc1.referenceDataSize = c.u32();
    else sectionCount = c.u32();
  }

  const headers: SectionHeader[] = [];
  if (format !== 'WDC1' && !old) {
    for (let i = 0; i < sectionCount; i++) {
      const h = sectionHeader(0, 0);
      h.tactKeyLookup = c.u64();
      h.fileOffset = c.u32();
      h.recordCount = c.u32();
      h.stringTableSize = c.u32();
      if (format === 'WDC2' || format === 'CLS1') {
        h.copyTableSize = c.u32();
        h.sparseTableOffset = c.u32();
        h.indexDataSize = c.u32();
        h.parentLookupDataSize = c.u32();
      } else {
        h.sparseTableOffset = c.u32();
        h.indexDataSize = c.u32();
        h.parentLookupDataSize = c.u32();
        h.offsetMapIdCount = c.u32();
        h.copyTableCount = c.u32();
      }
      headers.push(h);
    }
  }
  if (format !== 'WDB3' && format !== 'WDB4') {
    c.need(l.fieldCount * 4, 'field structure');
    for (let i = 0; i < l.fieldCount; i++) l.fieldMeta.push({ bits: c.i16(), offset: c.u16() });
  }
  l.headerSize = c.pos;
  l.sectionCount = format === 'WDC1' || old ? 1 : sectionCount;
  if (headerOnly) return l;
  if (l.recordCount > 0 && l.recordSize === 0 && (l.flags & FLAG_SPARSE) === 0) {
    throw new DbcError('BAD_HEADER', 'Records are declared with a size of 0 bytes');
  }

  if (l.recordCount === 0) {
    // Empty tables often end after their header (DBCD stops reading there too). Keep the column
    // descriptions when they are present, so rows can be added and written.
    if (!old && c.pos + l.fieldCount * 24 <= bytes.length && format !== 'WDC1') {
      readColumnData(c, l, palletDataSize, commonDataSize);
    }
    const empty = headers.length > 0 ? headers : [sectionHeader(0, 0)];
    l.sections = empty.map((h) => {
      const s = emptySection({ ...h, recordCount: 0 });
      if (h.tactKeyLookup !== 0n) s.encryptedIds = [];
      return s;
    });
    return l;
  }
  if (old) {
    readOldBody(c, l, commonDataSize);
  } else if (format === 'WDC1') {
    readWdc1Body(c, l, wdc1, palletDataSize, commonDataSize);
  } else {
    readColumnData(c, l, palletDataSize, commonDataSize);
    const encrypted = new Map<SectionHeader, number[]>();
    if (format === 'WDC4' || format === 'WDC5') {
      for (const h of headers) {
        if (h.tactKeyLookup === 0n) continue;
        encrypted.set(h, c.i32s(c.u32(), 'encrypted ID list'));
      }
    }
    for (const h of headers) l.sections.push(readSection(c, l, h, encrypted.get(h)));
  }
  return l;
}

function readColumnData(c: Cursor, l: Db2Layout, palletSize: number, commonSize: number): void {
  c.need(l.fieldCount * 24, 'column descriptions');
  for (let i = 0; i < l.fieldCount; i++) {
    l.columnMeta.push({
      recordOffset: c.u16(),
      size: c.u16(),
      additionalDataSize: c.u32(),
      compression: c.u32(),
      a: c.u32(),
      b: c.u32(),
      c: c.u32(),
    });
  }
  const palletStart = c.pos;
  const isPallet = (m: ColumnMeta) => m.compression === PALLET || m.compression === PALLET_ARRAY;
  // DBCD reads the WDC5 pallets of single values before the pallet arrays (fixed in DBCD for
  // 12.1.5 files); other formats keep column order.
  const order = l.columnMeta.map((_, i) => i);
  if (l.format === 'WDC5') {
    order.sort(
      (x, y) =>
        Number(l.columnMeta[x]!.compression === PALLET_ARRAY) -
          Number(l.columnMeta[y]!.compression === PALLET_ARRAY) || x - y,
    );
  }
  l.pallets = l.columnMeta.map(() => []);
  for (const i of order) {
    const m = l.columnMeta[i]!;
    if (isPallet(m)) l.pallets[i] = c.u32s(m.additionalDataSize / 4, 'pallet data');
  }
  if (c.pos - palletStart !== palletSize) {
    throw new DbcError('BAD_HEADER', 'The pallet data does not match its declared size');
  }
  const commonStart = c.pos;
  l.commons = l.columnMeta.map((m) => {
    const map = new Map<number, number>();
    if (m.compression !== COMMON) return map;
    for (const [id, value] of c.pairs(m.additionalDataSize / 8, 'common data')) {
      map.set(id, value >>> 0);
    }
    return map;
  });
  if (c.pos - commonStart !== commonSize) {
    throw new DbcError('BAD_HEADER', 'The common data does not match its declared size');
  }
}

function readOffsetMap(c: Cursor, l: Db2Layout, s: SectionData): void {
  const count = l.maxId - l.minId + 1;
  c.need(count * 6, 'offset map');
  const firstById = new Map<number, number>();
  const entries: { offset: number; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    const offset = c.view.getUint32(c.pos, true);
    const size = c.view.getUint16(c.pos + 4, true);
    c.pos += 6;
    if (offset === 0 || size === 0) continue;
    const first = firstById.get(offset);
    if (first !== undefined) {
      s.sparseCopies.push([l.minId + i, first]);
    } else {
      firstById.set(offset, l.minId + i);
      entries.push({ offset, size });
    }
  }
  let start = 0;
  s.sparse = entries.map((e) => {
    const entry = { start, size: e.size };
    start += e.size;
    return entry;
  });
}

// WDB3 to WDB6: one block of records, then the optional tables.
function readOldBody(c: Cursor, l: Db2Layout, commonDataSize: number): void {
  const s = emptySection(sectionHeader(l.recordCount, l.stringTableSize));
  l.sections.push(s);
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const fkCount = l.maxId - l.minId + 1;
  const readForeignKeys = () => {
    if (l.flags & FLAG_SECONDARY_KEY) {
      s.foreignKeys = Int32Array.from(c.i32s(fkCount, 'secondary keys'));
    }
  };
  if (l.format === 'WDB3') {
    if (sparse) readOffsetMap(c, l, s);
    readForeignKeys();
    const size = sparse ? s.sparse!.reduce((n, e) => n + e.size, 0) : l.recordCount * l.recordSize;
    s.records = c.take(size, 'records');
    s.strings = c.take(l.stringTableSize, 'string table');
    // The ID list has no flag in WDB3: it is there when bytes are left before the copy table.
    if (c.pos + l.copyTableSize < c.bytes.length) {
      l.flags |= FLAG_INDEX;
      s.ids = c.i32s(l.recordCount, 'ID list');
    }
  } else {
    if (sparse) {
      // string_table_size holds the offset of the offset map; records are inline before it.
      s.records = c.take(l.stringTableSize - c.pos, 'records');
      readOffsetMap(c, l, s);
    } else {
      s.records = c.take(l.recordCount * l.recordSize, 'records');
      s.strings = c.take(l.stringTableSize, 'string table');
    }
    readForeignKeys();
    if (l.flags & FLAG_INDEX) s.ids = c.i32s(l.recordCount, 'ID list');
  }
  s.copies = c.pairs(l.copyTableSize / 8, 'copy table');
  if (l.format === 'WDB6' && commonDataSize > 0) readWdb6Common(c, l, commonDataSize);
}

// WDB6 common data type sizes when unaligned: string, short, byte, float, int.
export const WDB6_COMMON_BYTES = [4, 2, 1, 4, 4];

function readWdb6Common(c: Cursor, l: Db2Layout, size: number): void {
  const start = c.pos;
  const columns = c.u32();
  // Builds from 7.3.0.24473 pad every value to 4 bytes. Like DBCD, tell them apart by size.
  l.commonAligned = (size - 4 - columns * 5) % 8 === 0;
  for (let i = 0; i < columns; i++) {
    const count = c.u32();
    c.need(1, 'common data');
    const type = c.bytes[c.pos++]!;
    const bytes = l.commonAligned ? 4 : (WDB6_COMMON_BYTES[type] ?? 4);
    const map = new Map<number, number>();
    c.need(count * (4 + bytes), 'common data');
    for (let j = 0; j < count; j++) {
      const id = c.view.getInt32(c.pos, true);
      const at = c.pos + 4;
      const value =
        bytes === 1
          ? c.view.getUint8(at)
          : bytes === 2
            ? c.view.getUint16(at, true)
            : c.view.getUint32(at, true);
      map.set(id, value);
      c.pos += 4 + bytes;
    }
    l.commonTypes.push(type);
    l.commons.push(map);
  }
  if (c.pos - start !== size) {
    throw new DbcError('BAD_HEADER', 'The common data does not match its declared size');
  }
}

function readRelations(c: Cursor, s: SectionData): void {
  const count = c.u32();
  c.u32(); // min ID
  c.u32(); // max ID
  s.relations = new Map();
  for (const [id, index] of c.pairs(count, 'relationship map')) s.relations.set(index, id);
}

function readWdc1Body(
  c: Cursor,
  l: Db2Layout,
  x: { sparseTableOffset: number; indexDataSize: number; referenceDataSize: number },
  palletDataSize: number,
  commonDataSize: number,
): void {
  const s = emptySection(sectionHeader(l.recordCount, l.stringTableSize));
  s.header.indexDataSize = x.indexDataSize;
  s.header.parentLookupDataSize = x.referenceDataSize;
  l.sections.push(s);
  if (l.flags & FLAG_SPARSE) {
    s.records = c.take(x.sparseTableOffset - c.pos, 'records');
    readOffsetMap(c, l, s);
  } else {
    s.records = c.take(l.recordCount * l.recordSize, 'records');
    s.strings = c.take(l.stringTableSize, 'string table');
  }
  if (x.indexDataSize > 0) s.ids = c.i32s(x.indexDataSize / 4, 'ID list');
  s.copies = c.pairs(l.copyTableSize / 8, 'copy table');
  readColumnData(c, l, palletDataSize, commonDataSize);
  if (x.referenceDataSize > 0) readRelations(c, s);
}

function readSection(
  c: Cursor,
  l: Db2Layout,
  h: SectionHeader,
  encryptedIds: number[] | undefined,
): SectionData {
  const s = emptySection(h);
  if (encryptedIds) s.encryptedIds = encryptedIds;
  c.pos = h.fileOffset;
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const wdc2 = l.format === 'WDC2' || l.format === 'CLS1';
  if (sparse) {
    // WDC2: offset of the offset map. WDC3+: end of the records. Both end the records.
    s.records = c.take(h.sparseTableOffset - h.fileOffset, 'records');
  } else {
    s.records = c.take(h.recordCount * l.recordSize, 'records');
    s.strings = c.take(h.stringTableSize, 'string table');
  }
  if (h.tactKeyLookup !== 0n && s.records.every((b) => b === 0) && isZeroFilled(c, h)) {
    s.skipped = true;
    return s;
  }
  if (sparse && wdc2) readOffsetMap(c, l, s);
  s.ids = c.i32s(h.indexDataSize / 4, 'ID list');
  if (s.ids.length > 0 && s.ids.every((id) => id === 0)) {
    // Decrypted sections can keep a zero-filled ID list; DBCD numbers them from minId.
    const before = l.sections.reduce((n, x) => n + x.header.recordCount, 0);
    s.ids = s.ids.map((_, i) => l.minId + before + i);
  }
  if (s.ids.length === 0) s.ids = undefined;
  if (wdc2) {
    s.copies = c.pairs(h.copyTableSize / 8, 'copy table');
  } else {
    s.copies = c.pairs(h.copyTableCount, 'copy table').filter(([a, b]) => a !== b);
    if (h.offsetMapIdCount > 0) {
      c.need(h.offsetMapIdCount * 6, 'offset map');
      let start = 0;
      s.sparse = [];
      for (let i = 0; i < h.offsetMapIdCount; i++) {
        const size = c.view.getUint16(c.pos + i * 6 + 4, true);
        s.sparse.push({ start, size });
        start += size;
      }
      c.pos += h.offsetMapIdCount * 6;
    }
  }
  // WDC4+ with secondary keys: the offset map IDs come before the relationship map, which is
  // keyed by row ID instead of record index (as in DBCD).
  const byId = !wdc2 && l.format !== 'WDC3' && (l.flags & FLAG_SECONDARY_KEY) !== 0;
  s.relationById = byId;
  if (!wdc2 && h.offsetMapIdCount > 0 && byId) readOffsetMapIds(c, h, s);
  if (h.parentLookupDataSize > 0) readRelations(c, s);
  if (!wdc2 && h.offsetMapIdCount > 0 && !byId) readOffsetMapIds(c, h, s);
  return s;
}

// DBCD replaces the ID list of a sparse section with its offset map ID list (they only differ
// when the ID list is zero-filled).
function readOffsetMapIds(c: Cursor, h: SectionHeader, s: SectionData): void {
  const ids = c.i32s(h.offsetMapIdCount, 'offset map ID list');
  if (s.ids && s.ids.length !== ids.length) {
    throw new DbcError('BAD_HEADER', 'The ID list and the offset map ID list differ in length');
  }
  s.offsetMapIds = ids;
  if (s.ids) s.ids = ids;
}

// Same test as DBCD: an encrypted section whose records are all zero is skipped when its first
// ID (or first offset map entry) is zero too.
function isZeroFilled(c: Cursor, h: SectionHeader): boolean {
  if (h.indexDataSize > 0 || h.copyTableCount > 0 || h.copyTableSize > 0) {
    c.need(4, 'ID list');
    return c.view.getUint32(c.pos, true) === 0;
  }
  if (h.offsetMapIdCount > 0) {
    c.need(6, 'offset map');
    return c.view.getUint16(c.pos + 4, true) === 0;
  }
  return true;
}
