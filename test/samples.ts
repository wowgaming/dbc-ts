// Sample tables in every WDB3+ format, built with the assembler in db2.ts. Each holds the same
// rows so the tests can compare formats.
import { schemaFromDbd, type TableSchema } from '../src/index.js';
import {
  cat,
  COMMON,
  cstr,
  IMMEDIATE,
  NONE,
  oldFile,
  packBits,
  PALLET,
  PALLET_ARRAY,
  SIGNED,
  strings,
  wdb6Common,
  wdc1File,
  wdcFile,
  type WdcSpec,
} from './db2.js';

export function f32(value: number): number {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, value, true);
  return dv.getUint32(0, true);
}

/** The rows every sample holds, as `getRow` returns them. */
export const ROWS = [
  {
    ID: 10,
    Name: 'Alpha',
    Label_lang: 'A',
    Level: 40,
    Faction: -3,
    Scale: 1.5,
    Flags: 7,
    Spells: [100, 200],
    ParentID: 5,
  },
  {
    ID: 11,
    Name: 'Beta',
    Label_lang: '',
    Level: 63,
    Faction: 15,
    Scale: 2,
    Flags: 9,
    Spells: [300, 400],
    ParentID: 0,
  },
  {
    ID: 12,
    Name: 'Alpha',
    Label_lang: 'C',
    Level: 0,
    Faction: -16,
    Scale: 1.5,
    Flags: 7,
    Spells: [100, 200],
    ParentID: 6,
  },
];
/** A copy of row 10 with ID 20, after the records. */
export const COPY = { ...ROWS[0]!, ID: 20 };

export const MODERN_DBD = `COLUMNS
int ID
string Name
locstring Label_lang
int Level
int Faction
float Scale
int Flags
int Spells
int<Parent::ID> ParentID

LAYOUT 11223344
BUILD 8.3.7.35662
$noninline,id$ID<32>
Name
Label_lang
Level<u8>
Faction<16>
Scale
Flags<32>
Spells<32>[2]
$noninline,relation$ParentID<32>

LAYOUT 55667788
BUILD 7.2.0.23826
$noninline,id$ID<32>
Name
Label_lang
Level<u8>
Faction<16>
Scale
Flags<32>
Spells<32>[2]
$noninline,relation$ParentID<32>

LAYOUT 99AABBCC
BUILD 7.3.0.24473
$noninline,id$ID<32>
Name
Label_lang
Level<u8>
Faction<16>
Scale
Spells<32>[2]
Flags<32>
$noninline,relation$ParentID<32>

BUILD 7.0.1.20810
$noninline,id$ID<32>
Name
Label_lang
Level<u8>
Faction<16>
Scale
Flags<32>
Spells<32>[2]

BUILD 7.0.1.20740
$id$ID<32>
Name
Label_lang
Level<u8>
Faction<16>
Scale
Flags<32>
Spells<32>[2]
`;

export const modernSchema: TableSchema = schemaFromDbd(MODERN_DBD, '8.3.7.35662', {
  name: 'Sample',
});
export const wdb6Schema: TableSchema = schemaFromDbd(MODERN_DBD, '7.3.0.24473');
export const wdbSchema: TableSchema = schemaFromDbd(MODERN_DBD, '7.0.1.20740', { name: 'Sample' });
export const wdbIdListSchema: TableSchema = schemaFromDbd(MODERN_DBD, '7.0.1.20810');

// Bit layout of the WDC records: Name 0-31, Label 32-63, Level 64-69 (immediate),
// Faction 70-74 (signed immediate), Scale 75-76 (pallet index), Flags common (0 bits),
// Spells 77 (pallet array index). 78 bits in 10 bytes.
const RECORD_SIZE = 10;
const COLUMNS = [
  { recordOffset: 0, size: 32, compression: NONE },
  { recordOffset: 32, size: 32, compression: NONE },
  { recordOffset: 64, size: 6, compression: IMMEDIATE, a: 0, b: 6 },
  { recordOffset: 70, size: 5, compression: SIGNED, a: 6, b: 5 },
  { recordOffset: 75, size: 2, compression: PALLET, additionalDataSize: 12, a: 11, b: 2 },
  { recordOffset: 77, size: 0, compression: COMMON, additionalDataSize: 8, a: 7 },
  {
    recordOffset: 77,
    size: 1,
    compression: PALLET_ARRAY,
    additionalDataSize: 16,
    a: 13,
    b: 1,
    c: 2,
  },
];
const META: [number, number][] = [
  [0, 0],
  [0, 4],
  [24, 8],
  [16, 8],
  [0, 8],
  [0, 8],
  [0, 8],
];
// Scale pallet (with an unused 9.0), then the Spells pallet of pairs.
const SCALE_PALLET = [f32(1.5), f32(2), f32(9)];
const SPELL_PALLET = [100, 200, 300, 400];

