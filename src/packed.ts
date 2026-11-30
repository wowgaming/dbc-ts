// A compact text form of table layouts, used by the bundled definitions to keep the package
// small. Each table is `[name, layout hashes joined by commas, ...fields]`, and each field
// `<flags><name>:<type>[<array size>]>Table.Column#comment`, every part after the type optional.
// Flags: `!` ID, `^` relation, `~` non-inline, `?` unverified name.
import { DbcError } from './errors.js';
import type { FieldSchema, TableSchema, ValueType } from './schema.js';

export type PackedSchemas = readonly (readonly string[])[];

const CODES: Record<ValueType, string> = {
  int8: 'i8',
  uint8: 'u8',
  int16: 'i16',
  uint16: 'u16',
  int32: 'i32',
  uint32: 'u32',
  int64: 'i64',
  uint64: 'u64',
  float: 'f',
  string: 's',
  locstring: 'l',
};
const TYPES = Object.fromEntries(Object.entries(CODES).map(([t, c]) => [c, t])) as Record<
  string,
  ValueType
>;
const FIELD_RE = /^([!^~?]*)([^:]+):([a-z0-9]+)(?:\[(\d+)\])?(?:>([^.#]+)\.([^#]+))?(?:#(.*))?$/s;

/** Packs schemas (all of one build) into the compact form. */
export function packSchemas(schemas: Readonly<Record<string, TableSchema>>): string[][] {
  return Object.entries(schemas).map(([name, schema]) => [
    name,
    (schema.layoutHashes ?? []).join(','),
    ...schema.fields.map((f) => {
      const flags =
        (f.isId ? '!' : '') +
        (f.isRelation ? '^' : '') +
        (f.nonInline ? '~' : '') +
        (f.verified === false ? '?' : '');
      const array = f.arraySize === undefined ? '' : `[${f.arraySize}]`;
      const fk = f.foreignKey ? `>${f.foreignKey.table}.${f.foreignKey.column}` : '';
      const comment = f.comment === undefined ? '' : `#${f.comment}`;
      return `${flags}${f.name}:${CODES[f.type]}${array}${fk}${comment}`;
    }),
  ]);
}

/** Expands the compact form back into schemas, as `schemaFromDbd` would build them. */
export function unpackSchemas(
  build: string,
  locales: number,
  packed: PackedSchemas,
): Record<string, TableSchema> {
  const out: Record<string, TableSchema> = {};
  for (const [name, hashes, ...fields] of packed) {
    const schema: TableSchema = {
      name: name!,
      build,
      locales,
      fields: fields.map((text) => {
        const m = FIELD_RE.exec(text);
        const type = m && TYPES[m[3]!];
        if (!m || !type) throw new DbcError('BAD_INPUT', `Invalid packed field "${text}"`);
        const [, flags, fieldName, , array, fkTable, fkColumn, comment] = m;
        const field: FieldSchema = { name: fieldName!, type };
        if (array) field.arraySize = Number(array);
        if (flags!.includes('!')) field.isId = true;
        if (flags!.includes('^')) field.isRelation = true;
        if (flags!.includes('~')) field.nonInline = true;
        if (fkTable) field.foreignKey = { table: fkTable, column: fkColumn! };
        if (flags!.includes('?')) field.verified = false;
        if (comment !== undefined) field.comment = comment;
        return field;
      }),
    };
    if (hashes) schema.layoutHashes = hashes.split(',');
    out[name!] = schema;
  }
  return out;
}
