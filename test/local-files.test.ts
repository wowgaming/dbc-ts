// Round-trips real client files of any format. They are copyrighted, so they are never
// committed: point DBC_TS_CLIENT_DB2 at a folder of .db2 and .dbc files to run this suite, and
// DBC_TS_CLIENT_BUILD at their build (e.g. 4.3.4.15595) to pick the bundled layouts by file
// name. WDB5 and later files find their layout by layout hash in every bundled build, so the
// build is optional for them. Without DBC_TS_CLIENT_DB2 the suite is skipped, as in CI.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findSchema,
  findSchemaByLayoutHash,
  openDbc,
  readDbcHeader,
  type DbcTable,
  type TableSchema,
} from '../src/index.js';
import { equalBytes } from './build.js';

interface DefinitionsModule {
  build: string;
  definitions: Record<string, TableSchema>;
}

const dir = process.env.DBC_TS_CLIENT_DB2 ?? '';
const build = process.env.DBC_TS_CLIENT_BUILD;
const files =
  dir && existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /\.(db2|dbc)$/i.test(f))
        .sort()
    : [];
const modules = files.length
  ? await Promise.all(
      readdirSync(new URL('../definitions', import.meta.url))
        .filter((f) => f.endsWith('.ts'))
        .map((f) => import(/* @vite-ignore */ `../definitions/${f}`) as Promise<DefinitionsModule>),
    )
  : [];
const forBuild = modules.find((m) => m.build === build)?.definitions ?? {};

function schemaFor(file: string, bytes: Uint8Array): TableSchema | undefined {
  const hash = readDbcHeader(bytes).db2?.layoutHash;
  if (hash) {
    const own = findSchemaByLayoutHash(forBuild, hash);
    if (own) return own;
    for (const m of modules) {
      const found = findSchemaByLayoutHash(m.definitions, hash);
      if (found) return found;
    }
  }
  return findSchema(forBuild, file);
}

const json = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? `${v}n` : v));
const rows = (t: DbcTable) => Array.from({ length: t.rowCount }, (_, i) => json(t.getRow(i)));

describe.skipIf(files.length === 0)('client files', () => {
  it.each(files)('%s reads, writes back and survives edits', (file) => {
    const bytes = new Uint8Array(readFileSync(join(dir, file)));
    if (bytes.length === 0) return; // some clients ship empty files
    const schema = schemaFor(file, bytes);
    let table: DbcTable;
    try {
      table = openDbc(bytes, schema ? { schema } : {});
    } catch (error) {
      // Tables without a layout open only when the file describes its fields.
      if (!schema && (error as { code?: string }).code === 'SCHEMA_REQUIRED') return;
      throw error;
    }
    const before = rows(table);
    expect(equalBytes(table.toBytes(), bytes)).toBe(true);
    const open = (data: Uint8Array) => openDbc(data, { schema: table.schema });
    if (table.db2) {
      // Re-encoding keeps every value.
      expect(rows(open(table.toBytes({ rebuild: true })))).toEqual(before);
    }
    if (table.rowCount === 0) return;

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
    const again = open(table.toBytes());
    // New rows of WDB3+ files join the first section and come before copied rows.
    expect(table.db2 ? rows(again).sort() : rows(again)).toEqual(
      table.db2 ? [...expected].sort() : expected,
    );
  });
});
