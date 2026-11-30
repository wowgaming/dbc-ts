import { DbcError } from './errors.js';
import { readDbcHeader, type DbcFormat, type DbcHeader, type Wdb2Header } from './header.js';
import { elementBytes, elementFieldCount, type TableSchema, type ValueType } from './schema.js';
import { encodeUtf8, StringPool } from './strings.js';

/** A localized string with more than one locale: one value per locale plus the flags field. */
export interface LocString {
  values: string[];
  flags: number;
}

export type ScalarValue = number | bigint | string | LocString;
export type CellValue = ScalarValue | ScalarValue[];
export type Row = Record<string, CellValue>;

/** A column as an editor shows it. */
export interface Column {
  name: string;
  type: ValueType;
  /** 1 for a single value. */
  arraySize: number;
  isArray: boolean;
  /** `locstring` with one string per locale; its values are `LocString` objects. */
  localized: boolean;
  isId: boolean;
  isRelation: boolean;
  foreignKey?: { table: string; column: string };
  verified: boolean;
  comment?: string;
  /** Byte offset in the record. */
  offset: number;
  /** Bytes per element. */
  elementSize: number;
}

export interface OpenOptions {
  /**
   * Layout of the table. Without one, a table whose records are all 4-byte fields opens with one
   * `uint32` column per field, named `field_0`, `field_1`, …
   */
  schema?: TableSchema;
}

export interface WriteOptions {
  /**
   * `preserve` (default) keeps the original string block and appends new strings, so unchanged
   * records keep their bytes. `compact` writes a new block holding only the strings in use, each
   * once.
   */
  strings?: 'preserve' | 'compact';
}

const INT_RANGES: Record<string, [bigint, bigint]> = {
  int8: [-128n, 127n],
  uint8: [0n, 255n],
  int16: [-32768n, 32767n],
  uint16: [0n, 65535n],
  int32: [-2147483648n, 2147483647n],
  uint32: [0n, 4294967295n],
  int64: [-(2n ** 63n), 2n ** 63n - 1n],
  uint64: [0n, 2n ** 64n - 1n],
};

function rawSchema(header: DbcHeader): TableSchema {
  if (header.recordSize !== header.fieldCount * 4) {
    throw new DbcError(
      'SCHEMA_REQUIRED',
      `Records are ${header.recordSize} bytes for ${header.fieldCount} fields: pass a schema`,
    );
  }
  return {
    locales: 1,
    fields: Array.from({ length: header.fieldCount }, (_, i) => ({
      name: `field_${i}`,
      type: 'uint32' as const,
    })),
  };
}

function buildColumns(schema: TableSchema, header: DbcHeader): Column[] {
  const locales = schema.locales;
  if (!Number.isInteger(locales) || locales < 1) {
    throw new DbcError('BAD_INPUT', `Invalid locale count ${locales}`);
  }
  const columns: Column[] = [];
  const names = new Set<string>();
  let offset = 0;
  let fieldCount = 0;
  let allFourBytes = true;
  for (const field of schema.fields) {
    if (names.has(field.name)) throw new DbcError('BAD_INPUT', `Duplicate column ${field.name}`);
    names.add(field.name);
    const elementSize = elementBytes(field.type, locales);
    if (!elementSize) throw new DbcError('BAD_INPUT', `Unknown type ${field.type}`);
    const arraySize = field.arraySize ?? 1;
    if (!Number.isInteger(arraySize) || arraySize < 1) {
      throw new DbcError('BAD_INPUT', `Invalid array size for ${field.name}`);
    }
    const column: Column = {
      name: field.name,
      type: field.type,
      arraySize,
      isArray: field.arraySize !== undefined,
      localized: field.type === 'locstring' && locales > 1,
      isId: field.isId === true,
      isRelation: field.isRelation === true,
      verified: field.verified !== false,
      offset,
      elementSize,
    };
    if (field.foreignKey) column.foreignKey = { ...field.foreignKey };
    if (field.comment) column.comment = field.comment;
    columns.push(column);
    if (elementSize !== (column.localized ? (locales + 1) * 4 : 4)) allFourBytes = false;
    offset += elementSize * arraySize;
    fieldCount += elementFieldCount(field.type, locales) * arraySize;
  }
  // WDB2 pads records to their widest field; the gap must stay below one 8-byte field.
  const mismatch =
    offset > header.recordSize ||
    header.recordSize - offset >= 8 ||
    (allFourBytes && header.recordSize !== offset) ||
    (allFourBytes && fieldCount !== header.fieldCount);
  if (mismatch) {
    throw new DbcError(
      'SCHEMA_MISMATCH',
      `${schema.name ?? 'The schema'} describes ${fieldCount} fields in ${offset} bytes, ` +
        `the file has ${header.fieldCount} fields in ${header.recordSize} bytes`,
    );
  }
  return columns;
}

