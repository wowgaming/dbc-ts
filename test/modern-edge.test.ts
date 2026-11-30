import { describe, expect, it } from 'vitest';
import { readBits, signedBits, signExtend, unsignedBits, writeBits } from '../src/bits.js';
import { openDbc, type TableSchema } from '../src/index.js';
import { equalBytes, wdbc } from './build.js';
import {
  cat,
  COMMON,
  cstr,
  IMMEDIATE,
  NONE,
  oldFile,
  packBits,
  PALLET,
  rowsOf,
  wdb6Common,
  wdcFile,
  type WdcSpec,
} from './db2.js';
import {
  modernSchema,
  sampleSparse,
  sampleWdb,
  sampleWdb34,
  sampleWdc,
  sampleWide,
  sparseSchema,
  wdbIdListSchema,
  WIDE_ROWS,
  wideSchema,
} from './samples.js';

const code = (c: string) => expect.objectContaining({ code: c });

describe('bit helpers', () => {
  it('reads, writes and sizes values', () => {
    const bytes = new Uint8Array(9);
    writeBits(bytes, 3, 64, -2n);
    expect(readBits(bytes, 3, 64)).toBe(2n ** 64n - 2n);
    expect(signExtend(readBits(bytes, 3, 64), 64)).toBe(-2n);
    expect(readBits(bytes, 64, 16)).toBe(7); // bits past the end read as 0
    expect(signExtend(0, 0)).toBe(0);
    expect(signExtend(5, 3)).toBe(-3);
    expect(signExtend(3, 3)).toBe(3);
    expect(unsignedBits(0)).toBe(0);
    expect(unsignedBits(255)).toBe(8);
    expect(unsignedBits(2n ** 40n)).toBe(41);
    expect(signedBits(-1)).toBe(1);
    expect(signedBits(-129)).toBe(9);
    expect(signedBits(127)).toBe(8);
  });
});

const one: TableSchema = { locales: 1, fields: [{ name: 'A', type: 'int32', isId: true }] };

function wdc3(patch: Partial<WdcSpec>): Uint8Array {
  return wdcFile({
    format: 'WDC3',
    fieldCount: 1,
    recordSize: 4,
    minId: 1,
    maxId: 1,
    meta: [[0, 0]],
    columns: [{ recordOffset: 0, size: 32, compression: NONE }],
    sections: [{ recordCount: 1, records: packBits([[1, 32]]) }],
    ...patch,
  });
}

