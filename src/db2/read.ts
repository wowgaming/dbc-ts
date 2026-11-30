// Decodes the records of WDB3 to WDC5 files into fixed-layout rows: every column at its natural
// size (1, 2, 4 or 8 bytes; strings as an offset into a string pool), so the table code reads
// and edits them like WDBC records.
import { readBits, signExtend } from '../bits.js';
import { DbcError } from '../errors.js';
import type { FieldSchema, TableSchema } from '../schema.js';
import { decodeUtf8, StringPool } from '../strings.js';
import {
  COMMON,
  FLAG_INDEX,
  FLAG_SECONDARY_KEY,
  FLAG_SPARSE,
  IMMEDIATE,
  NONE,
  PALLET,
  PALLET_ARRAY,
  SIGNED_IMMEDIATE,
  WDB6_COMMON_BYTES,
  type Db2Layout,
  type SectionData,
} from './layout.js';

/** A column of the table as the canonical rows store it. */
export interface CanonicalColumn {
  name: string;
  type: FieldSchema['type'];
  count: number;
  /** Byte offset in the canonical row. */
  offset: number;
  /** Bytes per element in the canonical row. */
  size: number;
  nonInline: boolean;
  isId: boolean;
  isRelation: boolean;
}

export type PlanKind = 'bits' | 'common' | 'pallet' | 'palletArray' | 'wdb6common';

/** How one field of the file is stored, and which canonical column it fills. */
export interface FieldPlan {
  column: CanonicalColumn;
  kind: PlanKind;
  /** Bits per element ('bits'), or bits of the pallet index. */
  bits: number;
  signed: boolean;
  isString: boolean;
  /** WDB6 values that override the record values, by row ID. */
  override?: Map<number, number>;
}

export interface RowInfo {
  section: number;
  /** Read from the copy table (or a shared sparse record). */
  copy: boolean;
}

export interface ModernTable {
  layout: Db2Layout;
  schema: TableSchema;
  plans: FieldPlan[];
  /** Canonical column per schema field, in schema order. */
  columns: CanonicalColumn[];
  rowSize: number;
  rows: Uint8Array[];
  info: RowInfo[];
  pool: StringPool;
  /** Whether IDs come from an ID list rather than the records. */
  idList: boolean;
  /** File field holding the ID when there is no ID list, or -1. */
  idField: number;
  idColumn: CanonicalColumn | undefined;
  relationColumn: CanonicalColumn | undefined;
}

const INT_SIZE: Record<string, number> = {
  int8: 1,
  uint8: 1,
  int16: 2,
  uint16: 2,
  int32: 4,
  uint32: 4,
  int64: 8,
  uint64: 8,
  float: 4,
  string: 4,
  locstring: 4,
};

export function hasIdList(l: Db2Layout): boolean {
  return (l.flags & FLAG_INDEX) !== 0 || l.sections.some((s) => s.header.indexDataSize > 0);
}

function hasRelations(l: Db2Layout): boolean {
  return (
    (l.flags & FLAG_SECONDARY_KEY) !== 0 ||
    l.sections.some((s) => s.header.parentLookupDataSize > 0)
  );
}

function uintType(bits: number, signed = false): FieldSchema['type'] {
  const size = bits <= 8 ? 8 : bits <= 16 ? 16 : bits <= 32 ? 32 : 64;
  return `${signed ? '' : 'u'}int${size}` as FieldSchema['type'];
}

/**
 * A layout read from the file itself, for tables opened without a schema: one unsigned column
 * per field (strings show as their offsets), plus the ID list and relationship columns.
 */