/**
 * An open WDBC or WDB2 table. Records keep their raw bytes and are decoded on access, so
 * fields the schema gets wrong and padding survive a save untouched.
 */
export class DbcTable {
  readonly format: DbcFormat;
  readonly columns: readonly Column[];
  readonly schema: TableSchema;
  readonly fieldCount: number;
  readonly recordSize: number;
  /** WDB2 header fields; `undefined` for WDBC. */
  readonly wdb2: Readonly<Wdb2Header> | undefined;
  /** The primary key column, if the schema names one. */
  readonly idColumn: Column | undefined;

  private readonly rows: Uint8Array[];
  private readonly pool: StringPool;
  private readonly wdb2Index: Uint8Array;
  private readonly trailing: Uint8Array;
  private readonly byName = new Map<string, Column>();
  private idMap: Map<number | bigint, number> | undefined;
  private modified = false;

  private constructor(bytes: Uint8Array, options: OpenOptions) {
    const header = readDbcHeader(bytes);
    // One copy, so the caller's buffer is never changed by edits.
    const data = bytes.slice();
    this.format = header.format;
    this.fieldCount = header.fieldCount;
    this.recordSize = header.recordSize;
    this.wdb2 = header.wdb2;
    this.schema = options.schema ?? rawSchema(header);
    this.columns = buildColumns(this.schema, header);
    for (const column of this.columns) this.byName.set(column.name, column);
    this.idColumn = this.columns.find((c) => c.isId && !c.isArray && isIntType(c.type));

    const headerSize = header.wdb2?.extended ? 48 : header.format === 'WDB2' ? 32 : 20;
    this.wdb2Index = data.subarray(headerSize, header.dataOffset);
    this.rows = [];
    let at = header.dataOffset;
    for (let i = 0; i < header.recordCount; i++, at += header.recordSize) {
      this.rows.push(data.subarray(at, at + header.recordSize));
    }
    this.pool = new StringPool(data.subarray(at, at + header.stringBlockSize));
    this.trailing = data.subarray(at + header.stringBlockSize);
  }

  /** Opens a WDBC (`.dbc`) or WDB2 (`.db2`) file. */
  static open(bytes: Uint8Array, options: OpenOptions = {}): DbcTable {
    return new DbcTable(bytes, options);
  }

  get rowCount(): number {
    return this.rows.length;
  }

  /** Whether anything changed since the file was opened. */
  get isModified(): boolean {
    return this.modified;
  }

  getColumn(name: string): Column {
    const column = this.byName.get(name);
    if (!column) throw new DbcError('BAD_INPUT', `No column named ${name}`);
    return column;
  }

  getRow(row: number): Row {
    const bytes = this.rowBytes(row);
    const out: Row = {};
    for (const column of this.columns) out[column.name] = this.readCell(bytes, column);
    return out;
  }

  /** The value of a column, or of one element when `index` is given for an array column. */
  getValue(row: number, column: string, index?: number): CellValue {
    const bytes = this.rowBytes(row);
    const col = this.getColumn(column);
    if (index === undefined) return this.readCell(bytes, col);
    return this.readElement(bytes, col, this.checkIndex(col, index));
  }

  /**
   * Sets a column, or one element when `index` is given. Array columns without `index` take an
   * array of `arraySize` values.
   */
  setValue(row: number, column: string, value: CellValue, index?: number): void {
    const bytes = this.rowBytes(row);
    const col = this.getColumn(column);
    if (index !== undefined) {
      this.writeElement(bytes, col, this.checkIndex(col, index), value);
    } else {
      this.writeCell(bytes, col, value);
    }
    this.touched(col);
  }

  /** Sets several columns of a row; columns not in `values` keep their value. */
  setRow(row: number, values: Partial<Row>): void {
    const bytes = this.rowBytes(row);
    for (const [name, value] of Object.entries(values)) {
      const col = this.getColumn(name);
      this.writeCell(bytes, col, value as CellValue);
      this.touched(col);
    }
  }

  /**
   * Appends a row and returns its index. Unset numbers are 0 and unset strings empty. When the
   * table has an ID column and `values` does not set it, the row gets the highest ID plus one.
   */
  addRow(values: Partial<Row> = {}): number {
    return this.insertRow(this.rows.length, values);
  }

