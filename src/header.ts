import { DbcError } from './errors.js';

export type DbcFormat = 'WDBC' | 'WDB2';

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
  /** Bytes before the records: the header plus, in WDB2, the ID index and string lengths. */
  dataOffset: number;
}

const MAGIC_WDBC = 0x43424457;
const MAGIC_WDB2 = 0x32424457;
const UNSUPPORTED = [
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

export function magicOf(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes.subarray(0, 4));
}

/** Reads and checks the header of a WDBC or WDB2 file. */
export function readDbcHeader(bytes: Uint8Array): DbcHeader {
  if (!(bytes instanceof Uint8Array)) throw new DbcError('BAD_INPUT', 'Expected a Uint8Array');
  if (bytes.length < 4) throw new DbcError('TRUNCATED', 'The file is shorter than its magic');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== MAGIC_WDBC && magic !== MAGIC_WDB2) {
    const text = magicOf(bytes);
    if (UNSUPPORTED.includes(text)) {
      throw new DbcError('UNSUPPORTED', `${text} files are not supported yet`);
    }
    throw new DbcError('BAD_MAGIC', 'Not a DBC or DB2 file');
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