export function rawModernSchema(l: Db2Layout): TableSchema {
  const fields: FieldSchema[] = [];
  const idList = hasIdList(l);
  if (idList) fields.push({ name: 'ID', type: 'uint32', isId: true, nonInline: true });
  if (l.format === 'WDB3' || l.format === 'WDB4') {
    if ((l.flags & FLAG_SPARSE) !== 0 || l.recordSize !== l.fieldCount * 4) {
      throw new DbcError(
        'SCHEMA_REQUIRED',
        `${l.format} records of ${l.recordSize} bytes for ${l.fieldCount} fields need a schema`,
      );
    }
    for (let i = 0; i < l.fieldCount; i++) fields.push({ name: `field_${i}`, type: 'uint32' });
    if (!idList && fields.length > 0) fields[0]!.isId = true;
  } else {
    if (l.flags & FLAG_SPARSE) {
      throw new DbcError('SCHEMA_REQUIRED', 'Sparse tables hold inline strings: pass a schema');
    }
    for (let i = 0; i < l.totalFieldCount; i++) {
      const field: FieldSchema = { name: `field_${i}`, type: 'uint32' };
      const meta = l.fieldMeta[i];
      const column = l.columnMeta[i];
      if (column) {
        const c = column.compression;
        if (c === NONE) {
          const bits = 32 - meta!.bits;
          field.type = uintType(bits);
          if (column.size > bits) field.arraySize = column.size / bits;
        } else if (c === IMMEDIATE || c === SIGNED_IMMEDIATE) {
          const signed = c === SIGNED_IMMEDIATE || (l.format === 'WDC1' && (column.c & 1) === 1);
          field.type = uintType(column.b, signed);
        } else if (c === PALLET_ARRAY && column.c > 1) {
          field.arraySize = column.c;
        }
      } else if (meta) {
        const bytes = (32 - meta.bits) / 8;
        field.type = uintType(bytes * 8);
        const next = l.fieldMeta[i + 1]?.offset ?? l.recordSize;
        const count = Math.floor((next - meta.offset) / bytes);
        if (count > 1) field.arraySize = count;
      }
      if (!idList && i === l.idIndex) field.isId = true;
      fields.push(field);
    }
  }
  if (hasRelations(l)) {
    fields.push({ name: 'RelationID', type: 'uint32', isRelation: true, nonInline: true });
  }
  return { locales: 1, fields };
}

/** Canonical columns for a schema; adds an ID column when the file has an ID list and the
 * schema has none. */
export function canonicalColumns(schema: TableSchema, l: Db2Layout): TableSchema {
  if (schema.locales !== 1) {
    throw new DbcError('BAD_INPUT', `${l.format} files have one locale per string`);
  }
  const idList = hasIdList(l);
  const nonInlineId = schema.fields.find((f) => f.nonInline && f.isId);
  if (idList && !nonInlineId) {
    const name = schema.fields.some((f) => f.name === 'ID') ? '_ID' : 'ID';
    return wdb6CommonColumns(
      {
        ...schema,
        fields: [
          { name, type: 'int32', isId: true, nonInline: true },
          ...schema.fields.map((f) => (f.isId ? { ...f, isId: false } : f)),
        ],
      },
      l,
    );
  }
  if (!idList && nonInlineId) {
    throw new DbcError(
      'SCHEMA_MISMATCH',
      `${schema.name ?? 'The schema'} expects an ID list, the file has none`,
    );
  }
  return wdb6CommonColumns(schema, l);
}

// WDB6 common data type to column type. Aligned files pad every value to 4 bytes.
const WDB6_COMMON_TYPES: FieldSchema['type'][] = ['uint32', 'uint16', 'uint8', 'float', 'uint32'];

/**
 * WDB6 fields past `fieldCount` live only in the common data, and WoWDBDefs often leaves them out
 * or lists them as non-inline relations. Without a relationship map, such non-inline columns are
 * read from the common data in order, and the remaining common columns get raw `field_<n>`
 * columns, so every value is kept on a write.
 */
function wdb6CommonColumns(schema: TableSchema, l: Db2Layout): TableSchema {
  if (l.format !== 'WDB6') return schema;
  const inline = schema.fields.filter((f) => !f.nonInline);
  if (inline.length < l.fieldCount || inline.length >= l.totalFieldCount) return schema;
  const moved = hasRelations(l)
    ? []
    : schema.fields
        .filter((f) => f.nonInline && !f.isId)
        .slice(0, l.totalFieldCount - inline.length);
  const fields = [
    ...schema.fields.filter((f) => !moved.includes(f)),
    ...moved.map((f) => ({ ...f, nonInline: false })),
  ];
  for (let i = inline.length + moved.length; i < l.totalFieldCount; i++) {
    const t = l.commonTypes[i] ?? 4;
    const type = l.commonAligned && t !== 3 ? 'uint32' : (WDB6_COMMON_TYPES[t] ?? 'uint32');
    fields.push({ name: `field_${i}`, type });
  }
  return { ...schema, fields };
}