  /** Inserts a row before `row` (or at the end when `row === rowCount`); see `addRow`. */
  insertRow(row: number, values: Partial<Row> = {}): number {
    if (!Number.isInteger(row) || row < 0 || row > this.rows.length) {
      throw new DbcError('BAD_INPUT', `Row ${row} is out of range`);
    }
    const bytes = new Uint8Array(this.recordSize);
    for (const column of this.columns) {
      if (column.type === 'string' || column.type === 'locstring') {
        this.writeCell(bytes, column, this.emptyValue(column));
      }
    }
    const id = this.idColumn;
    if (id && values[id.name] === undefined) {
      this.writeCell(bytes, id, this.nextId(id));
    }
    for (const [name, value] of Object.entries(values)) {
      this.writeCell(bytes, this.getColumn(name), value as CellValue);
    }
    this.rows.splice(row, 0, bytes);
    this.idMap = undefined;
    this.modified = true;
    return row;
  }

  deleteRow(row: number): void {
    this.rowBytes(row);
    this.rows.splice(row, 1);
    this.idMap = undefined;
    this.modified = true;
  }

  /** Index of the first row with this ID, or -1. Needs an ID column. */
  findRowById(id: number | bigint): number {
    const column = this.idColumn;
    if (!column) throw new DbcError('BAD_INPUT', 'The table has no ID column');
    if (!this.idMap) {
      this.idMap = new Map();
      for (let i = 0; i < this.rows.length; i++) {
        const value = this.readElement(this.rows[i]!, column, 0) as number | bigint;
        if (!this.idMap.has(value)) this.idMap.set(value, i);
      }
    }
    const key = column.elementSize === 8 ? BigInt(id) : Number(id);
    return this.idMap.get(key) ?? -1;
  }

  /** Writes the table in its own format. */
  toBytes(options: WriteOptions = {}): Uint8Array {
    let rows = this.rows;
    let pool = this.pool;
    if (options.strings === 'compact') {
      pool = new StringPool(new Uint8Array(0));
      pool.intern('');
      rows = this.rows.map((source) => {
        const copy = source.slice();
        for (const column of this.columns) {
          if (column.type !== 'string' && column.type !== 'locstring') continue;
          this.forEachOffset(column, (at) => {
            const offset = view(source).getUint32(at, true);
            view(copy).setUint32(at, pool.intern(this.pool.read(offset)), true);
          });
        }
        return copy;
      });
    }
    const strings = pool.bytes();
    const index = this.format === 'WDB2' ? this.wdb2IndexBytes(rows, pool) : undefined;
    const headerSize = this.format === 'WDBC' ? 20 : this.wdb2!.extended ? 48 : 32;
    const indexBytes = index?.bytes ?? new Uint8Array(0);
    const size =
      headerSize +
      indexBytes.length +
      rows.length * this.recordSize +
      strings.length +
      this.trailing.length;
    const out = new Uint8Array(size);
    const dv = view(out);
    out.set(encodeUtf8(this.format));
    dv.setUint32(4, rows.length, true);
    dv.setUint32(8, this.fieldCount, true);
    dv.setUint32(12, this.recordSize, true);
    dv.setUint32(16, strings.length, true);
    if (this.format === 'WDB2') {
      const h = this.wdb2!;
      dv.setUint32(20, h.tableHash, true);
      dv.setUint32(24, h.build, true);
      dv.setUint32(28, h.timestamp, true);
      if (h.extended) {
        dv.setUint32(32, index!.minId, true);
        dv.setUint32(36, index!.maxId, true);
        dv.setUint32(40, h.locale, true);
        dv.setUint32(44, h.copyTableSize, true);
      }
    }
    let at = headerSize;
    out.set(indexBytes, at);
    at += indexBytes.length;
    for (const row of rows) {
      out.set(row, at);
      at += this.recordSize;
    }
    out.set(strings, at);
    out.set(this.trailing, at + strings.length);
    return out;
  }