describe('edge cases', () => {
  it('writes 64-bit and signed values, growing a signed immediate', () => {
    const table = openDbc(sampleWide(), { schema: wideSchema });
    expect(equalBytes(table.toBytes({ rebuild: true }), sampleWide())).toBe(true);
    table.setValue(1, 'Wide', -(2n ** 50n));
    table.setValue(1, 'Big', 2n ** 63n);
    table.setValue(1, 'Ids', [-32768, 32767, 7]);
    table.setValue(1, 'Names', ['new', '']);
    const again = openDbc(table.toBytes(), { schema: wideSchema });
    expect(rowsOf(again)).toEqual([
      WIDE_ROWS[0],
      {
        ...WIDE_ROWS[1],
        Wide: -(2n ** 50n),
        Big: 2n ** 63n,
        Ids: [-32768, 32767, 7],
        Names: ['new', ''],
      },
    ]);
    expect(again.recordSize).toBe(34); // 40 + 11 more bits for Wide
  });

  it('opens 64-bit and array fields without a schema', () => {
    const raw = openDbc(sampleWide());
    expect(raw.columns.map((c) => [c.type, c.arraySize])).toEqual([
      ['uint32', 1],
      ['uint64', 1],
      ['int64', 1],
      ['uint32', 1],
      ['int8', 1],
      ['uint16', 3],
      ['uint32', 2],
    ]);
  });

  it('reads immediate values wider than the column type', () => {
    const bytes = wdc3({
      columns: [{ recordOffset: 0, size: 40, compression: IMMEDIATE, b: 40 }],
      recordSize: 5,
      sections: [{ recordCount: 1, records: packBits([[2n ** 33n + 5n, 40]]) }],
    });
    expect(openDbc(bytes, { schema: one }).getValue(0, 'A')).toBe(5);
  });

  it('reads and writes sparse records with compressed fields', () => {
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true },
        { name: 'Name', type: 'string' },
        { name: 'Kind', type: 'int32' },
        { name: 'Bonus', type: 'int32' },
      ],
    };
    // ID (32 bits), Name (inline), Kind (pallet index, 8 bits), Bonus (common).
    const a = cat(packBits([[1, 32]]), cstr('a'), packBits([[1, 8]]));
    const b = cat(packBits([[2, 32]]), cstr('b'), packBits([[0, 8]]));
    const short = packBits([[3, 32]]); // ends before its name: reads as zeros
    const bytes = wdc3({
      fieldCount: 4,
      recordSize: 0,
      minId: 1,
      maxId: 3,
      flags: 1,
      meta: [
        [0, 0],
        [0, 4],
        [0, 8],
        [0, 9],
      ],
      columns: [
        { recordOffset: 0, size: 32, compression: NONE },
        { recordOffset: 32, size: 32, compression: NONE },
        { recordOffset: 64, size: 8, compression: PALLET, b: 8, additionalDataSize: 8 },
        { recordOffset: 72, size: 0, compression: COMMON, a: 4, additionalDataSize: 8 },
      ],
      pallets: [10, 20],
      commons: [[2, 6]],
      sections: [
        {
          recordCount: 3,
          records: cat(a, b, short),
          offsetMap: [
            [0, a.length],
            [a.length, b.length],
            [a.length + b.length, short.length],
          ],
          sparseIds: [1, 2, 3],
        },
      ],
    });
    const table = openDbc(bytes, { schema });
    expect(rowsOf(table)).toEqual([
      { ID: 1, Name: 'a', Kind: 20, Bonus: 4 },
      { ID: 2, Name: 'b', Kind: 10, Bonus: 6 },
      { ID: 3, Name: '', Kind: 10, Bonus: 4 },
    ]);
    table.setValue(0, 'Kind', 30);
    table.setValue(0, 'Bonus', 8);
    expect(rowsOf(openDbc(table.toBytes(), { schema }))).toEqual(rowsOf(table));
  });

  it('writes WDB6 common data of unknown types as 4-byte values', () => {
    const bytes = oldFile({
      format: 'WDB6',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [[0, 0]],
      records: packBits([[1, 32]]),
      totalFieldCount: 3,
      common: wdb6Common(
        [
          [4, []],
          [7, [[1, 70000]]],
          [1, [[1, 5]]],
        ],
        false,
      ),
    });
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true },
        { name: 'X', type: 'int32' },
        { name: 'Y', type: 'uint16' },
      ],
    };
    const table = openDbc(bytes, { schema });
    expect(table.getRow(0)).toEqual({ ID: 1, X: 70000, Y: 5 });
    expect(equalBytes(table.toBytes({ rebuild: true }), bytes)).toBe(true);
  });

  it('reads copies outside the secondary key range as without relation', () => {
    const bytes = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      flags: 2,
      meta: [[0, 0]],
      records: packBits([[1, 32]]),
      foreignKeys: [9],
      copies: [[5, 1]],
    });
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true },
        { name: 'P', type: 'int32', isRelation: true, nonInline: true },
      ],
    };
    expect(rowsOf(openDbc(bytes, { schema }))).toEqual([
      { ID: 1, P: 9 },
      { ID: 5, P: 0 },
    ]);
  });

  it('writes secondary keys as zeros when the schema has no relation column', () => {
    const table = openDbc(sampleWdb('WDB5'), {
      schema: { ...modernSchema, fields: modernSchema.fields.filter((f) => f.name !== 'ParentID') },
    });
    table.setValue(0, 'Level', 1);
    const again = openDbc(table.toBytes(), { schema: modernSchema });
    expect(again.getValue(0, 'ParentID')).toBe(0);
    expect(again.getValue(0, 'Level')).toBe(1);
  });

  it('rejects an ID list schema for a file without one', () => {
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true, nonInline: true },
        { name: 'A', type: 'int32' },
      ],
    };
    expect(() => openDbc(wdc3({}), { schema })).toThrow(/The schema expects an ID list/);
    expect(() => openDbc(wdc3({}), { schema: { ...schema, name: 'T' } })).toThrow(/^T expects/);
    const wdb5 = sampleWdb('WDB5');
    const faction = modernSchema.fields.map((f) =>
      f.name === 'Faction' ? { ...f, arraySize: 2 } : f,
    );
    expect(() => openDbc(wdb5, { schema: { ...modernSchema, fields: faction } })).toThrow(
      code('SCHEMA_MISMATCH'),
    );
  });

  it('leaves non-inline columns out of WDBC tables', () => {
    const bytes = wdbc(1, 4, [packBits([[3, 32]])], new Uint8Array(1));
    const table = openDbc(bytes, {
      schema: {
        locales: 1,
        fields: [
          { name: 'ID', type: 'int32', isId: true, nonInline: true },
          { name: 'A', type: 'int32' },
        ],
      },
    });
    expect(table.getRow(0)).toEqual({ A: 3 });
  });

  it('reads empty tables with declared sections', () => {
    const bytes = wdc3({ sections: [{ recordCount: 0, records: new Uint8Array(0) }] });
    const table = openDbc(bytes, { schema: one });
    expect(table.rowCount).toBe(0);
    expect(table.db2!.sections).toHaveLength(1);
  });

  it('keeps the declared ID range when skipped sections remain', () => {
    const table = openDbc(sampleWdc('WDC3', { encrypted: true }), { schema: modernSchema });
    while (table.rowCount > 0) table.deleteRow(0);
    const again = openDbc(table.toBytes(), { schema: modernSchema });
    expect(again.rowCount).toBe(0);
    expect([again.db2!.minId, again.db2!.maxId]).toEqual([10, 51]);
    expect(again.db2!.skippedRecords).toBe(2);
  });

  it('adds a section for new rows when every section is encrypted', () => {
    const encrypted = (format: WdcSpec['format']) =>
      wdc3({
        format,
        sections: [{ tactKey: 5n, recordCount: 1, records: new Uint8Array(4) }],
      });
    const table = openDbc(encrypted('WDC3'), { schema: one });
    expect(table.rowCount).toBe(0);
    table.addRow({ A: 7 });
    const again = openDbc(table.toBytes(), { schema: one });
    expect(rowsOf(again)).toEqual([{ A: 7 }]);
    expect(again.db2!.sections.map((s) => s.skipped)).toEqual([true, false]);
    const wdc2 = openDbc(encrypted('WDC2'), { schema: one });
    wdc2.addRow({ A: 7 });
    expect(() => wdc2.toBytes()).toThrow(code('UNSUPPORTED'));
  });

  it('writes skipped sparse sections back zero-filled', () => {
    const zero = new Uint8Array(9);
    const bytes = wdcFile({
      format: 'WDC3',
      fieldCount: 3,
      recordSize: 0,
      minId: 10,
      maxId: 20,
      flags: 1,
      meta: [
        [0, 0],
        [0, 4],
        [16, 8],
      ],
      columns: [
        { recordOffset: 0, size: 32, compression: NONE },
        { recordOffset: 32, size: 32, compression: NONE },
        { recordOffset: 64, size: 16, compression: NONE },
      ],
      sections: [
        {
          recordCount: 1,
          records: cat(packBits([[10, 32]]), cstr('a'), packBits([[1, 16]])),
          offsetMap: [[0, 7]],
          sparseIds: [10],
        },
        { tactKey: 9n, recordCount: 1, records: zero, offsetMap: [[0, 0]], sparseIds: [0] },
      ],
    });
    const table = openDbc(bytes, { schema: sparseSchema });
    expect(table.db2!.skippedRecords).toBe(1);
    table.setValue(0, 'Name', 'abc');
    const again = openDbc(table.toBytes(), { schema: sparseSchema });
    expect(rowsOf(again)).toEqual([{ ID: 10, Name: 'abc', Level: 1 }]);
    expect(again.db2!.sections[1]!.skipped).toBe(true);
    void sampleSparse;
  });

  it('writes skipped WDC2 sparse sections back zero-filled', () => {
    const bytes = wdcFile({
      format: 'WDC2',
      fieldCount: 1,
      recordSize: 0,
      minId: 1,
      maxId: 2,
      flags: 1,
      meta: [[0, 0]],
      columns: [{ recordOffset: 0, size: 32, compression: NONE }],
      sections: [
        {
          tactKey: 3n,
          recordCount: 1,
          records: new Uint8Array(4),
          offsetMap: [
            [0, 0],
            [0, 0],
          ],
        },
      ],
    });
    const table = openDbc(bytes, { schema: one });
    expect(table.db2!.skippedRecords).toBe(1);
    expect(equalBytes(table.toBytes({ rebuild: true }), bytes)).toBe(true);
  });

  it('handles duplicates: strings, pallet values and identical records', () => {
    const schema: TableSchema = { locales: 1, fields: [{ name: 'S', type: 'string' }] };
    const dupStrings = oldFile({
      format: 'WDB5',
      recordCount: 2,
      fieldCount: 1,
      recordSize: 4,
      minId: 0,
      maxId: 0,
      meta: [[0, 0]],
      records: packBits([
        [1, 32],
        [3, 32],
      ]),
      strings: new Uint8Array([0, 0x61, 0, 0x61, 0]),
    });
    // Both rows point at the first "a" afterwards: same values, other bytes.
    const strings = openDbc(dupStrings, { schema }).toBytes({ rebuild: true });
    expect(equalBytes(strings, dupStrings)).toBe(false);
    expect(rowsOf(openDbc(strings, { schema }))).toEqual([{ S: 'a' }, { S: 'a' }]);
    const pallet = wdc3({
      columns: [{ recordOffset: 0, size: 1, compression: PALLET, b: 1, additionalDataSize: 8 }],
      pallets: [10, 10],
      sections: [
        {
          recordCount: 2,
          records: packBits(
            [
              [1, 1],
              [0, 7],
              [0, 1],
            ],
            2,
          ),
        },
      ],
      recordSize: 1,
    });
    const t = openDbc(pallet, { schema: one });
    expect(rowsOf(t)).toEqual([{ A: 10 }, { A: 10 }]);
    // The pallet keeps both entries; both rows use the first one afterwards.
    const rebuilt = t.toBytes({ rebuild: true });
    expect(rebuilt.length).toBe(pallet.length);
    expect(rowsOf(openDbc(rebuilt, { schema: one }))).toEqual([{ A: 10 }, { A: 10 }]);
  });

  it('copies rows without an ID column, and numbers WDB3 raw tables without fields', () => {
    const plain: TableSchema = { locales: 1, fields: [{ name: 'A', type: 'int32' }] };
    const bytes = wdc3({
      minId: 1,
      maxId: 2,
      sections: [{ recordCount: 1, records: packBits([[1, 32]]), copies: [[2, 1]] }],
    });
    expect(rowsOf(openDbc(bytes, { schema: plain }))).toEqual([{ A: 1 }, { A: 1 }]);
    const empty = oldFile({
      format: 'WDB3',
      recordCount: 0,
      fieldCount: 0,
      recordSize: 0,
      minId: 0,
      maxId: 0,
      records: new Uint8Array(0),
    });
    expect(openDbc(empty).columns).toEqual([]);
  });

  it('writes skipped WDC2 sections back zero-filled', () => {
    const bytes = wdc3({
      format: 'WDC2',
      sections: [{ tactKey: 3n, recordCount: 1, records: new Uint8Array(4) }],
    });
    const table = openDbc(bytes, { schema: one });
    expect(table.rowCount).toBe(0);
    expect(equalBytes(table.toBytes({ rebuild: true }), bytes)).toBe(true);
  });

  it('writes tables with more IDs than a function takes arguments', () => {
    const table = openDbc(sampleWdc('WDC3'), { schema: modernSchema });
    for (let i = 0; i < 150_000; i++) table.addRow({ ID: 1000 + i, ParentID: 1 });
    const again = openDbc(table.toBytes(), { schema: modernSchema });
    expect(again.rowCount).toBe(150_004);
    expect(again.getValue(again.findRowById(150_999), 'ParentID')).toBe(1);
  });
});

