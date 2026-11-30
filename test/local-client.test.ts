// Round-trips the DBC files of a real 3.3.5 client. They are copyrighted, so they are never
// committed: point DBC_TS_CLIENT_DBC at a folder of .dbc files (such as a server's dbc folder)
// to run this suite. Without it the suite is skipped, as in CI.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { definitions } from '../definitions/3.3.5.12340.js';
import { findSchema, openDbc, type LocString } from '../src/index.js';
import { equalBytes } from './build.js';

const dir = process.env.DBC_TS_CLIENT_DBC ?? '';
const files =
  dir && existsSync(dir)
    ? readdirSync(dir).filter(
        (f) => f.toLowerCase().endsWith('.dbc') && findSchema(definitions, f) !== undefined,
      )
    : [];
const read = (file: string) => new Uint8Array(readFileSync(join(dir, file)));

describe.skipIf(files.length === 0)('3.3.5 client DBC files', () => {
  it.each(files)('%s reads every row and writes back byte for byte', (file) => {
    const bytes = read(file);
    if (bytes.length === 0) return; // some clients ship empty files, e.g. CharVariations.dbc
    const table = openDbc(bytes, { schema: findSchema(definitions, file)! });
    for (let i = 0; i < table.rowCount; i++) table.getRow(i);
    expect(equalBytes(table.toBytes(), bytes)).toBe(true);
    expect(equalBytes(table.toBytes({ strings: 'compact' }), bytes)).toBe(true);
  });

  it.runIf(files.includes('Spell.dbc'))('edits Spell.dbc and reads the edit back', () => {
    const table = openDbc(read('Spell.dbc'), { schema: definitions.Spell! });
    const row = table.findRowById(133); // Fireball, rank 1
    const name = table.getValue(row, 'Name_lang') as LocString;
    table.setValue(row, 'Name_lang', {
      ...name,
      values: ['Fireball (edited)', ...name.values.slice(1)],
    });
    const id = table.addRow({ Name_lang: { values: ['New spell'], flags: 0 } });
    table.deleteRow(0);
    const again = openDbc(table.toBytes(), { schema: definitions.Spell! });
    expect(again.rowCount).toBe(table.rowCount);
    expect((again.getValue(row - 1, 'Name_lang') as LocString).values[0]).toBe('Fireball (edited)');
    expect((again.getValue(id - 1, 'Name_lang') as LocString).values[0]).toBe('New spell');
  });
});
