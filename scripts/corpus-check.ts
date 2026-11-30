// Round-trips every DBC/DB2 file of a client folder: open with the bundled definitions, decode
// every row, write back and compare bytes.
//
//   npm run corpus -- --root <folder with .dbc files> [--build 3.3.5.12340]
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DbcError, findSchema, openDbc, type TableSchema } from '../src/index.js';

const { values } = parseArgs({
  options: { root: { type: 'string' }, build: { type: 'string', default: '3.3.5.12340' } },
});
if (!values.root) {
  console.error('Usage: npm run corpus -- --root <folder> [--build 3.3.5.12340]');
  process.exit(2);
}
const root = resolve(values.root);
const { definitions } = (await import(`../definitions/${values.build}.ts`)) as {
  definitions: Record<string, TableSchema>;
};

const equal = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const files = readdirSync(root)
  .filter((f) => /\.(dbc|db2)$/i.test(f))
  .sort();
const counts = { files: files.length, noSchema: 0, parsed: 0, identical: 0, compactIdentical: 0 };
const problems: string[] = [];
for (const file of files) {
  const bytes = new Uint8Array(readFileSync(join(root, file)));
  const schema = findSchema(definitions, file);
  if (!schema) counts.noSchema++;
  try {
    const table = openDbc(bytes, schema ? { schema } : {});
    for (let i = 0; i < table.rowCount; i++) table.getRow(i);
    counts.parsed++;
    if (equal(table.toBytes(), bytes)) counts.identical++;
    else problems.push(`${file}: not byte-identical`);
    if (equal(table.toBytes({ strings: 'compact' }), bytes)) counts.compactIdentical++;
  } catch (error) {
    const code = error instanceof DbcError ? error.code : 'ERROR';
    problems.push(`${file}${schema ? '' : ' (no schema)'}: ${code} ${(error as Error).message}`);
  }
}
console.log(JSON.stringify(counts));
for (const problem of problems) console.log(`  ${problem}`);