/**
 * Packs the three sample rows as WDC records. `stringOffset(text, row, fieldByte)` gives the
 * value to store for a string.
 */
function wdcRecords(stringOffset: (text: string, row: number, fieldByte: number) => number) {
  return cat(
    ...ROWS.map((r, i) =>
      packBits(
        [
          [stringOffset(r.Name, i, 0), 32],
          [stringOffset(r.Label_lang, i, 4), 32],
          [r.Level, 6],
          [r.Faction, 5],
          [r.Scale === 1.5 ? 0 : 1, 2],
          [r.Spells[0] === 100 ? 0 : 1, 1],
        ],
        RECORD_SIZE,
      ),
    ),
  );
}

export interface SampleOptions {
  /** Add an encrypted section of two records whose data is missing (WDC3+). */
  encrypted?: boolean;
  /** Give the encrypted section its data, as a decrypting extractor would. */
  decrypted?: boolean;
}

/** WDC2 to WDC5: strings are offsets relative to the field. */
export function sampleWdc(format: WdcSpec['format'], options: SampleOptions = {}): Uint8Array {
  const table = strings('Alpha', 'Beta', 'A', 'C');
  const extra = options.encrypted ? 2 : 0;
  const total = 3 + extra;
  // WDC3+ store 0 for an empty string, WDC2 an offset to one.
  const wdc2 = format === 'WDC2' || format === 'CLS1';
  const records = wdcRecords((text, row, fieldByte) =>
    text === '' && !wdc2
      ? 0
      : table.at[text]! + total * RECORD_SIZE - (row * RECORD_SIZE + fieldByte),
  );
  const sections: WdcSpec['sections'] = [
    {
      recordCount: 3,
      records,
      strings: table.block,
      ids: [10, 11, 12],
      copies: [[20, 10]],
      relations: [
        [5, 0],
        [6, 2],
      ],
    },
  ];
  if (options.encrypted) {
    sections.push(
      options.decrypted
        ? {
            tactKey: 0xfedcba9876543210n,
            recordCount: 2,
            records: cat(
              packBits(
                [
                  [0, 32],
                  [0, 32],
                  [1, 6],
                  [0, 5],
                  [1, 2],
                  [1, 1],
                ],
                RECORD_SIZE,
              ),
              packBits(
                [
                  [0, 32],
                  [0, 32],
                  [2, 6],
                  [0, 5],
                  [0, 2],
                  [0, 1],
                ],
                RECORD_SIZE,
              ),
            ),
            ids: [50, 51],
          }
        : {
            tactKey: 0xfedcba9876543210n,
            recordCount: 2,
            records: new Uint8Array(2 * RECORD_SIZE),
            ids: [0, 0],
          },
    );
  }
  return wdcFile({
    format,
    fieldCount: 7,
    recordSize: RECORD_SIZE,
    layoutHash: 0x11223344,
    tableHash: 0xabcdef01,
    minId: 10,
    maxId: options.encrypted ? 51 : 20,
    locale: 2,
    flags: 0x4,
    packedDataOffset: 8,
    lookupColumnCount: 1,
    meta: META,
    columns: COLUMNS,
    pallets: [...SCALE_PALLET, ...SPELL_PALLET],
    commons: [[11, 9]],
    encryptedIds: options.encrypted && (format === 'WDC4' || format === 'WDC5') ? [[50, 51]] : [],
    schemaString: 'WowStatic_Patch_10_2_5',
    reversedMagic: true,
    sections,
  });
}

