import { describe, expect, it } from 'vitest';
import { findDbdVersion, parseDbd } from '../src/index.js';

const MAP = `COLUMNS
int ID
string Directory // reference to World\\Map\\
int<Map::ID> ParentMapID
locstring MapName_lang
uint LegacyFlags
float Corpse // X, Y
int Unk0?
int ID
int<FileData::ID> WdtFileDataID?

BUILD 0.5.3.3368, 0.5.3.3494
BUILD 0.5.3.3368-0.6.0.3592
$id$ID<32>
Directory
MapName_lang

COMMENT 3.3.5 layout
BUILD 3.0.1.8622-3.3.5.12340, 
$id$ID<32>
Directory
ParentMapID<u16>
MapName_lang
LegacyFlags<32>
Corpse[2] // the corpse
Unk0<8>[3]

LAYOUT 1a2b3c4d, 5E6F7A8B
BUILD 7.3.5.25600
$noninline,id$ID<32>
$relation$ParentMapID<64>
WdtFileDataID<32>
`;

describe('parseDbd', () => {
  const dbd = parseDbd(MAP);

  it('reads the column definitions', () => {
    expect(dbd.columns.ID).toEqual({ type: 'int', verified: true });
    expect(dbd.columns.Directory).toEqual({
      type: 'string',
      verified: true,
      comment: 'reference to World\\Map\\',
    });
    expect(dbd.columns.ParentMapID!.foreignKey).toEqual({ table: 'Map', column: 'ID' });
    expect(dbd.columns.LegacyFlags).toEqual({ type: 'int', verified: true, unsigned: true });
    expect(dbd.columns.Unk0!.verified).toBe(false);
    expect(dbd.columns.WdtFileDataID).toMatchObject({
      verified: false,
      foreignKey: { table: 'FileData' },
    });
  });

  it('reads the version blocks', () => {
    expect(dbd.versions).toHaveLength(3);
    const [alpha, wotlk, legion] = dbd.versions;
    expect(alpha!.builds).toHaveLength(2);
    expect(alpha!.buildRanges).toHaveLength(1);
    expect(wotlk!.comment).toBe('3.3.5 layout');
    expect(wotlk!.fields).toEqual([
      { name: 'ID', size: 32, signed: true, isId: true, isRelation: false, isNonInline: false },
      { name: 'Directory', signed: true, isId: false, isRelation: false, isNonInline: false },
      {
        name: 'ParentMapID',
        size: 16,
        signed: false,
        isId: false,
        isRelation: false,
        isNonInline: false,
      },
      { name: 'MapName_lang', signed: true, isId: false, isRelation: false, isNonInline: false },
      {
        name: 'LegacyFlags',
        size: 32,
        signed: false,
        isId: false,
        isRelation: false,
        isNonInline: false,
      },
      {
        name: 'Corpse',
        signed: true,
        arrayLength: 2,
        comment: 'the corpse',
        isId: false,
        isRelation: false,
        isNonInline: false,
      },
      {
        name: 'Unk0',
        size: 8,
        signed: true,
        arrayLength: 3,
        isId: false,
        isRelation: false,
        isNonInline: false,
      },
    ]);
    expect(legion!.layoutHashes).toEqual(['1A2B3C4D', '5E6F7A8B']);
    expect(legion!.fields[0]).toMatchObject({ isId: true, isNonInline: true });
    expect(legion!.fields[1]).toMatchObject({ isRelation: true, size: 64 });
  });

  it('accepts CRLF line endings, a BOM and no trailing newline', () => {
    const crlf = parseDbd('\uFEFF' + MAP.trimEnd().replace(/\n/g, '\r\n'));
    expect(crlf.versions).toHaveLength(3);
    expect(crlf.versions[2]!.fields).toHaveLength(3);
  });

  it('accepts a file with only columns', () => {
    expect(parseDbd('COLUMNS\nint ID\n').versions).toEqual([]);
  });

  it.each([
    ['int ID\n', 'must start with COLUMNS'],
    ['COLUMNS\nint\n', 'invalid column definition'],
    ['COLUMNS\nbool ID\n', 'invalid type'],
    ['COLUMNS\nint ID\n\nBUILD 3.3.5\nID<32>\n', 'invalid build'],
    ['COLUMNS\nint ID\n\nBUILD 3.3.5.12340\nName\n', '"Name" is not in COLUMNS'],
    ['COLUMNS\nint ID\n\nBUILD 3.3.5.12340\nID<12>\n', 'invalid size 12'],
    ['COLUMNS\nint ID\n\nBUILD 3.3.5.12340\nID<32\n', 'invalid field'],
    ['COLUMNS\nint ID\n\nID<32>\n', 'without BUILD or LAYOUT'],
  ])('rejects %j', (text, message) => {
    expect(() => parseDbd(text)).toThrow(
      expect.objectContaining({ code: 'BAD_DBD', message: expect.stringContaining(message) }),
    );
  });

  it('keeps the first of two columns with the same name', () => {
    expect(dbd.columns.ID!.comment).toBeUndefined();
  });
});

describe('findDbdVersion', () => {
  const dbd = parseDbd(MAP);

  it('finds exact builds, ranges and layout hashes', () => {
    expect(findDbdVersion(dbd, '0.5.3.3494')).toBe(dbd.versions[0]);
    expect(findDbdVersion(dbd, '0.6.0.3592')).toBe(dbd.versions[0]);
    expect(findDbdVersion(dbd, '3.3.5.12340')).toBe(dbd.versions[1]);
    expect(findDbdVersion(dbd, '3.0.1.8622')).toBe(dbd.versions[1]);
    expect(findDbdVersion(dbd, '3.3.5.12340', '5e6f7a8b')).toBe(dbd.versions[2]);
    expect(findDbdVersion(dbd, '3.3.5.12340', 'FFFFFFFF')).toBe(dbd.versions[1]);
    expect(findDbdVersion(dbd, '7.3.5.25600')).toBe(dbd.versions[2]);
  });

  it('returns undefined outside every block', () => {
    expect(findDbdVersion(dbd, '3.3.5.12341')).toBeUndefined();
    expect(findDbdVersion(dbd, '2.4.3.8606')).toBeUndefined();
  });
});
