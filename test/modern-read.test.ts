import { describe, expect, it } from 'vitest';
import { openDbc, readDbcHeader, schemaFromDbd, type TableSchema } from '../src/index.js';
import { Bytes } from './build.js';
import {
  cat,
  COMMON,
  cstr,
  IMMEDIATE,
  NONE,
  oldFile,
  packBits,
  rowsOf,
  PALLET,
  PALLET_ARRAY,
  strings,
  wdb6Common,
  wdc1File,
  wdcFile,
  type WdcSpec,
} from './db2.js';
import {
  COPY,
  f32,
  modernSchema,
  ROWS,
  sampleSparse,
  sampleSparseIdList,
  sampleWdb,
  sampleWdb34,
  sampleWdc,
  sampleWdc1,
  sampleWide,
  WIDE_ROWS,
  wideSchema,
  sparseIdListSchema,
  sparseIdListWdbSchema,
  sparseSchema,
  sparseWdbSchema,
  SPARSE_ROWS,
  wdb6Schema,
  wdbIdListSchema,
  wdbSchema,
} from './samples.js';

const code = (c: string) => expect.objectContaining({ code: c });

const withoutParent = (r: Record<string, unknown>) => {
  const rest = { ...r };
  delete rest.ParentID;
  return rest;
};

describe('WDB3 to WDC5 tables', () => {
  it.each(['WDC2', 'CLS1', 'WDC3', 'WDC4', 'WDC5'] as const)('reads %s', (format) => {
    const table = openDbc(sampleWdc(format), { schema: modernSchema });
    expect(table.format).toBe(format);
    expect(rowsOf(table)).toEqual([...ROWS, COPY]);
    expect(table.columns[0]).toMatchObject({ name: 'ID', isId: true, nonInline: true });
    expect(table.idColumn?.name).toBe('ID');
    expect(table.findRowById(20)).toBe(3);
    expect(table.recordSize).toBe(10);
    expect(table.fieldCount).toBe(7);
    expect(table.db2).toMatchObject({
      tableHash: 0xabcdef01,
      layoutHash: '11223344',
      locale: 2,
      flags: 4,
      minId: 10,
      maxId: 20,
      sparse: false,
      skippedRecords: 0,
      sections: [{ tactKeyLookup: undefined, recordCount: 3, skipped: false }],
    });
    expect(table.db2!.schemaString).toBe(format === 'WDC5' ? 'WowStatic_Patch_10_2_5' : undefined);
  });

  it('reads CLS1 with either byte order of its magic', () => {
    const bytes = sampleWdc('CLS1');
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('1SLC');
    bytes.set([0x43, 0x4c, 0x53, 0x31]);
    expect(rowsOf(openDbc(bytes, { schema: modernSchema }))).toEqual([...ROWS, COPY]);
  });

  it('reads WDC1, WDB5 and WDB6', () => {
    expect(rowsOf(openDbc(sampleWdc1(), { schema: modernSchema }))).toEqual([...ROWS, COPY]);
    expect(rowsOf(openDbc(sampleWdb('WDB5'), { schema: modernSchema }))).toEqual([...ROWS, COPY]);
    const wdb6 = openDbc(sampleWdb('WDB6'), { schema: wdb6Schema });
    expect(rowsOf(wdb6)).toEqual([...ROWS, COPY]);
    expect(wdb6.db2!.totalFieldCount).toBe(7);
    expect(wdb6.fieldCount).toBe(6);
  });

  it.each(['WDB3', 'WDB4'] as const)('reads %s with an ID list or inline IDs', (format) => {
    const expected = [...ROWS, COPY].map(withoutParent);
    const listed = openDbc(sampleWdb34(format), { schema: wdbIdListSchema });
    expect(rowsOf(listed)).toEqual(expected);
    expect(listed.db2!.build).toBe(20740);
    expect(listed.db2!.layoutHash).toBeUndefined();
    expect(rowsOf(openDbc(sampleWdb34(format, true), { schema: wdbSchema }))).toEqual(expected);
  });

  it.each(['WDB3', 'WDB4', 'WDB5', 'WDB6', 'WDC1', 'WDC2', 'WDC3', 'WDC4', 'WDC5'])(
    'reads a sparse %s table with inline strings and an ID list',
    (format) => {
      const schema = format.startsWith('WDB') ? sparseIdListWdbSchema : sparseIdListSchema;
      const table = openDbc(sampleSparseIdList(format), { schema });
      expect(table.db2!.sparse).toBe(true);
      expect(rowsOf(table)).toEqual(SPARSE_ROWS);
    },
  );

  it.each(['WDB3', 'WDB4', 'WDB5', 'WDB6', 'WDC1', 'WDC2', 'WDC3', 'WDC4', 'WDC5'])(
    'reads a sparse %s table with inline IDs and copy rows (edge case)',
    (format) => {
      const schema = format.startsWith('WDB') ? sparseWdbSchema : sparseSchema;
      const table = openDbc(sampleSparse(format), { schema });
      expect(table.db2!.sparse).toBe(true);
      expect(rowsOf(table)).toEqual([...SPARSE_ROWS, { ...SPARSE_ROWS[0], ID: 12 }]);
    },
  );

  it('adds an ID column when the schema has none for the ID list', () => {
    const inline = schemaFromDbd(
      `COLUMNS\nint ID\nint A\n\nLAYOUT 00000001\n$id$ID<32>\nA<32>\n`,
      '8.0.1.1',
      { layoutHash: '00000001' },
    );
    const bytes = wdcFile({
      format: 'WDC3',
      fieldCount: 2,
      recordSize: 8,
      minId: 7,
      maxId: 7,
      flags: 4,
      meta: [
        [0, 0],
        [0, 4],
      ],
      columns: [
        { recordOffset: 0, size: 32, compression: NONE },
        { recordOffset: 32, size: 32, compression: NONE },
      ],
      sections: [
        {
          recordCount: 1,
          records: packBits([
            [99, 32],
            [5, 32],
          ]),
          ids: [7],
        },
      ],
    });
    const table = openDbc(bytes, { schema: inline });
    expect(table.columns.map((c) => [c.name, c.isId])).toEqual([
      ['_ID', true],
      ['ID', false],
      ['A', false],
    ]);
    expect(table.getRow(0)).toEqual({ _ID: 7, ID: 99, A: 5 });
    const plain = {
      locales: 1,
      fields: [
        { name: 'A', type: 'int32' as const },
        { name: 'B', type: 'int32' as const },
      ],
    };
    expect(table.columns).toHaveLength(3);
    expect(openDbc(bytes, { schema: plain }).getRow(0)).toEqual({ ID: 7, A: 99, B: 5 });
  });

  it('opens a table without schema from the field descriptions', () => {
    const wdc = openDbc(sampleWdc('WDC3'));
    expect(wdc.columns.map((c) => [c.name, c.type, c.arraySize])).toEqual([
      ['ID', 'uint32', 1],
      ['field_0', 'uint32', 1],
      ['field_1', 'uint32', 1],
      ['field_2', 'uint8', 1],
      ['field_3', 'int8', 1],
      ['field_4', 'uint32', 1],
      ['field_5', 'uint32', 1],
      ['field_6', 'uint32', 2],
      ['RelationID', 'uint32', 1],
    ]);
    expect(wdc.getRow(0)).toMatchObject({ ID: 10, field_3: -3, field_4: f32(1.5), RelationID: 5 });
    expect(openDbc(sampleWdc1()).getValue(0, 'field_3')).toBe(-3);
    const wdb5 = openDbc(sampleWdb('WDB5'));
    expect(wdb5.columns.map((c) => [c.type, c.arraySize])).toEqual([
      ['uint32', 1],
      ['uint32', 1],
      ['uint32', 1],
      ['uint8', 1],
      ['uint16', 1],
      ['uint32', 1],
      ['uint32', 1],
      ['uint32', 2],
      ['uint32', 1],
    ]);
    expect(wdb5.getValue(0, 'field_3')).toBe(-3 & 0xffff);
    expect(openDbc(sampleWdb('WDB6')).getValue(1, 'field_6')).toBe(9);
    const empty = oldFile({
      format: 'WDB3',
      recordCount: 0,
      fieldCount: 2,
      recordSize: 8,
      minId: 0,
      maxId: 0,
      records: new Uint8Array(0),
    });
    expect(openDbc(empty).columns.map((c) => c.name)).toEqual(['field_0', 'field_1']);
  });

  it('needs a schema for sparse tables and odd WDB3/WDB4 records', () => {
    expect(() => openDbc(sampleSparse('WDC3'))).toThrow(code('SCHEMA_REQUIRED'));
    expect(() => openDbc(sampleSparse('WDB4'))).toThrow(code('SCHEMA_REQUIRED'));
    expect(() => openDbc(sampleWdb34('WDB3', true))).toThrow(code('SCHEMA_REQUIRED'));
    const fourBytes = oldFile({
      format: 'WDB3',
      recordCount: 1,
      fieldCount: 2,
      recordSize: 8,
      minId: 1,
      maxId: 1,
      records: packBits([
        [1, 32],
        [2, 32],
      ]),
    });
    expect(openDbc(fourBytes).getRow(0)).toEqual({ field_0: 1, field_1: 2 });
    expect(openDbc(fourBytes).idColumn?.name).toBe('field_0');
  });

  it('picks the schema from definitions by layout hash, then by file name', () => {
    const definitions = {
      Other: { ...modernSchema, layoutHashes: ['00000000'] },
      Sample: modernSchema,
    };
    expect(rowsOf(openDbc(sampleWdc('WDC3'), { definitions }))).toEqual([...ROWS, COPY]);
    expect(
      openDbc(sampleWdc('WDC3'), { definitions: { Other: definitions.Other } }).columns[1]!.name,
    ).toBe('field_0');
    expect(
      rowsOf(
        openDbc(sampleWdb34('WDB4'), {
          definitions: { Sample: wdbIdListSchema },
          fileName: 'sample.db2',
        }),
      ),
    ).toHaveLength(4);
  });

  it('reads the header of every format', () => {
    expect(readDbcHeader(sampleWdc('WDC5'))).toMatchObject({
      format: 'WDC5',
      recordCount: 3,
      fieldCount: 7,
      recordSize: 10,
      stringBlockSize: 16,
      dataOffset: 204 + 40 + 28,
      db2: { layoutHash: '11223344', sectionCount: 1, schemaString: 'WowStatic_Patch_10_2_5' },
    });
    expect(readDbcHeader(sampleWdb34('WDB3')).db2).toMatchObject({ build: 20740, flags: 0 });
    const full = new Uint8Array(204);
    full.set(sampleWdc('WDC5').subarray(0, 8));
    full.fill(0x41, 8, 136);
    expect(readDbcHeader(full).db2!.schemaString).toBe('A'.repeat(128));
  });
});