/** WDC1: one block, string offsets into the string table. */
export function sampleWdc1(): Uint8Array {
  const table = strings('Alpha', 'Beta', 'A', 'C');
  return wdc1File({
    recordCount: 3,
    fieldCount: 7,
    recordSize: RECORD_SIZE,
    layoutHash: 0x11223344,
    minId: 10,
    maxId: 20,
    flags: 0x4,
    packedDataOffset: 8,
    meta: META,
    // WDC1 has no signed compression type: flag 1 of an immediate value marks it signed.
    columns: COLUMNS.map((c) =>
      c.compression === SIGNED ? { ...c, compression: IMMEDIATE, c: 1 } : c,
    ),
    records: wdcRecords((text) => table.at[text]!),
    strings: table.block,
    ids: [10, 11, 12],
    copies: [[20, 10]],
    pallets: [...SCALE_PALLET, ...SPELL_PALLET],
    commons: [[11, 9]],
    relations: [
      [5, 0],
      [6, 2],
    ],
  });
}

// WDB5 and WDB6 records: Name, Label (4 bytes), Level (1 byte), Faction (2), Scale (4),
// Flags (4, WDB5) and Spells (2 x 4). WDB6 keeps Flags in the common data only.
function wdbRecord(r: (typeof ROWS)[number], at: Record<string, number>, flags: boolean) {
  const fields: [number, number][] = [
    [at[r.Name]!, 32],
    [at[r.Label_lang]!, 32],
    [r.Level, 8],
    [r.Faction, 16],
    [f32(r.Scale), 32],
  ];
  if (flags) fields.push([r.Flags, 32]);
  fields.push([r.Spells[0]!, 32], [r.Spells[1]!, 32]);
  return packBits(fields, flags ? 27 : 23);
}

export function sampleWdb(format: 'WDB5' | 'WDB6'): Uint8Array {
  const table = strings('Alpha', 'Beta', 'A', 'C');
  const wdb6 = format === 'WDB6';
  const meta: [number, number][] = [
    [0, 0],
    [0, 4],
    [24, 8],
    [16, 9],
    [0, 11],
  ];
  if (!wdb6) meta.push([0, 15]);
  meta.push([0, wdb6 ? 15 : 19]);
  return oldFile({
    format,
    recordCount: 3,
    fieldCount: meta.length,
    recordSize: wdb6 ? 23 : 27,
    layoutHash: wdb6 ? 0x99aabbcc : 0x55667788,
    minId: 10,
    maxId: 20,
    flags: 0x4 | 0x2,
    totalFieldCount: 7,
    meta,
    records: cat(...ROWS.map((r) => wdbRecord(r, table.at, !wdb6))),
    strings: table.block,
    foreignKeys: Array.from({ length: 11 }, (_, i) => ({ 0: 5, 2: 6, 10: 5 })[i] ?? 0),
    ids: [10, 11, 12],
    copies: [[20, 10]],
    // Field 6 (Flags) lives in the common data only; the others have no entries.
    common: wdb6
      ? wdb6Common([
          [0, []],
          [0, []],
          [2, []],
          [1, []],
          [3, []],
          [4, []],
          [
            4,
            [
              [10, 7],
              [11, 9],
              [12, 7],
            ],
          ],
        ])
      : undefined,
  });
}

/**
 * WDB3 and WDB4: field sizes come from the schema. The IDs are in an ID list, or with
 * `inlineId` in the first field.
 */
export function sampleWdb34(format: 'WDB3' | 'WDB4', inlineId = false): Uint8Array {
  const table = strings('Alpha', 'Beta', 'A', 'C');
  const records = cat(
    ...ROWS.map((r) =>
      inlineId
        ? cat(packBits([[r.ID, 32]]), wdbRecord(r, table.at, true))
        : wdbRecord(r, table.at, true),
    ),
  );
  return oldFile({
    format,
    recordCount: 3,
    fieldCount: inlineId ? 9 : 8,
    recordSize: inlineId ? 31 : 27,
    build: 20740,
    timestamp: 1234,
    minId: 10,
    maxId: 20,
    flags: inlineId ? 0 : 0x4,
    records,
    strings: table.block,
    ids: inlineId ? undefined : [10, 11, 12],
    copies: [[20, 10]],
  });
}

/**
 * A sparse table (offset map, inline strings) in the format given: records hold ID, Name and
 * Level. Row 12 shares row 10's record in the formats before WDC3.
 */