function layoutColumns(schema: TableSchema): { columns: CanonicalColumn[]; size: number } {
  let offset = 0;
  const columns = schema.fields.map((f) => {
    const size = INT_SIZE[f.type]!;
    const column: CanonicalColumn = {
      name: f.name,
      type: f.type,
      count: f.arraySize ?? 1,
      offset,
      size,
      nonInline: f.nonInline === true,
      isId: f.isId === true,
      isRelation: f.isRelation === true,
    };
    offset += size * column.count;
    return column;
  });
  return { columns, size: offset };
}

function mismatch(schema: TableSchema, detail: string): never {
  throw new DbcError('SCHEMA_MISMATCH', `${schema.name ?? 'The schema'} does not fit: ${detail}`);
}

function buildPlans(l: Db2Layout, schema: TableSchema, columns: CanonicalColumn[]): FieldPlan[] {
  const inline = columns.filter((c) => !c.nonInline);
  const expected = l.format === 'WDB3' || l.format === 'WDB4' ? undefined : l.totalFieldCount;
  if (expected !== undefined && inline.length !== expected) {
    mismatch(schema, `${inline.length} inline columns for ${expected} fields`);
  }
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const wdc = l.format.startsWith('WDC') || l.format === 'CLS1';
  let bytes = 0;
  const plans = inline.map((column, i): FieldPlan => {
    const isString = column.type === 'string' || column.type === 'locstring';
    const plan: FieldPlan = {
      column,
      kind: 'bits',
      bits: column.size * 8,
      signed: false,
      isString,
    };
    const meta = l.fieldMeta[i];
    const cm = l.columnMeta[i];
    const name = column.name;
    if (cm) {
      const c = cm.compression;
      if (c === NONE) {
        plan.bits = 32 - meta!.bits;
        if (cm.size !== 0 && plan.bits * column.count !== cm.size) {
          mismatch(schema, `${name} has ${column.count} elements, the file stores ${cm.size} bits`);
        }
      } else if (c === IMMEDIATE || c === SIGNED_IMMEDIATE) {
        plan.bits = cm.b;
        // WDC1 marks signed values with flag 1; later formats use their own compression type.
        plan.signed = c === SIGNED_IMMEDIATE || (l.format === 'WDC1' && (cm.c & 1) === 1);
      } else if (c === COMMON) {
        plan.kind = 'common';
      } else if (c === PALLET || c === PALLET_ARRAY) {
        plan.kind = c === PALLET ? 'pallet' : 'palletArray';
        plan.bits = cm.b;
        const cardinality = c === PALLET ? 1 : cm.c;
        if (column.count !== cardinality) {
          mismatch(schema, `${name} has ${column.count} elements, the file stores ${cardinality}`);
        }
      } else {
        throw new DbcError('UNSUPPORTED', `Unknown compression ${c} for ${name}`);
      }
      if (c !== NONE && c !== PALLET_ARRAY && column.count !== 1) {
        mismatch(schema, `${name} is an array, the file stores one value`);
      }
    } else if (i >= l.fieldCount) {
      plan.kind = 'wdb6common';
      // The writer stores each value at the width of its common data type: another size would
      // cut values. Aligned files pad values to 4 bytes, so 4-byte columns fit them too.
      const t = l.commonTypes[i] ?? 4;
      const width = WDB6_COMMON_BYTES[t] ?? 4;
      const size = column.size * column.count;
      if (size !== width && !(l.commonAligned && size === 4)) {
        mismatch(schema, `${name} takes ${size} bytes, the common data stores ${width}`);
      }
    } else if (meta && !wdc) {
      plan.bits = 32 - meta.bits;
      if (plan.bits <= 0 || plan.bits > 64 || plan.bits % 8 !== 0) {
        throw new DbcError('BAD_HEADER', `Invalid size for field ${i}`);
      }
      const next = l.fieldMeta[i + 1];
      if (next && !sparse && next.offset - meta.offset !== (plan.bits / 8) * column.count) {
        mismatch(schema, `${name} takes ${next.offset - meta.offset} bytes in the file`);
      }
      if (l.commons[i]?.size) plan.override = l.commons[i];
    }
    // Fixed-size fields wider than the schema type would lose bits on a save.
    const fixed = !cm || cm.compression === NONE;
    if (fixed && plan.kind === 'bits' && plan.bits > column.size * 8 && !isString) {
      mismatch(schema, `${name} is ${plan.bits} bits in the file`);
    }
    if (isString && !sparse && (plan.kind !== 'bits' || plan.bits !== 32)) {
      mismatch(schema, `${name} is not stored as a string offset`);
    }
    if (plan.kind === 'bits') bytes += (plan.bits / 8) * column.count;
    return plan;
  });
  if (!sparse && !wdc && bytes > l.recordSize) {
    mismatch(schema, `${bytes} bytes per record, the file has ${l.recordSize}`);
  }
  return plans;
}