  // WDB2 files after build 12880 may carry, for every ID from minId to maxId, the index of its
  // row and the total length of the row's strings. Unchanged tables write the original arrays.
  private wdb2IndexBytes(
    rows: Uint8Array[],
    pool: StringPool,
  ): { bytes: Uint8Array; minId: number; maxId: number } {
    const h = this.wdb2!;
    if (!h.extended || h.maxId === 0 || !this.modified) {
      return { bytes: this.wdb2Index, minId: h.minId, maxId: h.maxId };
    }
    const id = this.idColumn ?? this.columns[0];
    if (!id || !isIntType(id.type) || id.elementSize > 4) {
      throw new DbcError('UNSUPPORTED', 'Writing the WDB2 ID index needs an integer ID column');
    }
    const ids = rows.map((row) => Number(this.readElement(row, id, 0)));
    if (ids.length === 0) return { bytes: new Uint8Array(0), minId: 0, maxId: 0 };
    let minId = Infinity;
    let maxId = -Infinity;
    for (const value of ids) {
      if (value < minId) minId = value;
      if (value > maxId) maxId = value;
    }
    if (minId < 0) throw new DbcError('BAD_VALUE', 'WDB2 IDs must not be negative');
    const count = maxId - minId + 1;
    const bytes = new Uint8Array(count * 6);
    const dv = view(bytes);
    const base = this.indexBase();
    const seen = new Set<number>();
    rows.forEach((row, i) => {
      const slot = ids[i]! - minId;
      if (seen.has(slot)) return;
      seen.add(slot);
      dv.setUint32(slot * 4, i + base, true);
      let length = 0;
      for (const column of this.columns) {
        if (column.type !== 'string' && column.type !== 'locstring') continue;
        this.forEachOffset(column, (at) => {
          const text = pool.read(view(row).getUint32(at, true));
          if (text !== '') length += encodeUtf8(text).length + 1;
        });
      }
      dv.setUint16(count * 4 + slot * 2, Math.min(length, 0xffff), true);
    });
    return { bytes, minId, maxId };
  }

  // Whether the original index stores row numbers from 0 or from 1. From 1 unless the file
  // shows otherwise, since 0 marks a missing ID.
  private indexBase(): number {
    const h = this.wdb2!;
    const dv = view(this.wdb2Index);
    const original = this.rows;
    const id = this.idColumn ?? this.columns[0]!;
    for (let i = 0; i < Math.min(original.length, 16); i++) {
      const slot = Number(this.readElement(original[i]!, id, 0)) - h.minId;
      if (slot < 0 || slot > h.maxId - h.minId) continue;
      const stored = dv.getUint32(slot * 4, true);
      if (stored === i && i > 0) return 0;
      if (stored === i + 1) return 1;
    }
    return 1;
  }

  private forEachOffset(column: Column, callback: (at: number) => void): void {
    const slots = column.localized ? this.schema.locales : 1;
    for (let e = 0; e < column.arraySize; e++) {
      const base = column.offset + e * column.elementSize;
      for (let s = 0; s < slots; s++) callback(base + s * 4);
    }
  }

  private touched(column: Column): void {
    this.modified = true;
    if (column === this.idColumn) this.idMap = undefined;
  }

  private nextId(column: Column): number | bigint {
    let max: number | bigint = 0;
    for (const row of this.rows) {
      const value = this.readElement(row, column, 0) as number | bigint;
      if (value > max) max = value;
    }
    return typeof max === 'bigint' ? max + 1n : max + 1;
  }

  private emptyValue(column: Column): CellValue {
    const one: ScalarValue = column.localized
      ? { values: Array<string>(this.schema.locales).fill(''), flags: 0 }
      : '';
    return column.isArray ? Array<ScalarValue>(column.arraySize).fill(one) : one;
  }

  private rowBytes(row: number): Uint8Array {
    const bytes = Number.isInteger(row) ? this.rows[row] : undefined;
    if (!bytes) throw new DbcError('BAD_INPUT', `Row ${row} is out of range`);
    return bytes;
  }

  private checkIndex(column: Column, index: number): number {
    if (!Number.isInteger(index) || index < 0 || index >= column.arraySize) {
      throw new DbcError('BAD_INPUT', `Index ${index} is out of range for ${column.name}`);
    }
    return index;
  }

  private readCell(bytes: Uint8Array, column: Column): CellValue {
    if (!column.isArray) return this.readElement(bytes, column, 0);
    const out: ScalarValue[] = [];
    for (let i = 0; i < column.arraySize; i++) out.push(this.readElement(bytes, column, i));
    return out;
  }

  private writeCell(bytes: Uint8Array, column: Column, value: CellValue): void {
    if (!column.isArray) {
      this.writeElement(bytes, column, 0, value);
      return;
    }
    if (!Array.isArray(value) || value.length !== column.arraySize) {
      throw new DbcError(
        'BAD_VALUE',
        `${column.name} takes an array of ${column.arraySize} values`,
      );
    }
    // Check every element before writing any, so a bad value leaves the row unchanged.
    const encoded = value.map((v) => this.encodeElement(column, v));
    encoded.forEach((write, i) => write(bytes, column.offset + i * column.elementSize));
  }

