import { describe, expect, it } from 'vitest';
import { openDbc, readDbcHeader, type TableSchema } from '../src/index.js';
import { Bytes, equalBytes, stringBlock } from './build.js';

const code = (c: string) => expect.objectContaining({ code: c });

// int32 + string + uint8, padded to 12 bytes like Cataclysm DB2s.
const SCHEMA: TableSchema = {
  name: 'Item',
  locales: 1,
  fields: [
    { name: 'ID', type: 'int32', isId: true },
    { name: 'Name', type: 'locstring' },
    { name: 'Quality', type: 'uint8' },
  ],
};

interface Options {
  build?: number;
  rows?: [number, string, number][];
  index?: { min: number; max: number; rows: number[]; lengths: number[] };
  extended?: boolean;
}

function wdb2({ build = 15595, rows = [], index, extended = true }: Options): Uint8Array {
  const { block, offsets } = stringBlock(...rows.map((r) => r[1]));
  const b = new Bytes()
    .ascii('WDB2')
    .u32(rows.length, 3, 12, block.length, 0x1234abcd, build, 1_300_000_000);
  if (extended) b.u32(index?.min ?? 0, index?.max ?? 0, 2, 0);
  if (index) b.u32(...index.rows).u16(...index.lengths);
  rows.forEach(([id, , q], i) => b.u32(id, offsets[i]!).u8(q, 0, 0, 0));
  return b.bytes(block).done();
}

const SAMPLE: Options = {
  rows: [
    [5, 'Sword', 2],
    [7, 'Shield', 3],
  ],
  index: { min: 5, max: 7, rows: [1, 0, 2], lengths: [6, 0, 7] },
};

describe('DbcTable on WDB2', () => {
  it('reads the header and the rows', () => {
    const table = openDbc(wdb2(SAMPLE), { schema: SCHEMA });
    expect(table.format).toBe('WDB2');
    expect(table.wdb2).toEqual({
      tableHash: 0x1234abcd,
      build: 15595,
      timestamp: 1_300_000_000,
      extended: true,
      minId: 5,
      maxId: 7,
      locale: 2,
      copyTableSize: 0,
    });
    expect(table.getRow(1)).toEqual({ ID: 7, Name: 'Shield', Quality: 3 });
    expect(table.columns.map((c) => c.localized)).toEqual([false, false, false]);
  });

  it('writes an unchanged file back byte for byte', () => {
    for (const options of [
      SAMPLE,
      { ...SAMPLE, index: undefined },
      { ...SAMPLE, index: undefined, extended: false, build: 12000 },
    ]) {
      const file = wdb2(options);
      expect(equalBytes(openDbc(file, { schema: SCHEMA }).toBytes(), file)).toBe(true);
    }
  });

  it('rebuilds the ID index and string lengths after an edit', () => {
    const table = openDbc(wdb2(SAMPLE), { schema: SCHEMA });
    table.addRow({ ID: 9, Name: 'Bow' });
    table.addRow({ ID: 9, Name: 'Duplicate' });
    table.addRow({ ID: 8 });
    table.setValue(0, 'Name', 'Épée');
    const saved = table.toBytes();
    expect(readDbcHeader(saved).wdb2).toMatchObject({ minId: 5, maxId: 9, locale: 2 });
    const dv = new DataView(saved.buffer);
    const slots = Array.from({ length: 5 }, (_, i) => dv.getUint32(48 + i * 4, true));
    const lengths = Array.from({ length: 5 }, (_, i) => dv.getUint16(68 + i * 2, true));
    expect(slots).toEqual([1, 0, 2, 5, 3]);
    expect(lengths).toEqual([7, 0, 7, 0, 4]); // UTF-8 bytes plus the NUL
    const again = openDbc(saved, { schema: SCHEMA });
    expect(again.getRow(0)).toEqual({ ID: 5, Name: 'Épée', Quality: 2 });
    expect(again.getRow(3)).toEqual({ ID: 9, Name: 'Duplicate', Quality: 0 });
  });

  it('keeps row numbers from 0 when the original index does', () => {
    const file = wdb2({
      ...SAMPLE,
      index: { min: 5, max: 7, rows: [0, 0, 1], lengths: [6, 0, 7] },
    });
    const table = openDbc(file, { schema: SCHEMA });
    table.setValue(0, 'Quality', 4);
    const dv = new DataView(table.toBytes().buffer);
    expect([dv.getUint32(48, true), dv.getUint32(56, true)]).toEqual([0, 1]);
  });

  it('numbers rows from 1 when the original index gives no hint', () => {
    const file = wdb2({
      rows: [
        [5, 'A', 0],
        [1, 'C', 0],
        [99, 'B', 0],
      ],
      index: { min: 5, max: 6, rows: [7, 7], lengths: [0, 0] },
    });
    const table = openDbc(file, { schema: SCHEMA });
    table.setValue(2, 'ID', 6);
    const dv = new DataView(table.toBytes().buffer);
    // IDs 1 to 6: ID 1 is row 1, ID 5 row 0, ID 6 row 2.
    const slots = Array.from({ length: 6 }, (_, i) => dv.getUint32(48 + i * 4, true));
    expect(slots).toEqual([2, 0, 0, 0, 1, 3]);
  });

  it('writes no index for an emptied table or a file that had none', () => {
    const emptied = openDbc(wdb2(SAMPLE), { schema: SCHEMA });
    emptied.deleteRow(0);
    emptied.deleteRow(0);
    const saved = emptied.toBytes();
    expect(readDbcHeader(saved)).toMatchObject({ dataOffset: 48, wdb2: { minId: 0, maxId: 0 } });

    const noIndex = openDbc(wdb2({ ...SAMPLE, index: undefined }), { schema: SCHEMA });
    noIndex.addRow({ ID: 100 });
    expect(readDbcHeader(noIndex.toBytes())).toMatchObject({ dataOffset: 48, wdb2: { maxId: 0 } });

    const short = openDbc(wdb2({ ...SAMPLE, index: undefined, extended: false, build: 12000 }), {
      schema: SCHEMA,
    });
    short.addRow();
    expect(readDbcHeader(short.toBytes())).toMatchObject({ dataOffset: 32, recordCount: 3 });
  });

  it('uses the first column as the ID when the schema marks none', () => {
    const schema = { ...SCHEMA, fields: SCHEMA.fields.map((f) => ({ ...f, isId: false })) };
    const table = openDbc(wdb2(SAMPLE), { schema });
    table.setValue(1, 'ID', 6);
    expect(readDbcHeader(table.toBytes()).wdb2).toMatchObject({ minId: 5, maxId: 6 });
  });

  it('cannot index negative IDs or non-integer first columns', () => {
    const table = openDbc(wdb2(SAMPLE), { schema: SCHEMA });
    table.setValue(0, 'ID', -1);
    expect(() => table.toBytes()).toThrow(code('BAD_VALUE'));

    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'Name', type: 'string' },
        { name: 'ID', type: 'int32' },
        { name: 'Quality', type: 'uint8' },
      ],
    };
    const noId = openDbc(wdb2(SAMPLE), { schema });
    noId.setValue(0, 'Quality', 1);
    expect(() => noId.toBytes()).toThrow(code('UNSUPPORTED'));

    const wide: TableSchema = {
      locales: 1,
      fields: [
        { name: 'Big', type: 'int64' },
        { name: 'Q', type: 'uint8' },
      ],
    };
    const big = openDbc(wdb2(SAMPLE), { schema: wide });
    big.setValue(0, 'Q', 1);
    expect(() => big.toBytes()).toThrow(code('UNSUPPORTED'));
  });
});
