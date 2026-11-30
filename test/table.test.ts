import { describe, expect, it } from 'vitest';
import { DbcTable, openDbc, type LocString, type TableSchema } from '../src/index.js';
import { Bytes, equalBytes, stringBlock, wdbc } from './build.js';

const code = (c: string) => expect.objectContaining({ code: c });

const SCHEMA: TableSchema = {
  name: 'Creature',
  locales: 16,
  fields: [
    { name: 'ID', type: 'int32', isId: true },
    { name: 'Model', type: 'string', comment: 'path' },
    { name: 'Name_lang', type: 'locstring' },
    { name: 'Flags', type: 'uint32' },
    { name: 'Scale', type: 'float' },
    { name: 'Pos', type: 'float', arraySize: 2 },
    { name: 'SpellID', type: 'int32', arraySize: 2, foreignKey: { table: 'Spell', column: 'ID' } },
    { name: 'Guess', type: 'int32', verified: false },
  ],
};

// Two records sharing "Alpha", a 3.3.5-style locstring and a negative int.
function sample() {
  const { block, offsets } = stringBlock('Alpha', 'Hello', 'Hallo', 'Gamma');
  const [alpha, hello, hallo, gamma] = offsets as [number, number, number, number];
  const record = (id: number, model: number, en: number, de: number, flags: number) => {
    const b = new Bytes().u32(id, model);
    for (let i = 0; i < 16; i++) b.u32(i === 0 ? en : i === 3 ? de : 0);
    b.u32(flags, flags).f32(1.5).f32(-2).f32(0.25).u32(-7, 133).u32(0);
    return b.done();
  };
  const records = [record(10, alpha, hello, hallo, 0xff01fe), record(3, alpha, gamma, 0, 0)];
  return wdbc(26, 104, records, block);
}