export const SPARSE_DBD = `COLUMNS
int ID
string Name
int Level

LAYOUT 0000BEEF
BUILD 8.3.7.35662
$id$ID<32>
Name
Level<16>

BUILD 7.0.1.20740
$id$ID<32>
Name
Level<16>
`;
export const sparseSchema = schemaFromDbd(SPARSE_DBD, '8.3.7.35662');
export const sparseWdbSchema = schemaFromDbd(SPARSE_DBD, '7.0.1.20740');

export const SPARSE_ROWS = [
  { ID: 10, Name: 'Sword', Level: 5 },
  { ID: 11, Name: 'Shield of the long name', Level: 300 },
];

/** Sparse tables as the clients ship them: a non-inline ID from the ID list, no copy rows. */
export const SPARSE_ID_LIST_DBD = `COLUMNS
int ID
string Name
int Level

LAYOUT 0000CAFE
BUILD 8.3.7.35662
$noninline,id$ID<32>
Name
Level<16>

BUILD 7.0.1.20740
$noninline,id$ID<32>
Name
Level<16>
`;
export const sparseIdListSchema = schemaFromDbd(SPARSE_ID_LIST_DBD, '8.3.7.35662');
export const sparseIdListWdbSchema = schemaFromDbd(SPARSE_ID_LIST_DBD, '7.0.1.20740');

export function sampleSparseIdList(format: string): Uint8Array {
  const records = SPARSE_ROWS.map((r) => cat(cstr(r.Name), packBits([[r.Level, 16]])));
  const all = cat(...records);
  const map: [number, number][] = [
    [0, records[0]!.length],
    [records[0]!.length, records[1]!.length],
  ];
  const ids = SPARSE_ROWS.map((r) => r.ID);
  const meta: [number, number][] = [
    [0, 0],
    [16, 4],
  ];
  const columns = [
    { recordOffset: 0, size: 32, compression: NONE },
    { recordOffset: 32, size: 16, compression: NONE },
  ];
  const common = { fieldCount: 2, recordSize: 0, minId: 10, maxId: 11, flags: 0x1 | 0x4 };
  if (format === 'WDB3' || format === 'WDB4' || format === 'WDB5' || format === 'WDB6') {
    return oldFile({
      format,
      ...common,
      recordCount: 2,
      tableHash: format === 'WDB3' ? 2442913102 : 0,
      layoutHash: 0xcafe,
      meta: format === 'WDB3' || format === 'WDB4' ? undefined : meta,
      records: all,
      offsetMap: map,
      ids,
    });
  }
  if (format === 'WDC1') {
    return wdc1File({
      ...common,
      recordCount: 2,
      layoutHash: 0xcafe,
      meta,
      columns,
      records: all,
      offsetMap: map,
      ids,
    });
  }
  const wdc2 = format === 'WDC2' || format === 'CLS1';
  return wdcFile({
    format: format as WdcSpec['format'],
    ...common,
    layoutHash: 0xcafe,
    meta,
    columns,
    sections: [
      wdc2
        ? { recordCount: 2, records: all, offsetMap: map, ids }
        : { recordCount: 2, records: all, offsetMap: map, ids, sparseIds: ids },
    ],
  });
}

function sparseRecord(r: (typeof SPARSE_ROWS)[number]): Uint8Array {
  return cat(packBits([[r.ID, 32]]), cstr(r.Name), packBits([[r.Level, 16]]));
}

/**
 * Edge case, not how clients lay out sparse tables: the ID inside the record, and a row (12) that
 * copies another. Real sparse tables are `sampleSparseIdList`.
 */