describe('IDs and relations of DB2 sections', () => {
  const sparseIdSchema: TableSchema = {
    locales: 1,
    fields: [
      { name: 'ID', type: 'int32', isId: true, nonInline: true },
      { name: 'A', type: 'int32' },
    ],
  };
  const sparse = (section: Partial<WdcSpec['sections'][number]>, flags = 1 | 4) =>
    wdc3({
      recordSize: 0,
      minId: 10,
      maxId: 20,
      flags,
      sections: [
        {
          recordCount: 2,
          records: packBits([
            [5, 32],
            [6, 32],
          ]),
          offsetMap: [
            [0, 4],
            [4, 4],
          ],
          sparseIds: [10, 20],
          ...section,
        },
      ],
    });

  it('takes sparse IDs from the offset map ID list', () => {
    const expected = [
      { ID: 10, A: 5 },
      { ID: 20, A: 6 },
    ];
    const zeroFilled = openDbc(sparse({ ids: [0, 0] }), { schema: sparseIdSchema });
    expect(rowsOf(zeroFilled)).toEqual(expected);
    const noIndexData = openDbc(sparse({}), { schema: sparseIdSchema });
    expect(rowsOf(noIndexData)).toEqual(expected);
    noIndexData.setValue(1, 'A', 7);
    const again = openDbc(noIndexData.toBytes(), { schema: sparseIdSchema });
    expect(rowsOf(again)).toEqual([expected[0], { ID: 20, A: 7 }]);
    expect(() => openDbc(sparse({ ids: [10, 20, 30] }), { schema: sparseIdSchema })).toThrow(
      code('BAD_HEADER'),
    );
  });

  it.each(['WDC4', 'WDC5'] as const)('keys %s relations by ID with secondary keys', (format) => {
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true, nonInline: true },
        { name: 'A', type: 'int32' },
        { name: 'Parent', type: 'int32', isRelation: true, nonInline: true },
      ],
    };
    const bytes = wdc3({
      format,
      minId: 42,
      maxId: 43,
      flags: 2 | 4,
      sections: [
        {
          recordCount: 2,
          records: packBits([
            [1, 32],
            [2, 32],
          ]),
          ids: [42, 43],
          relations: [[7, 43]],
        },
      ],
    });
    const table = openDbc(bytes, { schema });
    expect(rowsOf(table)).toEqual([
      { ID: 42, A: 1, Parent: 0 },
      { ID: 43, A: 2, Parent: 7 },
    ]);
    table.setValue(0, 'A', 3);
    expect(rowsOf(openDbc(table.toBytes(), { schema }))).toEqual([
      { ID: 42, A: 3, Parent: 0 },
      { ID: 43, A: 2, Parent: 7 },
    ]);
  });

  it('writes an empty WDC4 table with an encrypted section', () => {
    const bytes = wdc3({
      format: 'WDC4',
      sections: [{ tactKey: 5n, recordCount: 0, records: new Uint8Array(0) }],
    });
    const table = openDbc(bytes, { schema: one });
    expect(table.rowCount).toBe(0);
    expect(openDbc(table.toBytes({ rebuild: true }), { schema: one }).rowCount).toBe(0);
  });

  it('rejects rows without an ID list or an inline ID', () => {
    const bytes = oldFile({
      format: 'WDB3',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      records: packBits([[1, 32]]),
    });
    const schema: TableSchema = { locales: 1, fields: [{ name: 'A', type: 'int32' }] };
    expect(() => openDbc(bytes, { schema })).toThrow(code('SCHEMA_MISMATCH'));
  });

  it('reports the ID list flag WDB3 files only show in their body', () => {
    const table = openDbc(sampleWdb34('WDB3'), { schema: wdbIdListSchema });
    expect(table.db2!.flags).toBe(4);
  });
});

