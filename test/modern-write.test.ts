import { describe, expect, it } from 'vitest';
import { openDbc, type TableSchema } from '../src/index.js';
import { equalBytes } from './build.js';
import {
  cat,
  cstr,
  NONE,
  oldFile,
  packBits,
  PALLET,
  rowsOf,
  strings,
  wdb6Common,
  wdcFile,
} from './db2.js';
import {
  COPY,
  modernSchema,
  ROWS,
  sampleSparse,
  sampleSparseIdList,
  sampleWdb,
  sampleWdb34,
  sampleWdc,
  sampleWdc1,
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

type Sample = [string, Uint8Array, TableSchema];
const SAMPLES: Sample[] = [
  ...(['WDC2', 'CLS1', 'WDC3', 'WDC4', 'WDC5'] as const).map((f): Sample => [
    f,
    sampleWdc(f),
    modernSchema,
  ]),
  ['WDC3 encrypted', sampleWdc('WDC3', { encrypted: true }), modernSchema],
  ['WDC5 encrypted', sampleWdc('WDC5', { encrypted: true }), modernSchema],
  ['WDC4 decrypted', sampleWdc('WDC4', { encrypted: true, decrypted: true }), modernSchema],
  ['WDC1', sampleWdc1(), modernSchema],
  ['WDB5', sampleWdb('WDB5'), modernSchema],
  ['WDB6', sampleWdb('WDB6'), wdb6Schema],
  ['WDB3', sampleWdb34('WDB3'), wdbIdListSchema],
  ['WDB4', sampleWdb34('WDB4'), wdbIdListSchema],
  ['WDB3 inline IDs', sampleWdb34('WDB3', true), wdbSchema],
  ...['WDB3', 'WDB4', 'WDB5', 'WDB6', 'WDC1', 'WDC2', 'WDC3', 'WDC4', 'WDC5'].map((f): Sample => [
    `sparse ${f}`,
    sampleSparseIdList(f),
    f.startsWith('WDB') ? sparseIdListWdbSchema : sparseIdListSchema,
  ]),
  ...['WDB3', 'WDB4', 'WDB5', 'WDB6', 'WDC1', 'WDC2', 'WDC3', 'WDC5'].map((f): Sample => [
    `sparse ${f} inline IDs and copy rows (edge case)`,
    sampleSparse(f),
    f.startsWith('WDB') ? sparseWdbSchema : sparseSchema,
  ]),
];

describe('writing WDB3 to WDC5', () => {
  it.each(SAMPLES)('%s: unchanged tables come back byte for byte', (_, bytes, schema) => {
    const table = openDbc(bytes, { schema });
    const out = table.toBytes();
    expect(equalBytes(out, bytes)).toBe(true);
    expect(out).not.toBe(bytes);
    // Re-encoding gives the same bytes too, for files laid out like these.
    expect(equalBytes(table.toBytes({ rebuild: true }), bytes)).toBe(true);
  });

  it.each(SAMPLES)('%s: edits, new and deleted rows read back', (name, bytes, schema) => {
    const table = openDbc(bytes, { schema });
    const sparse = name.startsWith('sparse');
    if (sparse) {
      table.setValue(1, 'Name', 'Shield');
      table.setValue(0, 'Level', 32767);
      table.addRow({ ID: 40, Name: 'Bow of the north wind', Level: 9 });
      table.deleteRow(2);
    } else {
      table.setValue(1, 'Name', 'Beta changed');
      table.setValue(0, 'Label_lang', 'Ä');
      table.setValue(0, 'Level', 200); // wider than the 6-bit immediate
      table.setValue(0, 'Faction', -1000); // wider than the 5-bit signed immediate
      table.setValue(2, 'Scale', 7.25); // a new pallet value
      table.setValue(2, 'Flags', 123456); // a common value
      table.setValue(1, 'Spells', [1, 2]); // a new pallet array tuple
      if (table.columns.some((c) => c.name === 'ParentID')) table.setValue(1, 'ParentID', 77);
      table.addRow({
        ID: 30,
        Name: 'New',
        Label_lang: 'Nouveau',
        Level: 3,
        Scale: 0.5,
        Spells: [100, 200],
      });
      table.deleteRow(2);
    }
    const byId = (rows: Record<string, unknown>[]) =>
      [...rows].sort((a, b) => (a.ID as number) - (b.ID as number));
    const expected = rowsOf(table);
    const out = table.toBytes();
    const again = openDbc(out, { schema });
    // Rows keep their order, except that new rows join the first section that is not
    // encrypted, before the rows of later sections.
    if (name === 'WDC4 decrypted') expect(byId(rowsOf(again))).toEqual(byId(expected));
    else expect(rowsOf(again)).toEqual(expected);
    expect(again.format).toBe(table.format);
    expect(again.db2!.layoutHash).toBe(table.db2!.layoutHash);
    expect(again.db2!.sections.map((s) => s.skipped)).toEqual(
      table.db2!.sections.map((s) => s.skipped),
    );
    // Writing what was read gives the same bytes again.
    expect(equalBytes(again.toBytes({ rebuild: true }), out)).toBe(true);
  });

  it('keeps copies in the copy table while they match their source', () => {
    const table = openDbc(sampleWdc('WDC3'), { schema: modernSchema });
    const size = table.toBytes({ rebuild: true }).length;
    table.setValue(3, 'Level', 41); // the copy differs now: it becomes a record of its own
    const out = table.toBytes();
    // A 10-byte record, an ID and a relationship entry instead of an 8-byte copy entry.
    expect(out.length).toBe(size + 10 + 4 + 8 - 8);
    expect(rowsOf(openDbc(out, { schema: modernSchema }))[3]).toEqual({ ...COPY, Level: 41 });
  });

  it('writes skipped encrypted sections back zero-filled, with their ID lists', () => {
    const table = openDbc(sampleWdc('WDC5', { encrypted: true }), { schema: modernSchema });
    table.addRow({ ID: 60 });
    const again = openDbc(table.toBytes(), { schema: modernSchema });
    expect(again.db2!.sections).toEqual(
      table.db2!.sections.map((s, i) => (i === 0 ? { ...s, recordCount: 4 } : s)),
    );
    expect(again.db2!.maxId).toBe(60);
    // Records come first, then the copies of the section.
    expect(again.findRowById(60)).toBe(3);
  });

  it('puts new rows in the first section that is not encrypted', () => {
    const table = openDbc(sampleWdc('WDC4', { encrypted: true, decrypted: true }), {
      schema: modernSchema,
    });
    table.addRow({ ID: 70 });
    table.setValue(4, 'Level', 9);
    const again = openDbc(table.toBytes(), { schema: modernSchema });
    expect(again.db2!.sections.map((s) => s.recordCount)).toEqual([4, 2]);
    expect(rowsOf(again)).toEqual(expect.arrayContaining(rowsOf(table)));
  });

  it('fails when a value does not fit a fixed-size field', () => {
    const bytes = oldFile({
      format: 'WDB5',
      recordCount: 1,
      fieldCount: 2,
      recordSize: 4,
      minId: 1,
      maxId: 1,
      meta: [
        [16, 0],
        [16, 2],
      ],
      records: packBits([
        [1, 16],
        [2, 16],
      ]),
    });
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true },
        { name: 'A', type: 'int32' },
      ],
    };
    const table = openDbc(bytes, { schema });
    table.setValue(0, 'A', -32768);
    expect(rowsOf(openDbc(table.toBytes(), { schema }))).toEqual([{ ID: 1, A: 32768 }]);
    table.setValue(0, 'A', 65536);
    expect(() => table.toBytes()).toThrow(code('BAD_VALUE'));
    table.setValue(0, 'A', -32769);
    expect(() => table.toBytes()).toThrow(code('BAD_VALUE'));
    const unsigned = openDbc(bytes, {
      schema: { locales: 1, fields: [schema.fields[0]!, { name: 'A', type: 'uint32' }] },
    });
    unsigned.setValue(0, 'A', 65536);
    expect(() => unsigned.toBytes()).toThrow(code('BAD_VALUE'));
  });

  it('writes WDB6 common values into the records and keeps unaligned common data', () => {
    const bytes = oldFile({
      format: 'WDB6',
      recordCount: 2,
      fieldCount: 1,
      recordSize: 2,
      minId: 1,
      maxId: 2,
      totalFieldCount: 3,
      meta: [[16, 0]],
      records: cat(packBits([[1, 16]]), packBits([[2, 16]])),
      common: wdb6Common(
        [
          [1, [[2, 5]]],
          [2, [[1, 7]]],
          [1, []],
        ],
        false,
      ),
    });
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'uint16', isId: true },
        { name: 'B', type: 'uint8' },
        { name: 'C', type: 'uint16' },
      ],
    };
    const table = openDbc(bytes, { schema });
    expect(rowsOf(table)).toEqual([
      { ID: 1, B: 7, C: 0 },
      { ID: 5, B: 0, C: 0 },
    ]);
    table.setValue(1, 'C', 300);
    const again = openDbc(table.toBytes(), { schema });
    expect(rowsOf(again)).toEqual([
      { ID: 1, B: 7, C: 0 },
      { ID: 5, B: 0, C: 300 },
    ]);
  });

  it('cannot add rows to an empty table without column descriptions', () => {
    const header = sampleWdc('WDC3').slice(0, 72 + 28);
    const dv = new DataView(header.buffer);
    dv.setUint32(4, 0, true);
    dv.setUint32(68, 0, true);
    const table = openDbc(header);
    expect(equalBytes(table.toBytes(), header)).toBe(true);
    table.addRow();
    expect(() => table.toBytes()).toThrow(code('UNSUPPORTED'));
  });

  it('adds rows to empty tables', () => {
    const empty = wdcFile({
      format: 'WDC3',
      fieldCount: 2,
      recordSize: 5,
      minId: 0,
      maxId: 0,
      flags: 4,
      meta: [
        [0, 0],
        [0, 4],
      ],
      columns: [
        { recordOffset: 0, size: 32, compression: NONE },
        { recordOffset: 32, size: 1, compression: PALLET, b: 1 },
      ],
      sections: [],
    });
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true, nonInline: true },
        { name: 'Name', type: 'string' },
        { name: 'Kind', type: 'int32' },
      ],
    };
    const table = openDbc(empty, { schema });
    table.addRow({ ID: 5, Name: 'five', Kind: 3 });
    table.addRow({ ID: 6, Name: '', Kind: 4 });
    table.addRow({ ID: 7, Name: 'seven', Kind: 5 });
    const again = openDbc(table.toBytes(), { schema });
    expect(rowsOf(again)).toEqual(rowsOf(table));
    expect(again.recordSize).toBe(5);
    expect(again.db2!.sections).toHaveLength(1);
    const wdb = oldFile({
      format: 'WDB5',
      recordCount: 0,
      fieldCount: 1,
      recordSize: 4,
      minId: 0,
      maxId: 0,
      meta: [[0, 0]],
      records: new Uint8Array(0),
    });
    const t = openDbc(wdb);
    t.addRow({ field_0: 9 });
    t.deleteRow(0);
    expect(openDbc(t.toBytes()).rowCount).toBe(0);
  });

  it('writes WDC2 empty strings as offsets to an empty string', () => {
    const table = openDbc(sampleWdc('WDC2'), { schema: modernSchema });
    table.setValue(0, 'Name', '');
    const again = openDbc(table.toBytes(), { schema: modernSchema });
    expect(again.getValue(0, 'Name')).toBe('');
  });

  it('keeps an unterminated last string separate from new ones', () => {
    const bytes = oldFile({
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
    const schema: TableSchema = { locales: 1, fields: [{ name: 'S', type: 'string' }] };
    const table = openDbc(bytes, { schema });
    table.addRow({ S: 'c' });
    expect(rowsOf(openDbc(table.toBytes(), { schema }))).toEqual([{ S: 'ab' }, { S: 'c' }]);
  });

  it('writes sparse tables with secondary keys and relations by ID', () => {
    const rec = (id: number, name: string) => cat(packBits([[id, 32]]), cstr(name));
    const a = rec(3, 'a');
    const b = rec(4, 'bb');
    const schema: TableSchema = {
      locales: 1,
      fields: [
        { name: 'ID', type: 'int32', isId: true },
        { name: 'Name', type: 'string' },
        { name: 'Parent', type: 'int32', isRelation: true, nonInline: true },
      ],
    };
    const bytes = wdcFile({
      format: 'WDC4',
      fieldCount: 2,
      recordSize: 0,
      minId: 3,
      maxId: 4,
      flags: 1 | 2,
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
          recordCount: 2,
          records: cat(a, b),
          offsetMap: [
            [0, a.length],
            [a.length, b.length],
          ],
          sparseIds: [3, 4],
        },
      ],
    });
    const table = openDbc(bytes, { schema });
    table.setValue(1, 'Parent', 12);
    const again = openDbc(table.toBytes(), { schema });
    expect(rowsOf(again)).toEqual([
      { ID: 3, Name: 'a', Parent: 0 },
      { ID: 4, Name: 'bb', Parent: 12 },
    ]);
  });

  it('rebuilds string tables with new strings appended', () => {
    const table = openDbc(sampleWdc('WDC3'), { schema: modernSchema });
    const before = table.toBytes({ rebuild: true });
    table.setValue(1, 'Name', 'Gamma');
    const out = table.toBytes();
    expect(out.length).toBe(before.length + 'Gamma'.length + 1);
    void strings;
    void ROWS;
    void SPARSE_ROWS;
  });
});
