import { modernFormatOf, parseLayout, type ModernFormat } from './db2/layout.js';
import { DbcError } from './errors.js';

export type DbcFormat = 'WDBC' | 'WDB2' | ModernFormat;

/** Header fields of WDB3 and later files. */
export interface Db2Header {
  tableHash: number;
  /** Layout hash as 8 upper-case hex digits, as WoWDBDefs writes it; `undefined` before WDB5. */
  layoutHash: string | undefined;
  /** WDB3 and WDB4 only. */
  build: number | undefined;
  locale: number;
  /** `1` sparse (offset map, inline strings), `2` secondary keys, `4` ID list. */
  flags: number;
  /** Field holding the ID when there is no ID list (WDB5 and later). */
  idIndex: number;
  minId: number;
  maxId: number;
  /** Fields, including the WDB6 fields kept only in the common data. */
  totalFieldCount: number;
  /** Sections (WDC2 and later); 1 for older formats. */
  sectionCount: number;
  /** WDC5: the schema string, e.g. `WowStatic_Patch_10_2_5`. */
  schemaString: string | undefined;
}

/** Extra header fields of a WDB2 file. */
export interface Wdb2Header {
  tableHash: number;
  build: number;
  timestamp: number;
  /** Whether the header has the 20 extra bytes below, which builds after 12880 write. */
  extended: boolean;
  minId: number;
  maxId: number;
  locale: number;
  copyTableSize: number;
}

export interface DbcHeader {
  format: DbcFormat;
  recordCount: number;
  fieldCount: number;
  recordSize: number;
  stringBlockSize: number;
  wdb2?: Wdb2Header;
  db2?: Db2Header;
  /** Bytes before the records: the header plus, in WDB2, the ID index and string lengths. */
  dataOffset: number;
}

const MAGIC_WDBC = 0x43424457;
const MAGIC_WDB2 = 0x32424457;
export function magicOf(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes.subarray(0, 4));
}

/** Reads and checks the header of a DBC or DB2 file of any format. */
export function readDbcHeader(bytes: Uint8Array): DbcHeader {
  if (!(bytes instanceof Uint8Array)) throw new DbcError('BAD_INPUT', 'Expected a Uint8Array');
  if (bytes.length < 4) throw new DbcError('TRUNCATED', 'The file is shorter than its magic');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== MAGIC_WDBC && magic !== MAGIC_WDB2) {
    if (!modernFormatOf(magicOf(bytes))) throw new DbcError('BAD_MAGIC', 'Not a DBC or DB2 file');
    return modernHeader(bytes);
  }
  const format: DbcFormat = magic === MAGIC_WDBC ? 'WDBC' : 'WDB2';
  const baseSize = format === 'WDBC' ? 20 : 32;
  if (bytes.length < baseSize) throw new DbcError('TRUNCATED', 'The file ends inside its header');
  const u32 = (at: number) => view.getUint32(at, true);
  const header: DbcHeader = {
    format,
    recordCount: u32(4),
    fieldCount: u32(8),
    recordSize: u32(12),
    stringBlockSize: u32(16),
    dataOffset: baseSize,
  };

  if (format === 'WDB2') {
    const build = u32(24);
    // Same cut-off as DBCD: builds up to 12880 (4.0 alpha) write the short header.
    const extended = build > 12880;
    const wdb2: Wdb2Header = {
      tableHash: u32(20),
      build,
      timestamp: u32(28),
      extended,
      minId: 0,
      maxId: 0,
      locale: 0,
      copyTableSize: 0,
    };
    if (extended) {
      if (bytes.length < 48) throw new DbcError('TRUNCATED', 'The file ends inside its header');
      wdb2.minId = u32(32);
      wdb2.maxId = u32(36);
      wdb2.locale = u32(40);
      wdb2.copyTableSize = u32(44);
      header.dataOffset = 48;
      if (wdb2.copyTableSize !== 0) {
        throw new DbcError('UNSUPPORTED', 'WDB2 files with a copy table are not supported');
      }
      if (wdb2.maxId !== 0) {
        if (wdb2.maxId < wdb2.minId) {
          throw new DbcError('BAD_HEADER', `maxId ${wdb2.maxId} is below minId ${wdb2.minId}`);
        }
        header.dataOffset += (wdb2.maxId - wdb2.minId + 1) * 6;
      }
    }
    header.wdb2 = wdb2;
  }

  if (header.recordCount > 0 && header.recordSize === 0) {
    throw new DbcError('BAD_HEADER', 'Records are declared with a size of 0 bytes');
  }
  const end = header.dataOffset + header.recordCount * header.recordSize + header.stringBlockSize;
  if (bytes.length < end) {
    throw new DbcError('TRUNCATED', `The file is ${bytes.length} bytes, its header needs ${end}`);
  }
  return header;
}

function modernHeader(bytes: Uint8Array): DbcHeader {
  const l = parseLayout(bytes, true);
  const old = l.format === 'WDB3' || l.format === 'WDB4';
  const end = l.schemaString.indexOf(0);
  return {
    format: l.format,
    recordCount: l.recordCount,
    fieldCount: l.fieldCount,
    recordSize: l.recordSize,
    stringBlockSize: l.stringTableSize,
    dataOffset: l.headerSize,
    db2: {
      tableHash: l.tableHash,
      layoutHash: old ? undefined : l.layoutHash.toString(16).toUpperCase().padStart(8, '0'),
      build: old ? l.build : undefined,
      locale: l.locale,
      flags: l.flags,
      idIndex: l.idIndex,
      minId: l.minId,
      maxId: l.maxId,
      totalFieldCount: l.totalFieldCount,
      sectionCount: l.sectionCount,
      schemaString:
        l.format === 'WDC5'
          ? String.fromCharCode(...l.schemaString.subarray(0, end < 0 ? 128 : end))
          : undefined,
    },
  };
}