  private readElement(bytes: Uint8Array, column: Column, index: number): ScalarValue {
    const dv = view(bytes);
    const at = column.offset + index * column.elementSize;
    switch (column.type) {
      case 'int8':
        return dv.getInt8(at);
      case 'uint8':
        return dv.getUint8(at);
      case 'int16':
        return dv.getInt16(at, true);
      case 'uint16':
        return dv.getUint16(at, true);
      case 'int32':
        return dv.getInt32(at, true);
      case 'uint32':
        return dv.getUint32(at, true);
      case 'int64':
        return dv.getBigInt64(at, true);
      case 'uint64':
        return dv.getBigUint64(at, true);
      case 'float':
        return dv.getFloat32(at, true);
      case 'string':
        return this.pool.read(dv.getUint32(at, true));
      case 'locstring': {
        if (!column.localized) return this.pool.read(dv.getUint32(at, true));
        const locales = this.schema.locales;
        const values: string[] = [];
        for (let i = 0; i < locales; i++)
          values.push(this.pool.read(dv.getUint32(at + i * 4, true)));
        return { values, flags: dv.getUint32(at + locales * 4, true) };
      }
    }
  }

  private writeElement(bytes: Uint8Array, column: Column, index: number, value: CellValue): void {
    this.encodeElement(column, value)(bytes, column.offset + index * column.elementSize);
  }

  // Validates a value and returns the function that writes it, so writes are all-or-nothing.
  private encodeElement(column: Column, value: CellValue): (bytes: Uint8Array, at: number) => void {
    const bad = (expected: string): never => {
      throw new DbcError('BAD_VALUE', `${column.name} takes ${expected}, got ${describe(value)}`);
    };
    const type = column.type;
    if (type === 'float') {
      if (typeof value !== 'number') bad('a number');
      return (bytes, at) => view(bytes).setFloat32(at, value as number, true);
    }
    if (type === 'string' || (type === 'locstring' && !column.localized)) {
      if (typeof value !== 'string') bad('a string');
      return (bytes, at) => this.writeString(bytes, at, value as string);
    }
    if (type === 'locstring') {
      const loc = value as LocString;
      const locales = this.schema.locales;
      if (
        typeof loc !== 'object' ||
        loc === null ||
        !Array.isArray(loc.values) ||
        loc.values.length > locales ||
        loc.values.some((v) => typeof v !== 'string') ||
        !isInRange(loc.flags, 'uint32')
      ) {
        bad(`{ values: string[] (up to ${locales}), flags: uint32 }`);
      }
      return (bytes, at) => {
        for (let i = 0; i < locales; i++) this.writeString(bytes, at + i * 4, loc.values[i] ?? '');
        view(bytes).setUint32(at + locales * 4, loc.flags, true);
      };
    }
    if (!isInRange(value, type)) bad(`an integer in the ${type} range`);
    const n = value as number | bigint;
    return (bytes, at) => {
      const dv = view(bytes);
      switch (type) {
        case 'int8':
          return dv.setInt8(at, Number(n));
        case 'uint8':
          return dv.setUint8(at, Number(n));
        case 'int16':
          return dv.setInt16(at, Number(n), true);
        case 'uint16':
          return dv.setUint16(at, Number(n), true);
        case 'int32':
          return dv.setInt32(at, Number(n), true);
        case 'uint32':
          return dv.setUint32(at, Number(n), true);
        case 'int64':
          return dv.setBigInt64(at, BigInt(n), true);
        default:
          return dv.setBigUint64(at, BigInt(n), true);
      }
    };
  }

  // Keeps the current offset when the text is unchanged, so equal edits change no bytes.
  private writeString(bytes: Uint8Array, at: number, text: string): void {
    const dv = view(bytes);
    const current = dv.getUint32(at, true);
    if (this.safeRead(current) === text) return;
    dv.setUint32(at, this.pool.intern(text), true);
  }

  private safeRead(offset: number): string | undefined {
    try {
      return this.pool.read(offset);
    } catch {
      return undefined;
    }
  }
}

/** Shorthand for `DbcTable.open`. */
export function openDbc(bytes: Uint8Array, options: OpenOptions = {}): DbcTable {
  return DbcTable.open(bytes, options);
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function isIntType(type: ValueType): boolean {
  return type in INT_RANGES;
}

function isInRange(value: unknown, type: string): boolean {
  let n: bigint;
  if (typeof value === 'bigint') n = value;
  else if (typeof value === 'number' && Number.isSafeInteger(value)) n = BigInt(value);
  else return false;
  const [min, max] = INT_RANGES[type]!;
  return n >= min && n <= max;
}

function describe(value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return String(value);
  return Array.isArray(value) ? 'an array' : typeof value;
}