describe('WDB6 common columns left out of the schema', () => {
  const file = (patch: { aligned?: boolean; common?: boolean; flags?: number } = {}) =>
    oldFile({
      format: 'WDB6',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      flags: patch.flags ?? 0,
      totalFieldCount: 4,
      meta: [[0, 0]],
      records: packBits([[1, 32]]),
      foreignKeys: patch.flags ? [8] : undefined,
      common:
        patch.common === false
          ? undefined
          : wdb6Common(
              [
                [4, []],
                [1, [[1, 5]]],
                [3, [[1, 0x3fc00000]]],
                [7, [[1, 9]]],
              ],
              patch.aligned,
            ),
    });
  const withRelation: TableSchema = {
    locales: 1,
    fields: [
      { name: 'ID', type: 'int32', isId: true },
      { name: 'R', type: 'int16', isRelation: true, nonInline: true },
    ],
  };

  it('reads non-inline columns and the rest of the common data, and writes them back', () => {
    const bytes = file({ aligned: false });
    const table = openDbc(bytes, { schema: withRelation });
    expect(table.columns.map((c) => [c.name, c.type])).toEqual([
      ['ID', 'int32'],
      ['R', 'int16'],
      ['field_2', 'float'],
      ['field_3', 'uint32'],
    ]);
    expect(table.getRow(0)).toEqual({ ID: 1, R: 5, field_2: 1.5, field_3: 9 });
    expect(equalBytes(table.toBytes({ rebuild: true }), bytes)).toBe(true);
    table.setValue(0, 'R', 6);
    expect(openDbc(table.toBytes(), { schema: withRelation }).getRow(0)).toMatchObject({ R: 6 });
  });

  it('keeps relations from the secondary keys and types aligned values as 4 bytes', () => {
    const table = openDbc(file({ flags: 2 }), { schema: withRelation });
    expect(table.columns.map((c) => [c.name, c.type])).toEqual([
      ['ID', 'int32'],
      ['R', 'int16'],
      ['field_1', 'uint32'],
      ['field_2', 'float'],
      ['field_3', 'uint32'],
    ]);
    expect(table.getRow(0)).toEqual({ ID: 1, R: 8, field_1: 5, field_2: 1.5, field_3: 9 });
  });

  it('rejects columns of another size than their common data', () => {
    const wide: TableSchema = {
      ...withRelation,
      fields: withRelation.fields.map((f) => (f.name === 'R' ? { ...f, type: 'int32' } : f)),
    };
    expect(() => openDbc(file({ aligned: false }), { schema: wide })).toThrow(
      /R takes 4 bytes, the common data stores 2/,
    );
    const narrow: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true },
        { name: 'A', type: 'uint32' },
        { name: 'B', type: 'float' },
        { name: 'C', type: 'uint8' },
      ],
    };
    expect(() => openDbc(file({ aligned: true }), { schema: narrow })).toThrow(
      code('SCHEMA_MISMATCH'),
    );
  });

  it('adds raw columns when the file has no common data', () => {
    const table = openDbc(file({ common: false }), { schema: one });
    expect(table.getRow(0)).toEqual({ A: 1, field_1: 0, field_2: 0, field_3: 0 });
  });
});