/** Writes raw bits of a value into a canonical row element of 1, 2, 4 or 8 bytes. */
export function setRaw(row: Uint8Array, at: number, size: number, value: number | bigint): void {
  const dv = new DataView(row.buffer, row.byteOffset, row.byteLength);
  if (size === 8) dv.setBigUint64(at, BigInt.asUintN(64, BigInt(value)), true);
  else {
    const n = typeof value === 'bigint' ? Number(BigInt.asUintN(32, value)) : value;
    if (size === 4) dv.setUint32(at, n >>> 0, true);
    else if (size === 2) dv.setUint16(at, n & 0xffff, true);
    else dv.setUint8(at, n & 0xff);
  }
}

function readString(block: Uint8Array, offset: number, cache: Map<number, string>): string {
  const cached = cache.get(offset);
  if (cached !== undefined) return cached;
  if (offset < 0 || offset >= block.length) {
    if (offset === 0) return '';
    throw new DbcError('BAD_STRING', `String offset ${offset} is outside the string block`);
  }
  let end = block.indexOf(0, offset);
  if (end < 0) end = block.length;
  const text = decodeUtf8(block.subarray(offset, end));
  cache.set(offset, text);
  return text;
}

export function decodeModern(l: Db2Layout, given: TableSchema): ModernTable {
  const schema = canonicalColumns(given, l);
  const { columns, size: rowSize } = layoutColumns(schema);
  const plans = buildPlans(l, schema, columns);
  const idList = hasIdList(l);
  const sparse = (l.flags & FLAG_SPARSE) !== 0;
  const idColumn = columns.find((c) => c.isId && c.count === 1 && c.type !== 'float');
  let idField = -1;
  if (!idList) {
    idField =
      l.format === 'WDB3' || l.format === 'WDB4'
        ? plans.findIndex((p) => p.column === idColumn)
        : l.idIndex;
  }
  const relationColumn = columns.find((c) => c.nonInline && c.isRelation);
  const pool = new StringPool(new Uint8Array(0));
  pool.intern('');
  const rows: Uint8Array[] = [];
  const info: RowInfo[] = [];
  const byId = new Map<number, number>();
  const relative = !sparse && !['WDB3', 'WDB4', 'WDB5', 'WDB6', 'WDC1'].includes(l.format);
  const allStrings = relative ? concat(l.sections.map((s) => s.strings)) : new Uint8Array(0);
  const stringCache = new Map<number, string>();
  const values: (number | bigint)[][] = [];
  let recordBase = 0;

  l.sections.forEach((section, sectionIndex) => {
    const first = recordBase;
    recordBase += section.header.recordCount;
    if (section.skipped) return;
    const strings = relative ? allStrings : section.strings;
    const cache = relative ? stringCache : new Map<number, string>();
    const count = section.sparse ? section.sparse.length : section.header.recordCount;
    // Inline IDs win over the offset map ID list, as in DBCD.
    const ids = section.ids ?? (idField < 0 ? section.offsetMapIds : undefined);
    if (count > 0 && !ids && idField < 0) {
      throw new DbcError(
        'SCHEMA_MISMATCH',
        'No ID list in the file and no inline ID in the schema',
      );
    }
    const stringBase = l.recordCount * l.recordSize;
    for (let r = 0; r < count; r++) {
      const startBit = section.sparse ? section.sparse[r]!.start * 8 : r * l.recordSize * 8;
      let bit = startBit;
      values.length = 0;
      for (const [f, plan] of plans.entries()) {
        const elements: (number | bigint)[] = [];
        values.push(elements);
        if (plan.kind === 'common' || plan.kind === 'wdb6common') continue;
        if (plan.kind !== 'bits') {
          const index = readBits(section.records, bit, plan.bits) as number;
          bit += plan.bits;
          for (let e = 0; e < plan.column.count; e++) elements.push(palletValue(l, f, index, e));
          continue;
        }
        for (let e = 0; e < plan.column.count; e++) {
          if (plan.isString && sparse) {
            const at = bit >> 3;
            let end = section.records.indexOf(0, at);
            if (end < 0) end = section.records.length;
            elements.push(pool.intern(decodeUtf8(section.records.subarray(at, end))));
            bit = (end + 1) * 8;
            continue;
          }
          let raw = readBits(section.records, bit, plan.bits);
          if (plan.signed) raw = signExtend(raw, plan.bits);
          if (plan.isString) {
            const value = raw as number;
            let text: string;
            if (relative) {
              const field = (first + r) * l.recordSize + ((bit - startBit) >> 3);
              text = value === 0 ? '' : readString(strings, value + field - stringBase, cache);
            } else {
              text = readString(strings, value, cache);
            }
            raw = pool.intern(text);
          }
          elements.push(raw);
          bit += plan.bits;
        }
      }
      const id = ids ? ids[r]! : Number(values[idField]![0]!) | 0;
      const row = new Uint8Array(rowSize);
      plans.forEach((plan, f) => {
        const column = plan.column;
        let elements = values[f]!;
        if (plan.kind === 'common') {
          elements = [l.commons[f]!.get(id) ?? l.columnMeta[f]!.a];
        } else if (plan.kind === 'wdb6common') {
          elements = [l.commons[f]?.get(id) ?? 0];
        } else if (plan.override?.has(id)) {
          elements = [plan.override.get(id)!];
        }
        elements.forEach((v, e) => setRaw(row, column.offset + e * column.size, column.size, v));
      });
      if (idList && idColumn) setRaw(row, idColumn.offset, idColumn.size, id);
      if (relationColumn) {
        const relation =
          section.relations?.get(section.relationById ? (section.offsetMapIds?.[r] ?? id) : r) ??
          section.foreignKeys?.[id - l.minId] ??
          0;
        setRaw(row, relationColumn.offset, relationColumn.size, relation);
      }
      byId.set(id, rows.length);
      rows.push(row);
      info.push({ section: sectionIndex, copy: false });
    }
    for (const [id, source] of [...section.sparseCopies, ...section.copies]) {
      const from = byId.get(source);
      if (from === undefined) {
        throw new DbcError('BAD_HEADER', `Row ${id} copies row ${source}, which does not exist`);
      }
      const row = rows[from]!.slice();
      if (idColumn) setRaw(row, idColumn.offset, idColumn.size, id);
      // WDB3 to WDB6 secondary keys are stored per ID, copies included.
      if (relationColumn && section.foreignKeys) {
        const relation = section.foreignKeys[id - l.minId] ?? 0;
        setRaw(row, relationColumn.offset, relationColumn.size, relation);
      }
      byId.set(id, rows.length);
      rows.push(row);
      info.push({ section: sectionIndex, copy: true });
    }
  });

  return {
    layout: l,
    schema,
    plans,
    columns,
    rowSize,
    rows,
    info,
    pool,
    idList,
    idField,
    idColumn,
    relationColumn,
  };
}

function palletValue(l: Db2Layout, field: number, index: number, element: number): number {
  const count = l.columnMeta[field]!.compression === PALLET_ARRAY ? l.columnMeta[field]!.c : 1;
  const value = l.pallets[field]![index * count + element];
  if (value === undefined) {
    throw new DbcError('BAD_HEADER', `Pallet index ${index} is out of range for field ${field}`);
  }
  return value;
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export type { SectionData };
