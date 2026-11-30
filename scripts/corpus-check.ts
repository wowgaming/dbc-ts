// Round-trips every DBC/DB2 file of a client folder: open with the bundled definitions (by
// layout hash for WDB5+ files, else by file name for --build), decode every row, write back
// unchanged and compare bytes, then edit, add and delete a row and read the result back.
//
//   npm run corpus -- --root <folder with .dbc/.db2 files> [--build 3.3.5.12340]
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  DbcError,
  findSchema,
  findSchemaByLayoutHash,
  openDbc,
  readDbcHeader,
  type DbcTable,
  type TableSchema,
} from '../src/index.js';

const { values } = parseArgs({
  options: { root: { type: 'string' }, build: { type: 'string', default: '3.3.5.12340' } },
});
if (!values.root) {
  console.error('Usage: npm run corpus -- --root <folder> [--build 3.3.5.12340]');
  process.exit(2);
}
const root = resolve(values.root);
const definitionsDir = resolve(import.meta.dirname, '..', 'definitions');
const modules = (await Promise.all(
  readdirSync(definitionsDir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => import(join(definitionsDir, f))),
)) as { build: string; definitions: Record<string, TableSchema> }[];
const own = modules.find((m) => m.build === values.build)?.definitions ?? {};

function schemaFor(file: string, bytes: Uint8Array): TableSchema | undefined {
  const hash = readDbcHeader(bytes).db2?.layoutHash;
  if (hash) {
    for (const defs of [own, ...modules.map((m) => m.definitions)]) {
      const found = findSchemaByLayoutHash(defs, hash);
      if (found) return found;
    }
  }
  return findSchema(own, file);
}

const equal = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const json = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? `${v}n` : v));
const rows = (t: DbcTable) => Array.from({ length: t.rowCount }, (_, i) => json(t.getRow(i)));

// Changes a number and a string of the first row, adds a copy of it with a new ID and deletes
// the last original row. True when the written file reads back with exactly those rows.
function editRoundTrip(table: DbcTable): boolean {
  if (table.rowCount === 0) return true;
  const id = table.idColumn;
  const number = table.columns.find(
    (c) => c !== id && !c.isArray && !c.nonInline && /int/.test(c.type),
  );
  if (number) table.setValue(0, number.name, table.getValue(0, number.name) === 0 ? 1 : 0);
  const text = table.columns.find((c) => c.type === 'string' && !c.isArray);
  if (text) table.setValue(0, text.name, 'dbc-ts edit');
  const copy = table.getRow(0);
  if (id) {
    let max = 0;
    for (let i = 0; i < table.rowCount; i++)
      max = Math.max(max, Number(table.getValue(i, id.name)));
    copy[id.name] = id.elementSize === 8 ? BigInt(max + 1) : max + 1;
  }
  table.addRow(copy);
  table.deleteRow(table.rowCount - 2);
  const expected = rows(table);
  const actual = rows(openDbc(table.toBytes(), { schema: table.schema }));
  // New rows of WDB3+ files join the first section, before its copied rows.
  if (table.db2) return json(actual.sort()) === json([...expected].sort());
  return json(actual) === json(expected);
}

const files = readdirSync(root)
  .filter((f) => /\.(dbc|db2)$/i.test(f))
  .sort();
const counts = {
  files: files.length,
  noSchema: 0,
  parsed: 0,
  identical: 0,
  compactIdentical: 0,
  rebuildSameRows: 0,
  rebuildIdentical: 0,
  editRoundTrip: 0,
  skippedEncryptedRecords: 0,
};
const formats: Record<string, number> = {};
const problems: string[] = [];
for (const file of files) {
  const bytes = new Uint8Array(readFileSync(join(root, file)));
  if (bytes.length === 0) {
    problems.push(`${file}: empty file`);
    continue;
  }
  let schema: TableSchema | undefined;
  try {
    schema = schemaFor(file, bytes);
    if (!schema) counts.noSchema++;
    const table = openDbc(bytes, schema ? { schema } : {});
    formats[table.format] = (formats[table.format] ?? 0) + 1;
    const before = rows(table);
    counts.parsed++;
    counts.skippedEncryptedRecords += table.db2?.skippedRecords ?? 0;
    if (equal(table.toBytes(), bytes)) counts.identical++;
    else problems.push(`${file}: not byte-identical`);
    if (table.db2) {
      const rebuilt = table.toBytes({ rebuild: true });
      if (equal(rebuilt, bytes)) counts.rebuildIdentical++;
      if (json(rows(openDbc(rebuilt, { schema: table.schema }))) === json(before)) {
        counts.rebuildSameRows++;
      } else {
        problems.push(`${file}: re-encoding changed values`);
      }
    } else if (equal(table.toBytes({ strings: 'compact' }), bytes)) {
      counts.compactIdentical++;
    }
    if (editRoundTrip(table)) counts.editRoundTrip++;
    else problems.push(`${file}: edits did not read back`);
  } catch (error) {
    const code = error instanceof DbcError ? error.code : 'ERROR';
    problems.push(`${file}${schema ? '' : ' (no schema)'}: ${code} ${(error as Error).message}`);
  }
}
console.log(JSON.stringify({ ...counts, formats }));
for (const problem of problems) console.log(`  ${problem}`);
