import { describe, expect, it } from 'vitest';
import { findSchema, parseDbd, schemaFromDbd } from '../src/index.js';
import { elementBytes, elementFieldCount } from '../src/schema.js';

const DBD = `COLUMNS
int ID
locstring Name_lang // shown in game
int<Map::ID> MapID?
float Pos
int Big
int Plain

BUILD 3.3.5.12340
$id$ID<32>
Name_lang
MapID<u16>
Pos[3]
Big<u64>
Plain

BUILD 1.12.1.5875
$id$ID<32>
Name_lang // English only here

LAYOUT 0BADF00D
BUILD 7.3.5.25600
$noninline,id$ID<32>
$relation$MapID<16>
`;

describe('schemaFromDbd', () => {
  it('resolves the layout of a build', () => {
    expect(schemaFromDbd(DBD, '3.3.5.12340', { name: 'Test' })).toEqual({
      name: 'Test',
      build: '3.3.5.12340',
      locales: 16,
      fields: [
        { name: 'ID', type: 'int32', isId: true },
        { name: 'Name_lang', type: 'locstring', comment: 'shown in game' },
        {
          name: 'MapID',
          type: 'uint16',
          foreignKey: { table: 'Map', column: 'ID' },
          verified: false,
        },
        { name: 'Pos', type: 'float', arraySize: 3 },
        { name: 'Big', type: 'uint64' },
        { name: 'Plain', type: 'int32' },
      ],
    });
  });

  it('prefers the version comment and uses 8 locales for 1.x', () => {
    const schema = schemaFromDbd(parseDbd(DBD), '1.12.1.5875');
    expect(schema.locales).toBe(8);
    expect(schema.name).toBeUndefined();
    expect(schema.fields[1]!.comment).toBe('English only here');
  });

  it('keeps non-inline columns and finds layouts by hash', () => {
    const schema = schemaFromDbd(DBD, '7.3.5.25600', { layoutHash: '0badf00d' });
    expect(schema.locales).toBe(1);
    expect(schema.layoutHashes).toEqual(['0BADF00D']);
    expect(schema.fields).toEqual([
      { name: 'ID', type: 'int32', isId: true, nonInline: true },
      {
        name: 'MapID',
        type: 'int16',
        isRelation: true,
        foreignKey: { table: 'Map', column: 'ID' },
        verified: false,
      },
    ]);
  });

  it('throws NO_DEFINITION for an unknown build', () => {
    expect(() => schemaFromDbd(DBD, '2.4.3.8606', { name: 'Test' })).toThrow(
      expect.objectContaining({ code: 'NO_DEFINITION', message: expect.stringContaining('Test') }),
    );
    expect(() => schemaFromDbd(DBD, '2.4.3.8606')).toThrow(/The table/);
  });
});

describe('findSchema', () => {
  const schemas = { Spell: { locales: 16, fields: [] }, SpellIcon: { locales: 16, fields: [] } };

  it('matches file names ignoring case, folders and extension', () => {
    expect(findSchema(schemas, 'DBFilesClient\\spell.dbc')).toBe(schemas.Spell);
    expect(findSchema(schemas, 'a/b/SPELLICON.DB2')).toBe(schemas.SpellIcon);
    expect(findSchema(schemas, 'SpellIcon')).toBe(schemas.SpellIcon);
    expect(findSchema(schemas, 'Item.dbc')).toBeUndefined();
  });
});

describe('element sizes', () => {
  it('counts bytes and header fields', () => {
    expect(elementBytes('locstring', 16)).toBe(68);
    expect(elementBytes('locstring', 1)).toBe(4);
    expect(elementBytes('uint8', 16)).toBe(1);
    expect(elementBytes('int64', 16)).toBe(8);
    expect(elementFieldCount('locstring', 16)).toBe(17);
    expect(elementFieldCount('locstring', 1)).toBe(1);
    expect(elementFieldCount('float', 16)).toBe(1);
  });
});