describe('encrypted sections', () => {
  it('skips sections whose records were not decrypted', () => {
    const table = openDbc(sampleWdc('WDC3', { encrypted: true }), { schema: modernSchema });
    expect(rowsOf(table)).toEqual([...ROWS, COPY]);
    expect(table.db2!.skippedRecords).toBe(2);
    expect(table.db2!.sections[1]).toEqual({
      tactKeyLookup: 'FEDCBA9876543210',
      recordCount: 2,
      skipped: true,
      encryptedIds: undefined,
    });
  });

  it.each(['WDC4', 'WDC5'] as const)('reads the encrypted ID lists of %s', (format) => {
    const table = openDbc(sampleWdc(format, { encrypted: true }), { schema: modernSchema });
    expect(table.db2!.sections[1]!.encryptedIds).toEqual([50, 51]);
    expect(table.db2!.sections[1]!.skipped).toBe(true);
    expect(table.db2!.sections[0]!.encryptedIds).toBeUndefined();
  });

  it('reads encrypted sections that were decrypted', () => {
    const table = openDbc(sampleWdc('WDC4', { encrypted: true, decrypted: true }), {
      schema: modernSchema,
    });
    expect(table.db2!.skippedRecords).toBe(0);
    expect(rowsOf(table).slice(4)).toEqual([
      {
        ID: 50,
        Name: '',
        Label_lang: '',
        Level: 1,
        Faction: 0,
        Scale: 2,
        Flags: 7,
        Spells: [300, 400],
        ParentID: 0,
      },
      {
        ID: 51,
        Name: '',
        Label_lang: '',
        Level: 2,
        Faction: 0,
        Scale: 1.5,
        Flags: 7,
        Spells: [100, 200],
        ParentID: 0,
      },
    ]);
  });

  // An encrypted section, by its contents: whether DBCD's zero test skips it.
  function encrypted(section: Partial<WdcSpec['sections'][number]>, flags = 0): Uint8Array {
    return wdcFile({
      format: 'WDC3',
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 2,
      flags,
      meta: [[0, 0]],
      columns: [{ recordOffset: 0, size: 32, compression: NONE }],
      sections: [{ tactKey: 1n, recordCount: 1, records: new Uint8Array(4), ...section }],
    });
  }
  const one: TableSchema = { locales: 1, fields: [{ name: 'A', type: 'int32', isId: true }] };
  const listed: TableSchema = {
    locales: 1,
    fields: [
      { name: 'ID', type: 'int32', isId: true, nonInline: true },
      { name: 'A', type: 'int32' },
    ],
  };

  it('tells zero-filled sections from records that are zero', () => {
    expect(openDbc(encrypted({}), { schema: one }).rowCount).toBe(0);
    expect(openDbc(encrypted({ ids: [0] }), { schema: listed }).rowCount).toBe(0);
    // A decrypted section can keep a zero-filled ID list: IDs then count up from minId.
    const ids = openDbc(encrypted({ ids: [5], records: new Uint8Array(4) }), { schema: listed });
    expect(rowsOf(ids)).toEqual([{ ID: 5, A: 0 }]);
    const copies = openDbc(encrypted({ copies: [[2, 0]] }), { schema: one });
    expect(rowsOf(copies)).toEqual([{ A: 0 }, { A: 2 }]);
    const sparse = (size: number) =>
      encrypted({ records: new Uint8Array(4), offsetMap: [[0, size]], sparseIds: [1] }, 1);
    expect(openDbc(sparse(0), { schema: one }).rowCount).toBe(0);
    expect(openDbc(sparse(4), { schema: one }).rowCount).toBe(1);
    const renumbered = wdcFile({
      format: 'WDC3',
      fieldCount: 1,
      recordSize: 4,
      minId: 10,
      maxId: 11,
      flags: 4,
      meta: [[0, 0]],
      columns: [{ recordOffset: 0, size: 32, compression: NONE }],
      sections: [
        { recordCount: 1, records: packBits([[1, 32]]), ids: [10] },
        { tactKey: 1n, recordCount: 1, records: packBits([[2, 32]]), ids: [0] },
      ],
    });
    expect(rowsOf(openDbc(renumbered, { schema: listed }))).toEqual([
      { ID: 10, A: 1 },
      { ID: 11, A: 2 },
    ]);
  });
});

