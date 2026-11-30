import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as wotlk from '../definitions/3.3.5.12340.js';
import { findSchema, localeCountForBuild, type TableSchema } from '../src/index.js';
import { elementBytes, elementFieldCount } from '../src/schema.js';

const size = (s: TableSchema) => ({
  fields: s.fields.reduce(
    (n, f) => n + elementFieldCount(f.type, s.locales) * (f.arraySize ?? 1),
    0,
  ),
  bytes: s.fields.reduce((n, f) => n + elementBytes(f.type, s.locales) * (f.arraySize ?? 1), 0),
});

interface DefinitionsModule {
  build: string;
  source: { commit: string };
  definitions: Record<string, TableSchema>;
}
const modules = await Promise.all(
  readdirSync(new URL('../definitions', import.meta.url))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => import(/* @vite-ignore */ `../definitions/${f}`) as Promise<DefinitionsModule>),
);

// Tables per bundled build, as listed in definitions/README.md.
const COUNTS: Record<string, number> = {
  '1.12.1.5875': 158,
  '2.4.3.8606': 185,
  '3.3.5.12340': 246,
  '4.3.4.15595': 331,
  '5.4.8.18414': 409,
  '6.2.4.21742': 165,
  '7.3.5.26972': 612,
  '8.3.7.35662': 716,
  '9.2.7.45745': 830,
  '10.2.7.55664': 987,
  '11.2.7.65299': 1087,
  '12.1.7.71087': 1167,
  '1.15.8.67156': 848,
  '2.5.5.68575': 944,
  '3.4.5.61934': 839,
  '4.4.2.60895': 815,
  '5.5.4.71089': 944,
};

const OLD_FORMATS = [
  '1.12.1.5875',
  '2.4.3.8606',
  '3.3.5.12340',
  '4.3.4.15595',
  '5.4.8.18414',
  '6.2.4.21742',
];

describe('bundled definitions', () => {
  it('bundles every build listed', () => {
    expect(modules.map((m) => m.build).sort()).toEqual(Object.keys(COUNTS).sort());
  });

  it.each(modules)('$build has its tables, all well formed', (module) => {
    const tables = Object.entries(module.definitions);
    expect(tables).toHaveLength(COUNTS[module.build]!);
    expect(module.source.commit).toMatch(/^[0-9a-f]{40}$/);
    // DB2 files from Legion on (and of modern Classic) carry layout hashes.
    const hashed = !OLD_FORMATS.includes(module.build);
    for (const [name, schema] of tables) {
      expect(schema.name).toBe(name);
      expect(schema.build).toBe(module.build);
      expect(schema.locales).toBe(localeCountForBuild(module.build));
      expect(new Set(schema.fields.map((f) => f.name)).size).toBe(schema.fields.length);
    }
    if (hashed)
      expect(tables.filter(([, s]) => s.layoutHashes).length).toBeGreaterThan(tables.length / 2);
  });

  // Field counts from AzerothCore's src/server/shared/DataStores/DBCfmt.h.
  it.each([
    ['Spell', 234],
    ['Map', 66],
    ['Item', 8],
    ['ChrRaces', 69],
    ['Talent', 23],
    ['AreaTable', 36],
    ['Achievement', 62],
  ])('3.3.5 %s has %i fields like AzerothCore reads', (name, fields) => {
    const schema = findSchema(wotlk.definitions, `${name}.dbc`)!;
    expect(size(schema)).toEqual({ fields, bytes: fields * 4 });
  });

  it('describes 3.3.5 localized strings as one column', () => {
    const spell = wotlk.definitions.Spell!;
    expect(spell.fields.find((f) => f.name === 'Name_lang')).toEqual({
      name: 'Name_lang',
      type: 'locstring',
    });
    expect(spell.fields[0]).toMatchObject({ name: 'ID', isId: true });
  });
});
