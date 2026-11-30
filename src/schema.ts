import { formatBuild, localeCountForBuild, toBuild, type Build } from './build.js';
import { findDbdVersion, parseDbd, type DbdDefinition, type DbdForeignKey } from './dbd.js';
import { DbcError } from './errors.js';

export type IntType =
  'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'int64' | 'uint64';
export type ValueType = IntType | 'float' | 'string' | 'locstring';

/** One column of a table layout, in file order. */
export interface FieldSchema {
  name: string;
  type: ValueType;
  /** Number of elements when the column is an array. Absent for a single value. */
  arraySize?: number;
  /** Primary key (`$id$` in WoWDBDefs). */
  isId?: boolean;
  isRelation?: boolean;
  /**
   * Stored outside the records (`$noninline$` in WoWDBDefs): the ID list or the relationship map
   * of a WDB3+ file. WDBC and WDB2 files have none, and their tables leave such columns out.
   */
  nonInline?: boolean;
  foreignKey?: DbdForeignKey;
  /** `false` when WoWDBDefs marks the name as a guess. */
  verified?: boolean;
  comment?: string;
}

/** The layout of a table for one client build. Plain data: it can be stored as JSON. */
export interface TableSchema {
  name?: string;
  build?: string;
  /**
   * String offsets per `locstring`. With more than one, a `locstring` is that many offsets plus a
   * flags field (17 fields in 2.x–3.x, 9 in 1.x); with one it is a plain string offset.
   */
  locales: number;
  /** Layout hashes (upper-case hex) of the version block, for WDB5 and later files. */
  layoutHashes?: string[];
  fields: FieldSchema[];
}

export interface SchemaFromDbdOptions {
  /** Table name to store in the schema, e.g. `Spell`. */
  name?: string;
  /** Layout hash, for files that carry one. */
  layoutHash?: string;
}

function intType(size: number, signed: boolean): IntType {
  return `${signed ? '' : 'u'}int${size}` as IntType;
}

/**
 * Resolves the layout of a table for one build from a `.dbd` file (text or parsed). Throws
 * `NO_DEFINITION` when the file has no version block for the build.
 */
export function schemaFromDbd(
  dbd: string | DbdDefinition,
  build: Build | string,
  options: SchemaFromDbdOptions = {},
): TableSchema {
  const definition = typeof dbd === 'string' ? parseDbd(dbd) : dbd;
  const b = toBuild(build);
  const version = findDbdVersion(definition, b, options.layoutHash);
  if (!version) {
    throw new DbcError(
      'NO_DEFINITION',
      `${options.name ?? 'The table'} has no definition for build ${formatBuild(b)}`,
    );
  }
  const fields: FieldSchema[] = [];
  for (const f of version.fields) {
    const column = definition.columns[f.name]!;
    const field: FieldSchema = {
      name: f.name,
      type: column.type === 'int' ? intType(f.size ?? 32, f.signed) : column.type,
    };
    if (f.arrayLength !== undefined) field.arraySize = f.arrayLength;
    if (f.isId) field.isId = true;
    if (f.isRelation) field.isRelation = true;
    if (f.isNonInline) field.nonInline = true;
    if (column.foreignKey) field.foreignKey = column.foreignKey;
    if (!column.verified) field.verified = false;
    const comment = f.comment ?? column.comment;
    if (comment) field.comment = comment;
    fields.push(field);
  }
  const schema: TableSchema = { build: formatBuild(b), locales: localeCountForBuild(b), fields };
  if (options.name) schema.name = options.name;
  if (version.layoutHashes.length > 0) schema.layoutHashes = [...version.layoutHashes];
  return schema;
}

/**
 * Finds a table in a set of schemas (such as a bundled definitions module) by table or file name,
 * ignoring case, folders and the extension: `DBFilesClient\\spell.dbc` finds `Spell`.
 */
export function findSchema(
  schemas: Readonly<Record<string, TableSchema>>,
  fileName: string,
): TableSchema | undefined {
  const base = fileName
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(dbc|db2)$/i, '')
    .toLowerCase();
  const key = Object.keys(schemas).find((k) => k.toLowerCase() === base);
  return key === undefined ? undefined : schemas[key];
}

/**
 * Finds the table whose layout hash matches, in a set of schemas such as a bundled definitions
 * module. WDB5 and later files carry the hash in their header (`table.db2.layoutHash`).
 */
export function findSchemaByLayoutHash(
  schemas: Readonly<Record<string, TableSchema>>,
  layoutHash: string,
): TableSchema | undefined {
  const hash = layoutHash.toUpperCase();
  return Object.values(schemas).find((s) => s.layoutHashes?.includes(hash));
}

const INT_BYTES: Record<IntType, number> = {
  int8: 1,
  uint8: 1,
  int16: 2,
  uint16: 2,
  int32: 4,
  uint32: 4,
  int64: 8,
  uint64: 8,
};

/** Bytes one element of a field takes in a record. */
export function elementBytes(type: ValueType, locales: number): number {
  if (type === 'locstring') return locales > 1 ? (locales + 1) * 4 : 4;
  if (type === 'float' || type === 'string') return 4;
  return INT_BYTES[type];
}

/** Header fields one element of a field counts for. */
export function elementFieldCount(type: ValueType, locales: number): number {
  return type === 'locstring' && locales > 1 ? locales + 1 : 1;
}