describe('field storage', () => {
  it('reads 64-bit values, signed values, arrays and string arrays', () => {
    expect(rowsOf(openDbc(sampleWide(), { schema: wideSchema }))).toEqual(WIDE_ROWS);
  });

  it('reads WDB6 common values that override records, aligned or not', () => {
    for (const aligned of [true, false]) {
      const bytes = oldFile({
        format: 'WDB6',
        recordCount: 2,
        fieldCount: 2,
        recordSize: 3,
        minId: 1,
        maxId: 2,
        totalFieldCount: 4,
        meta: [
          [16, 0],
          [24, 2],
        ],
        records: cat(
          packBits([
            [1, 16],
            [3, 8],
          ]),
          packBits([
            [2, 16],
            [4, 8],
          ]),
        ),
        common: wdb6Common(
          [
            [1, []],
            [
              2,
              [
                [2, 9],
                [1, 3],
              ],
            ],
            [2, [[1, 200]]],
            [1, [[2, 0xfffe]]],
          ],
          aligned,
        ),
      });
      const t = openDbc(bytes, {
        schema: {
          locales: 1,
          fields: [
            { name: 'ID', type: 'uint16', isId: true },
            { name: 'A', type: 'uint8' },
            { name: 'B', type: 'uint8' },
            { name: 'C', type: 'int16' },
          ],
        },
      });
      expect(rowsOf(t)).toEqual([
        { ID: 1, A: 3, B: 200, C: 0 },
        { ID: 2, A: 9, B: 0, C: -2 },
      ]);
    }
  });

  it('reads WDB3 secondary keys of sparse tables', () => {
    const rec = cat(packBits([[10, 32]]), cstr('a'));
    const bytes = oldFile({
      format: 'WDB3',
      recordCount: 1,
      fieldCount: 2,
      recordSize: 0,
      tableHash: 2982519032,
      minId: 10,
      maxId: 10,
      records: rec,
      offsetMap: [[0, rec.length]],
      foreignKeys: [44],
    });
    const t = openDbc(bytes, {
      schema: {
        locales: 1,
        fields: [
          { name: 'ID', type: 'int32', isId: true },
          { name: 'Name', type: 'string' },
          { name: 'Parent', type: 'int32', isRelation: true, nonInline: true },
        ],
      },
    });
    expect(t.getRow(0)).toEqual({ ID: 10, Name: 'a', Parent: 44 });
    expect(t.db2!.flags).toBe(3);
  });

  it('reads WDC4 sparse tables with secondary keys, relations by ID', () => {
    const a = cat(cstr('a'));
    const b = cat(cstr('bb'));
    const bytes = new Bytes();
    // Built by hand: the offset map ID list comes before the relationship map here.
    const spec: WdcSpec = {
      format: 'WDC4',
      fieldCount: 1,
      recordSize: 0,
      minId: 3,
      maxId: 4,
      flags: 1 | 2,
      meta: [[0, 0]],
      columns: [{ recordOffset: 0, size: 32, compression: NONE }],
      sections: [
        {
          recordCount: 2,
          records: cat(a, b),
          offsetMap: [
            [0, 2],
            [2, 3],
          ],
          sparseIds: [3, 4],
        },
      ],
    };
    const base = wdcFile(spec);
    // Insert the relations after the sparse IDs: [count, min, max, (foreign, id)...].
    const relations = new Bytes().u32(1, 8, 8, 8, 4).done();
    const out = bytes.bytes(base).bytes(relations).done();
    const dv = new DataView(out.buffer);
    dv.setUint32(72 + 28, relations.length, true); // parentLookupDataSize of section 0
    const t = openDbc(out, {
      schema: {
        locales: 1,
        fields: [
          { name: 'Name', type: 'string' },
          { name: 'Parent', type: 'int32', isRelation: true, nonInline: true },
        ],
      },
    });
    expect(rowsOf(t)).toEqual([
      { Name: 'a', Parent: 0 },
      { Name: 'bb', Parent: 8 },
    ]);
  });

  it('reads empty tables, with or without their column descriptions', () => {
    // Header, no section headers, then the field structure of the 7 fields.
    const header = cat(sampleWdc('WDC3').slice(0, 72), new Uint8Array(28));
    const dv = new DataView(header.buffer);
    dv.setUint32(4, 0, true); // records
    dv.setUint32(68, 0, true); // sections
    const short = openDbc(header);
    expect(short.rowCount).toBe(0);
    expect(short.db2!.sections).toHaveLength(1);
    const withColumns = wdcFile({
      format: 'WDC3',
      fieldCount: 1,
      recordSize: 4,
      minId: 0,
      maxId: 0,
      meta: [[0, 0]],
      columns: [{ recordOffset: 0, size: 32, compression: NONE }],
      sections: [],
    });
    expect(openDbc(withColumns).columns.map((c) => c.name)).toEqual(['field_0']);
    const wdb5 = oldFile({
      format: 'WDB5',
      recordCount: 0,
      fieldCount: 1,
      recordSize: 4,
      minId: 0,
      maxId: 0,
      meta: [[0, 0]],
      records: new Uint8Array(0),
    });
    expect(openDbc(wdb5).rowCount).toBe(0);
    const wdc1 = wdc1File({
      recordCount: 0,
      fieldCount: 1,
      recordSize: 4,
      minId: 0,
      maxId: 0,
      meta: [[0, 0]],
      columns: [],
      records: new Uint8Array(0),
    });
    expect(openDbc(wdc1).rowCount).toBe(0);
  });
});