describe('DbcTable on WDBC', () => {
  it('exposes the columns', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    expect(table.format).toBe('WDBC');
    expect(table.rowCount).toBe(2);
    expect(table.fieldCount).toBe(26);
    expect(table.recordSize).toBe(104);
    expect(table.wdb2).toBeUndefined();
    expect(table.idColumn?.name).toBe('ID');
    expect(table.columns.map((c) => [c.name, c.type, c.arraySize, c.localized, c.offset])).toEqual([
      ['ID', 'int32', 1, false, 0],
      ['Model', 'string', 1, false, 4],
      ['Name_lang', 'locstring', 1, true, 8],
      ['Flags', 'uint32', 1, false, 76],
      ['Scale', 'float', 1, false, 80],
      ['Pos', 'float', 2, false, 84],
      ['SpellID', 'int32', 2, false, 92],
      ['Guess', 'int32', 1, false, 100],
    ]);
    expect(table.getColumn('SpellID')).toMatchObject({
      isArray: true,
      foreignKey: { table: 'Spell', column: 'ID' },
      verified: true,
    });
    expect(table.getColumn('Guess').verified).toBe(false);
    expect(table.getColumn('Model').comment).toBe('path');
  });

  it('reads rows and values', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    const name = table.getValue(0, 'Name_lang') as LocString;
    expect(name.values).toHaveLength(16);
    expect(name.values[0]).toBe('Hello');
    expect(name.values[3]).toBe('Hallo');
    expect(name.flags).toBe(0xff01fe);
    expect(table.getRow(0)).toMatchObject({
      ID: 10,
      Model: 'Alpha',
      Flags: 0xff01fe,
      Scale: 1.5,
      Pos: [-2, 0.25],
      SpellID: [-7, 133],
    });
    expect(table.getValue(1, 'SpellID', 1)).toBe(133);
    expect(table.getValue(1, 'Model')).toBe('Alpha');
  });

  it('writes an unchanged file back byte for byte, in both string modes', () => {
    const file = sample();
    const table = openDbc(file, { schema: SCHEMA });
    expect(table.isModified).toBe(false);
    expect(equalBytes(table.toBytes(), file)).toBe(true);
    expect(equalBytes(table.toBytes({ strings: 'compact' }), file)).toBe(true);
  });

  it('keeps the bytes when a value is set to what it already is', () => {
    const file = sample();
    const table = openDbc(file, { schema: SCHEMA });
    table.setRow(0, table.getRow(0));
    table.setRow(1, table.getRow(1));
    expect(table.isModified).toBe(true);
    expect(equalBytes(table.toBytes(), file)).toBe(true);
  });

  it('does not change the input buffer', () => {
    const file = sample();
    const copy = file.slice();
    openDbc(file, { schema: SCHEMA }).setValue(0, 'ID', 99);
    expect(equalBytes(file, copy)).toBe(true);
  });

  it('edits values and reads them back after a save', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    table.setValue(0, 'Model', 'Delta');
    table.setValue(1, 'Model', 'Gamma'); // already in the block
    table.setValue(0, 'Pos', [3, 4]);
    table.setValue(1, 'SpellID', 2_000_000_000, 0);
    table.setValue(0, 'Flags', 0xffffffff);
    table.setValue(0, 'Name_lang', { values: ['Hi', 'Annyeong'], flags: 3 });
    const before = sample().length;
    const saved = table.toBytes();
    expect(saved.length).toBe(before + 'Delta\0Hi\0Annyeong\0'.length);

    const again = DbcTable.open(saved, { schema: SCHEMA });
    expect(again.getRow(0)).toMatchObject({ Model: 'Delta', Pos: [3, 4], Flags: 0xffffffff });
    expect(again.getValue(1, 'Model')).toBe('Gamma');
    expect(again.getValue(1, 'SpellID')).toEqual([2_000_000_000, 133]);
    const name = again.getValue(0, 'Name_lang') as LocString;
    expect(name.values.slice(0, 3)).toEqual(['Hi', 'Annyeong', '']);
    expect(name.flags).toBe(3);
  });

  it('compacts the string block, dropping unused strings', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    table.setValue(0, 'Model', 'Zeta');
    table.setValue(1, 'Model', 'Zeta');
    const compact = table.toBytes({ strings: 'compact' });
    expect(compact.length).toBeLessThan(table.toBytes().length);
    const again = openDbc(compact, { schema: SCHEMA });
    expect(again.getValue(0, 'Model')).toBe('Zeta');
    expect(again.getValue(1, 'Model')).toBe('Zeta');
    expect((again.getValue(0, 'Name_lang') as LocString).values[3]).toBe('Hallo');
  });

  it('adds, inserts and deletes rows, keeping the order', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    expect(table.addRow({ Model: 'New' })).toBe(2);
    expect(table.getRow(2)).toMatchObject({ ID: 11, Model: 'New', Flags: 0, Pos: [0, 0] });
    expect((table.getValue(2, 'Name_lang') as LocString).values.every((v) => v === '')).toBe(true);
    expect(table.insertRow(0, { ID: 1 })).toBe(0);
    expect(table.insertRow(2)).toBe(2);
    expect(table.getValue(2, 'ID')).toBe(12);
    table.deleteRow(1);
    const ids = () => Array.from({ length: table.rowCount }, (_, i) => table.getValue(i, 'ID'));
    expect(ids()).toEqual([1, 12, 3, 11]);
    const again = openDbc(table.toBytes(), { schema: SCHEMA });
    expect(again.rowCount).toBe(4);
    expect(again.getValue(3, 'Model')).toBe('New');
  });

  it('finds rows by ID and keeps the lookup current', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    expect(table.findRowById(3)).toBe(1);
    expect(table.findRowById(3n)).toBe(1);
    expect(table.findRowById(4)).toBe(-1);
    table.setValue(1, 'ID', 4);
    expect(table.findRowById(4)).toBe(1);
    table.setValue(1, 'Flags', 1);
    table.insertRow(0, { ID: 4 });
    expect(table.findRowById(4)).toBe(0);
    table.deleteRow(0);
    expect(table.findRowById(4)).toBe(1);
  });

  it('opens without a schema as raw uint32 fields', () => {
    const file = sample();
    const table = openDbc(file);
    expect(table.columns).toHaveLength(26);
    expect(table.columns[0]!.name).toBe('field_0');
    expect(table.getValue(0, 'field_0')).toBe(10);
    expect(table.getValue(0, 'field_23')).toBe(-7 >>> 0);
    expect(table.idColumn).toBeUndefined();
    expect(() => table.findRowById(1)).toThrow(code('BAD_INPUT'));
    expect(equalBytes(table.toBytes(), file)).toBe(true);
    expect(table.addRow({ field_0: 5 })).toBe(2);
  });

  it('needs a schema when the fields are not all 4 bytes', () => {
    const file = wdbc(2, 6, [new Bytes().u32(1).u16(2).done()], new Uint8Array([0]));
    expect(() => openDbc(file)).toThrow(code('SCHEMA_REQUIRED'));
    const table = openDbc(file, {
      schema: {
        locales: 1,
        fields: [
          { name: 'A', type: 'uint32' },
          { name: 'B', type: 'int16' },
        ],
      },
    });
    expect(table.getRow(0)).toEqual({ A: 1, B: 2 });
  });

  it('rejects schemas that do not match the file', () => {
    const file = sample();
    const fields = SCHEMA.fields;
    const mismatch = (schema: TableSchema) =>
      expect(() => openDbc(file, { schema })).toThrow(code('SCHEMA_MISMATCH'));
    mismatch({ ...SCHEMA, fields: fields.slice(0, -1) });
    mismatch({ ...SCHEMA, fields: [...fields, { name: 'Extra', type: 'int32' }] });
    mismatch({ ...SCHEMA, locales: 8 });
    mismatch({ locales: 16, fields: [{ name: 'Blob', type: 'int64', arraySize: 12 }] });
    expect(() => openDbc(file, { schema: { ...SCHEMA, name: undefined, fields: [] } })).toThrow(
      /The schema describes 0 fields/,
    );
  });

  it('rejects invalid schemas', () => {
    const file = sample();
    const bad = (schema: TableSchema) =>
      expect(() => openDbc(file, { schema })).toThrow(code('BAD_INPUT'));
    bad({ ...SCHEMA, locales: 0 });
    bad({ ...SCHEMA, fields: [...SCHEMA.fields, { name: 'ID', type: 'int32' }] });
    bad({ ...SCHEMA, fields: [{ name: 'X', type: 'int128' as 'int32' }] });
    bad({ ...SCHEMA, fields: [{ name: 'X', type: 'int32', arraySize: 0 }] });
  });

  it('rejects bad rows, columns and indexes', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    expect(() => table.getRow(2)).toThrow(code('BAD_INPUT'));
    expect(() => table.getRow(0.5)).toThrow(code('BAD_INPUT'));
    expect(() => table.getValue(0, 'Nope')).toThrow(code('BAD_INPUT'));
    expect(() => table.getValue(0, 'Pos', 2)).toThrow(code('BAD_INPUT'));
    expect(() => table.setValue(0, 'Pos', 1, -1)).toThrow(code('BAD_INPUT'));
    expect(() => table.insertRow(5)).toThrow(code('BAD_INPUT'));
    expect(() => table.deleteRow(-1)).toThrow(code('BAD_INPUT'));
  });

  it('validates values and leaves the row unchanged on error', () => {
    const file = sample();
    const table = openDbc(file, { schema: SCHEMA });
    const bad = (column: string, value: unknown, index?: number) =>
      expect(() => table.setValue(0, column, value as number, index)).toThrow(code('BAD_VALUE'));
    bad('ID', 2 ** 31);
    bad('ID', 1.5);
    bad('ID', '1');
    bad('Flags', -1);
    bad('Scale', '1');
    bad('Model', 1);
    bad('Pos', [1]);
    bad('Pos', 1);
    bad('Pos', [1, 'x']);
    bad('SpellID', 1n << 40n, 0);
    bad('Name_lang', 'text');
    bad('Name_lang', null);
    bad('Name_lang', { values: 'x', flags: 0 });
    bad('Name_lang', { values: Array(17).fill(''), flags: 0 });
    bad('Name_lang', { values: [1], flags: 0 });
    bad('Name_lang', { values: [], flags: -1 });
    expect(() => table.setValue(0, 'ID', [1n] as unknown as number)).toThrow(/got an array/);
    expect(() => table.setValue(0, 'ID', 5n << 40n)).toThrow(/got 5497558138880n/);
    expect(() => table.setValue(0, 'ID', {} as number)).toThrow(/got object/);
    expect(equalBytes(table.toBytes(), file)).toBe(true);
  });

  it('accepts bigint values for 32-bit columns', () => {
    const table = openDbc(sample(), { schema: SCHEMA });
    table.setValue(0, 'ID', 42n);
    expect(table.getValue(0, 'ID')).toBe(42);
  });

  it('reports string offsets outside the block', () => {
    const file = wdbc(1, 4, [new Bytes().u32(50).done()], new Uint8Array([0]));
    const table = openDbc(file, {
      schema: { locales: 1, fields: [{ name: 'S', type: 'string' }] },
    });
    expect(() => table.getRow(0)).toThrow(code('BAD_STRING'));
    table.setValue(0, 'S', '');
    expect(table.getValue(0, 'S')).toBe('');
  });

  it('reads a string that runs to the end of the block, and does not reuse it', () => {
    const block = new Uint8Array([0, 0x41, 0x42]);
    const file = wdbc(1, 4, [new Bytes().u32(1).done()], block);
    const schema: TableSchema = { locales: 1, fields: [{ name: 'S', type: 'string' }] };
    const table = openDbc(file, { schema });
    expect(table.getValue(0, 'S')).toBe('AB');
    table.addRow({ S: 'AB' });
    const again = openDbc(table.toBytes(), { schema });
    expect(again.getValue(1, 'S')).toBe('AB');
    expect(again.toBytes().length).toBe(20 + 8 + 3 + 3);
  });

  it('reuses the first copy of a string the block holds twice', () => {
    const { block, offsets } = stringBlock('A', 'A');
    const file = wdbc(1, 4, [new Bytes().u32(offsets[1]!).done()], block);
    const schema: TableSchema = { locales: 1, fields: [{ name: 'S', type: 'string' }] };
    const table = openDbc(file, { schema });
    table.addRow({ S: 'A' });
    const saved = table.toBytes();
    expect(saved.length).toBe(file.length + 4);
    expect(new DataView(saved.buffer).getUint32(24, true)).toBe(offsets[0]);
  });

  it('creates the empty string when the block has none', () => {
    const schema: TableSchema = { locales: 1, fields: [{ name: 'S', type: 'string' }] };
    const table = openDbc(wdbc(1, 4, [], new Uint8Array(0)), { schema });
    table.addRow();
    table.addRow({ S: 'x' });
    const again = openDbc(table.toBytes(), { schema });
    expect(again.getRow(0)).toEqual({ S: '' });
    expect(again.getRow(1)).toEqual({ S: 'x' });
  });

  it('handles 8, 16 and 64-bit fields, padding, single-locale strings and locstring arrays', () => {
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'A', type: 'int8' },
        { name: 'B', type: 'uint8' },
        { name: 'C', type: 'int16' },
        { name: 'D', type: 'uint16' },
        { name: 'E', type: 'int64', isId: true },
        { name: 'F', type: 'uint64' },
        { name: 'G', type: 'locstring', arraySize: 2 },
      ],
    };
    const { block, offsets } = stringBlock('one', 'two');
    const record = new Bytes()
      .u8(-1, 200)
      .u16(-300, 60000)
      .u64(-5n & 0xffffffffffffffffn)
      .u64(2n ** 64n - 1n)
      .u32(offsets[0]!, offsets[1]!)
      .u16(0)
      .done();
    const file = wdbc(7, 32, [record], block);
    const table = openDbc(file, { schema });
    expect(table.getRow(0)).toEqual({
      A: -1,
      B: 200,
      C: -300,
      D: 60000,
      E: -5n,
      F: 2n ** 64n - 1n,
      G: ['one', 'two'],
    });
    expect(table.findRowById(-5)).toBe(0);
    expect(table.addRow()).toBe(1);
    expect(table.getValue(1, 'E')).toBe(1n);
    table.setRow(1, { A: 127, B: 0, C: 32767, D: 1, F: 7, G: ['x', 'one'] });
    const again = openDbc(table.toBytes(), { schema });
    expect(again.getRow(1)).toEqual({
      A: 127,
      B: 0,
      C: 32767,
      D: 1,
      E: 1n,
      F: 7n,
      G: ['x', 'one'],
    });
    expect(() => table.setValue(0, 'A', 128)).toThrow(code('BAD_VALUE'));
  });

  it('gives the first new row ID 1 in an empty table', () => {
    const schema: TableSchema = { locales: 1, fields: [{ name: 'ID', type: 'int64', isId: true }] };
    const table = openDbc(wdbc(1, 8, [], new Uint8Array(0)), { schema });
    table.addRow();
    table.addRow();
    expect(table.getValue(0, 'ID')).toBe(1n);
    expect(table.getValue(1, 'ID')).toBe(2n);
  });

  it('keeps bytes after the string block', () => {
    const file = new Bytes().bytes(sample()).u8(1, 2, 3).done();
    const table = openDbc(file, { schema: SCHEMA });
    expect(equalBytes(table.toBytes(), file)).toBe(true);
  });
});
