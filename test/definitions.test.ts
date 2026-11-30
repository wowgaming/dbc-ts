import { describe, expect, it } from 'vitest';
import * as classic from '../definitions/1.12.1.5875.js';
import * as tbc from '../definitions/2.4.3.8606.js';
import * as wotlk from '../definitions/3.3.5.12340.js';
import * as cata from '../definitions/4.3.4.15595.js';
import { findSchema, localeCountForBuild, type TableSchema } from '../src/index.js';
import { elementBytes, elementFieldCount } from '../src/schema.js';

const size = (s: TableSchema) => ({
  fields: s.fields.reduce(
    (n, f) => n + elementFieldCount(f.type, s.locales) * (f.arraySize ?? 1),
    0,
  ),
  bytes: s.fields.reduce((n, f) => n + elementBytes(f.type, s.locales) * (f.arraySize ?? 1), 0),
});

describe('bundled definitions', () => {
  it.each([
    [classic, 158],
    [tbc, 185],
    [wotlk, 246],
    [cata, 331],
  ])('$build has its tables, all well formed', (module, count) => {
    const tables = Object.entries(module.definitions);
    expect(tables).toHaveLength(count);
    expect(module.source.commit).toMatch(/^[0-9a-f]{40}$/);
    for (const [name, schema] of tables) {
      expect(schema.name).toBe(name);
      expect(schema.build).toBe(module.build);
      expect(schema.locales).toBe(localeCountForBuild(module.build));
      expect(new Set(schema.fields.map((f) => f.name)).size).toBe(schema.fields.length);
    }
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