describe('malformed files', () => {
  it('reports truncation', () => {
    for (const bytes of [
      sampleWdc('WDC5'),
      sampleWdc1(),
      sampleWdb('WDB6'),
      sampleSparse('WDB5'),
      sampleSparse('WDB3'),
    ]) {
      for (const cut of [10, 60, 80, 120, bytes.length - 2]) {
        expect(() => openDbc(bytes.slice(0, cut))).toThrow(
          expect.objectContaining({ code: expect.stringMatching(/TRUNCATED|SCHEMA_REQUIRED/) }),
        );
      }
    }
    expect(() => openDbc(sampleWdc('WDC5').slice(0, 300), { schema: modernSchema })).toThrow(
      code('TRUNCATED'),
    );
  });

  function wdc(patch: Partial<WdcSpec>): Uint8Array {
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

  it('checks the header and the data blocks', () => {
    expect(() => openDbc(wdc({ recordSize: 0 }))).toThrow(code('BAD_HEADER'));
    const pallet = wdc({
      columns: [{ recordOffset: 0, size: 1, compression: PALLET, b: 1, additionalDataSize: 4 }],
      pallets: [1, 2],
    });
    expect(() => openDbc(pallet)).toThrow(code('BAD_HEADER'));
    const common = wdc({
      columns: [{ recordOffset: 0, size: 0, compression: COMMON, additionalDataSize: 8 }],
      commons: [
        [1, 1],
        [2, 2],
      ],
    });
    expect(() => openDbc(common)).toThrow(code('BAD_HEADER'));
    const wdb6 = oldFile({
      format: 'WDB6',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [[0, 0]],
      records: packBits([[1, 32]]),
      common: cat(wdb6Common([[4, []]]), new Uint8Array(4)),
    });
    expect(() => openDbc(wdb6)).toThrow(code('BAD_HEADER'));
    const index = wdc({
      columns: [{ recordOffset: 0, size: 1, compression: PALLET, b: 1, additionalDataSize: 4 }],
      pallets: [1],
      sections: [{ recordCount: 1, records: packBits([[1, 1]], 4) }],
    });
    expect(() => openDbc(index)).toThrow(code('BAD_HEADER'));
    expect(() =>
      openDbc(
        wdc({ sections: [{ recordCount: 1, records: packBits([[1, 32]]), copies: [[5, 9]] }] }),
      ),
    ).toThrow(code('BAD_HEADER'));
    expect(() =>
      openDbc(wdc({ columns: [{ recordOffset: 0, size: 32, compression: 9 }] })),
    ).toThrow(code('UNSUPPORTED'));
    const wdb5 = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [[40, 0]],
      records: new Uint8Array(4),
    });
    expect(() => openDbc(wdb5)).toThrow(code('BAD_HEADER'));
  });

  it('rejects strings outside the string table', () => {
    const bad = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [[0, 0]],
      records: packBits([[50, 32]]),
      strings: strings('a').block,
    });
    const schema: TableSchema = { locales: 1, fields: [{ name: 'S', type: 'string' }] };
    expect(() => openDbc(bad, { schema })).toThrow(code('BAD_STRING'));
    const unterminated = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [[0, 0]],
      records: packBits([[1, 32]]),
      strings: new Uint8Array([0, 0x61, 0x62]),
    });
    expect(openDbc(unterminated, { schema }).getValue(0, 'S')).toBe('ab');
    const empty = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [[0, 0]],
      records: new Uint8Array(4),
    });
    expect(openDbc(empty, { schema }).getValue(0, 'S')).toBe('');
    const sparse = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 0,
      minId: 1,
      maxId: 1,
      flags: 1,
      meta: [[0, 0]],
      records: new Uint8Array([0x61]),
      offsetMap: [[0, 1]],
    });
    expect(openDbc(sparse, { schema }).getValue(0, 'S')).toBe('a');
  });

  it('rejects schemas that do not fit the file', () => {
    const mismatch = (schema: TableSchema, bytes = sampleWdc('WDC3')) =>
      expect(() => openDbc(bytes, { schema })).toThrow(code('SCHEMA_MISMATCH'));
    const fields = modernSchema.fields;
    const replace = (name: string, patch: object): TableSchema => ({
      ...modernSchema,
      fields: fields.map((f) => (f.name === name ? { ...f, ...patch } : f)),
    });
    mismatch({ ...modernSchema, fields: fields.slice(0, -2) });
    mismatch(replace('Name', { arraySize: 2 }));
    mismatch(replace('Spells', { arraySize: 3 }));
    mismatch(replace('Level', { arraySize: 2 }));
    mismatch(replace('Scale', { type: 'string' }));
    mismatch(replace('Name', { type: 'uint16' }));
    mismatch(replace('Spells', { arraySize: 3 }), sampleWdb('WDB5'));
    mismatch(
      {
        ...modernSchema,
        name: 'X',
        fields: fields
          .filter((f) => f.name !== 'ParentID')
          .map((f) => (f.name === 'Spells' ? { ...f, arraySize: 9 } : f)),
      },
      sampleWdb('WDB5'),
    );
    mismatch(
      { ...wdbSchema, fields: [...wdbSchema.fields, { name: 'Extra', type: 'int64' }] },
      sampleWdb34('WDB3', true),
    );
    mismatch(modernSchema, sampleWdb34('WDB3', true));
    expect(() => openDbc(sampleWdc('WDC3'), { schema: { ...modernSchema, locales: 16 } })).toThrow(
      code('BAD_INPUT'),
    );
    const narrow = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 1,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [[0, 0]],
      records: new Uint8Array(4),
    });
    mismatch({ locales: 1, fields: [{ name: 'A', type: 'int16' }] }, narrow);
    void IMMEDIATE;
    void PALLET_ARRAY;
  });
});