export function sampleSparse(format: string): Uint8Array {
  const a = sparseRecord(SPARSE_ROWS[0]!);
  const b = sparseRecord(SPARSE_ROWS[1]!);
  const records = cat(a, b);
  // IDs 10 to 12: 12 shares the record of 10.
  const map: [number, number][] = [
    [0, a.length],
    [a.length, b.length],
    [0, a.length],
  ];
  const meta: [number, number][] = [
    [0, 0],
    [0, 4],
    [16, 8],
  ];
  const columns = [
    { recordOffset: 0, size: 32, compression: NONE },
    { recordOffset: 32, size: 32, compression: NONE },
    { recordOffset: 64, size: 16, compression: NONE },
  ];
  if (format === 'WDB3' || format === 'WDB4' || format === 'WDB5' || format === 'WDB6') {
    return oldFile({
      format,
      recordCount: 2,
      fieldCount: 3,
      recordSize: 0,
      tableHash: format === 'WDB3' ? 2442913102 : 0,
      layoutHash: 0xbeef,
      minId: 10,
      maxId: 12,
      flags: 0x1,
      meta: format === 'WDB3' || format === 'WDB4' ? undefined : meta,
      records,
      offsetMap: map,
    });
  }
  if (format === 'WDC1') {
    return wdc1File({
      recordCount: 2,
      fieldCount: 3,
      recordSize: 0,
      layoutHash: 0xbeef,
      minId: 10,
      maxId: 12,
      flags: 0x1,
      meta,
      columns,
      records,
      offsetMap: map,
    });
  }
  const wdc2 = format === 'WDC2' || format === 'CLS1';
  return wdcFile({
    format: format as WdcSpec['format'],
    fieldCount: 3,
    recordSize: 0,
    layoutHash: 0xbeef,
    minId: 10,
    maxId: 12,
    flags: 0x1,
    meta,
    columns,
    sections: [
      wdc2
        ? { recordCount: 2, records, offsetMap: map }
        : {
            recordCount: 2,
            records,
            offsetMap: [
              [0, a.length],
              [a.length, b.length],
            ],
            sparseIds: [10, 11],
            copies: [[12, 10]],
          },
    ],
  });
}

/** 64-bit values, a 40-bit signed immediate, a float, arrays of numbers and of strings. */
export const WIDE_DBD = `COLUMNS
int ID
int Big
int Wide
float Ratio
int Rank
int Ids
string Names

LAYOUT 0000ABCD
BUILD 9.0.1.1
$noninline,id$ID<32>
Big<u64>
Wide<64>
Ratio
Rank<8>
Ids<16>[3]
Names[2]
`;
export const wideSchema = schemaFromDbd(WIDE_DBD, '9.0.1.1', { layoutHash: '0000ABCD' });

export const WIDE_ROWS = [
  {
    ID: 1,
    Big: 2n ** 64n - 1n,
    Wide: -(2n ** 39n),
    Ratio: 0.25,
    Rank: -128,
    Ids: [1, 2, -1],
    Names: ['x', 'yy'],
  },
  { ID: 2, Big: 5n, Wide: 7n, Ratio: -1, Rank: 127, Ids: [0, 0, 0], Names: ['', 'x'] },
];

export function sampleWide(): Uint8Array {
  const table = strings('x', 'yy');
  // Big 64 bits, Wide 40 (signed immediate), Ratio 32, Rank 8 (signed), Ids 3 x 16 and
  // Names 2 x 32 at byte 24: 32 bytes.
  const RS = 32;
  const record = (r: (typeof WIDE_ROWS)[number], row: number) =>
    packBits(
      [
        [r.Big, 64],
        [r.Wide, 40],
        [f32(r.Ratio), 32],
        [r.Rank, 8],
        ...r.Ids.map((v): [number, number] => [v, 16]),
        ...r.Names.map((n, e): [number, number] => [
          n === '' ? 0 : table.at[n]! + 2 * RS - (row * RS + 24 + e * 4),
          32,
        ]),
      ],
      RS,
    );
  return wdcFile({
    format: 'WDC3',
    fieldCount: 6,
    recordSize: RS,
    layoutHash: 0xabcd,
    minId: 1,
    maxId: 2,
    flags: 4,
    meta: [
      [-32, 0],
      [0, 8],
      [0, 13],
      [0, 17],
      [16, 18],
      [0, 24],
    ],
    columns: [
      { recordOffset: 0, size: 64, compression: NONE },
      { recordOffset: 64, size: 40, compression: SIGNED, b: 40 },
      { recordOffset: 104, size: 32, compression: NONE },
      { recordOffset: 136, size: 8, compression: SIGNED, b: 8 },
      { recordOffset: 144, size: 48, compression: NONE },
      { recordOffset: 192, size: 64, compression: NONE },
    ],
    sections: [
      {
        recordCount: 2,
        records: cat(record(WIDE_ROWS[0]!, 0), record(WIDE_ROWS[1]!, 1)),
        strings: table.block,
        ids: [1, 2],
      },
    ],
  });
}
