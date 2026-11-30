# dbc-ts

Read, edit and write World of Warcraft client database files (`.dbc` and `.db2`) in TypeScript,
with table layouts from [WoWDBDefs](https://github.com/wowdev/WoWDBDefs).

- WDBC (every `.dbc` up to 3.3.5a, and the `.dbc` files of later clients) and WDB2 (Cataclysm
  and Mists of Pandaria `.db2`), read and write.
- Schema driven: layouts come from WoWDBDefs `.dbd` files. Bundled, ready-made layouts for
  1.12.1, 2.4.3, 3.3.5a and 4.3.4, and any `.dbd` text can be loaded at run time, so custom
  server tables and columns work too.
- Lossless: an unchanged file is written back byte for byte, row order is kept, and edits only
  touch the bytes they change. Checked against every DBC file of the 3.3.5a client.
- Pure TypeScript with a synchronous `Uint8Array` API. No DOM or Node built-ins, so the same
  code runs in Node 20+, browsers, workers and Electron. No dependencies.
- Ships ESM, CommonJS and type declarations.

## Install

```sh
npm install @helias32/dbc-ts
```

## Usage

### Open, edit and save a 3.3.5a table

```ts
import { openDbc } from '@helias32/dbc-ts';
import { definitions } from '@helias32/dbc-ts/definitions/3.3.5.12340';

const table = openDbc(bytes, { schema: definitions.Spell });

table.columns; // [{ name: 'ID', type: 'int32', arraySize: 1, isId: true, ... }, ...]
table.rowCount; // 49839

const row = table.findRowById(133);
table.getValue(row, 'SpellIconID'); // 185
table.getValue(row, 'Name_lang'); // { values: ['Fireball', '', ...16 locales], flags: 16712190 }
table.getRow(row); // every column of the row as an object

table.setValue(row, 'ManaCost', 25);
table.setValue(row, 'EffectBasePoints', 13, 0); // one element of an array column
table.setRow(row, { RangeIndex: 4, Name_lang: { values: ['Big fireball'], flags: 0 } });

const copy = table.addRow({ ...table.getRow(row), ID: 90001 }); // appended at the end
table.insertRow(0, { ID: 90002 }); // unset values are 0 or '', IDs default to max + 1
table.deleteRow(copy + 1);

const out = table.toBytes(); // Uint8Array, same format as the input
```

`findSchema(definitions, 'DBFilesClient\\spell.dbc')` finds a table by file name, ignoring case,
folders and the extension.

### Load your own definitions

Servers often add tables or columns. Load a `.dbd` file (WoWDBDefs format) and resolve it for a
build:

```ts
import { openDbc, schemaFromDbd } from '@helias32/dbc-ts';

const schema = schemaFromDbd(dbdText, '3.3.5.12340', { name: 'MyCustomTable' });
const table = openDbc(bytes, { schema });
```

`parseDbd(text)` and `findDbdVersion(dbd, build)` give access to the parsed file and its version
blocks. A `TableSchema` is plain data, so it can also be written by hand or stored as JSON.

Without a schema, a table whose records are all 4-byte fields opens with one `uint32` column per
field (`field_0`, `field_1`, …), so unknown tables can still be viewed and edited.

### Node and the browser

```ts
// Node
import { readFile, writeFile } from 'node:fs/promises';
const table = openDbc(await readFile('Spell.dbc'), { schema: definitions.Spell });
await writeFile('Spell.dbc', table.toBytes());

// Browser
const table = openDbc(new Uint8Array(await file.arrayBuffer()), { schema });
const url = URL.createObjectURL(new Blob([table.toBytes()]));
```

## Values

| Column type                                      | Value                                                       |
| ------------------------------------------------ | ----------------------------------------------------------- |
| `int8` `uint8` `int16` `uint16` `int32` `uint32` | `number`                                                    |
| `int64` `uint64`                                 | `bigint` (a safe integer `number` is accepted when setting) |
| `float`                                          | `number` (stored as 32-bit float)                           |
| `string`                                         | `string`                                                    |
| `locstring`, 1.x to 3.x                          | `{ values: string[], flags: number }`                       |
| `locstring`, 4.x and later                       | `string`                                                    |

Array columns hold an array of `arraySize` values. Signed or unsigned comes from the schema, as
the files do not store it.

A `locstring` in 2.x and 3.x is 16 string offsets (`enUS`, `koKR`, `frFR`, `deDE`, `zhCN`,
`zhTW`, `esES`, `esMX`, `ruRU`, `jaJP`, `ptPT`, `itIT` and 4 unused) plus a flags field: 17 file
fields shown as one column (`LOCALES_16` lists the names). In 1.x it is 8 offsets plus flags
(`LOCALES_8`). Setting `values` with fewer entries than locales fills the rest with `''`.

Setting a value checks its type and range and throws `BAD_VALUE` without changing anything.

## Saving and strings

Records keep their raw bytes and are decoded when read, so columns a schema gets wrong, unknown
bytes and padding survive a save. `toBytes()` writes the format the file was read in.

- `toBytes()` (`strings: 'preserve'`, the default) keeps the original string block as it is and
  appends new strings at its end, reusing any string already in the block. Unchanged records keep
  their offsets, so an unchanged table, or one where values were set to what they already were,
  is written back byte for byte. Strings no longer used stay in the block.
- `toBytes({ strings: 'compact' })` writes a new block with each string in use once, in record
  order after a leading empty string. That is how the Blizzard files are laid out: every 3.3.5a
  DBC file also comes back byte for byte in this mode.

WDB2 files keep their header (table hash, build, timestamp, locale). Files after build 12880 can
hold an ID index with the total string length of each row; it is written back as it was when
nothing changed, and rebuilt from the ID column after an edit.

## Formats

| Format       | Files                                              | Read               | Write |
| ------------ | -------------------------------------------------- | ------------------ | ----- |
| WDBC         | `.dbc`, 0.5.3 to 3.3.5a, and some `.dbc` until 6.x | yes                | yes   |
| WDB2         | `.db2`, 4.x to 6.x                                 | yes                | yes   |
| WDB3 to WDB6 | Legion `.db2`                                      | no                 | no    |
| WDC1 to WDC5 | `.db2` from 7.3.5 on, and modern Classic           | planned, read only | no    |

Other formats throw an `UNSUPPORTED` error. WDB2 files with a copy table are not supported (none
are known: WDB2 always writes it empty).

## Bundled definitions

`@helias32/dbc-ts/definitions/<build>` exports `definitions` (table name to `TableSchema`),
`build` and `source` (the WoWDBDefs commit). They are separate entry points, so an app only loads
the builds it imports.

| Build       | Tables |
| ----------- | ------ |
| 1.12.1.5875 | 158    |
| 2.4.3.8606  | 185    |
| 3.3.5.12340 | 246    |
| 4.3.4.15595 | 331    |

They are generated by `npm run definitions` from a pinned WoWDBDefs commit (see
[`definitions/README.md`](definitions/README.md)); other builds can be added to the script.
Column names for old builds are partly guesses (`verified: false` on a column marks them) and
can differ from the names in AzerothCore or TrinityCore; fixes belong upstream in WoWDBDefs.
The few local corrections, such as reading the 3.3.5a `Spell` bit masks as `uint32`, are listed
with their reasons in [`scripts/definition-overrides.ts`](scripts/definition-overrides.ts).

## API

| Function                                                            | Description                                                       |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `openDbc(bytes, { schema? })`                                       | Opens a WDBC or WDB2 file as a `DbcTable`.                        |
| `readDbcHeader(bytes)`                                              | Header only: format, record and field counts, sizes, WDB2 fields. |
| `schemaFromDbd(dbd, build, { name?, layoutHash? })`                 | Layout of a table for a build, from `.dbd` text or a parsed file. |
| `parseDbd(text)` / `findDbdVersion(dbd, build, layoutHash?)`        | Parse a `.dbd` file and pick its version block.                   |
| `findSchema(schemas, fileName)`                                     | Finds a table by file name, ignoring case, folders and extension. |
| `parseBuild`, `compareBuilds`, `formatBuild`, `localeCountForBuild` | Build helpers.                                                    |

`DbcTable` has `format`, `columns`, `schema`, `rowCount`, `fieldCount`, `recordSize`, `wdb2`,
`idColumn`, `isModified`, and the methods `getColumn`, `getRow`, `getValue`, `setValue`,
`setRow`, `addRow`, `insertRow`, `deleteRow`, `findRowById` and `toBytes`.

### Errors

Every failure throws a `DbcError` with a `code`.

| Code              | Meaning                                                                |
| ----------------- | ---------------------------------------------------------------------- |
| `BAD_MAGIC`       | Not a DBC or DB2 file.                                                 |
| `TRUNCATED`       | The file ends before what its header declares.                         |
| `BAD_HEADER`      | A header field holds an invalid value.                                 |
| `UNSUPPORTED`     | A format or feature this library does not handle yet.                  |
| `SCHEMA_MISMATCH` | The schema's field count or record size does not match the file.       |
| `SCHEMA_REQUIRED` | The file cannot be opened without a schema.                            |
| `NO_DEFINITION`   | The `.dbd` file has no layout for the build.                           |
| `BAD_DBD`         | Malformed `.dbd` text (the message has the line number).               |
| `BAD_STRING`      | A string offset points outside the string block.                       |
| `BAD_VALUE`       | A value of the wrong type or out of range for its column.              |
| `BAD_INPUT`       | An invalid argument: unknown column, row out of range, invalid schema. |

## Development

```sh
npm ci
npm run lint && npm run typecheck && npm run test:coverage && npm run build && npm run smoke
```

Tests need 100% coverage. Committed tests use synthetic data only: game client files are
copyrighted and must never be committed. To test against a real 3.3.5a client, point
`DBC_TS_CLIENT_DBC` at a folder of `.dbc` files (for example the `dbc` folder of an AzerothCore
server):

```sh
DBC_TS_CLIENT_DBC=/path/to/dbc npm test
npm run corpus -- --root /path/to/dbc --build 3.3.5.12340
```

## Credits

- Table definitions: [WoWDBDefs](https://github.com/wowdev/WoWDBDefs) by the WoWDBDefs
  contributors, licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
  The bundled files in [`definitions/`](definitions/) are generated from them and keep that
  license.
- Format logic follows [DBCD](https://github.com/wowdev/DBCD) (MIT) and the
  [wowdev.wiki DBC](https://wowdev.wiki/DBC) and [DB2](https://wowdev.wiki/DB2) pages.

## License

MIT, except the bundled definitions in [`definitions/`](definitions/) (and their builds in
`dist/definitions/`), which are CC BY-SA 4.0: see [definitions/LICENSE.md](definitions/LICENSE.md).
