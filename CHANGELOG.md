# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Read and write every DB2 format after WDB2: WDB3, WDB4, WDB5, WDB6, WDC1, WDC2 (and CLS1),
  WDC3, WDC4 and WDC5, with sparse tables, copy tables, ID lists, relationship maps, compressed
  columns (bitpacked, signed, common, pallet, pallet array) and sections.
- Encrypted sections whose records are missing are skipped, listed in `table.db2.sections` and
  written back zero-filled.
- `table.db2` with the header of WDB3 and later files.
- Bundled layouts for 5.4.8, 6.2.4, 7.3.5, 8.3.7, 9.2.7, 10.2.7, 11.2.7, 12.1.7 and Classic 1.15.8,
  2.5.5, 3.4.5, 4.4.2 and 5.5.4, with layout hashes; `findSchemaByLayoutHash`, and the
  `definitions` and `fileName` options of `openDbc` to pick a layout.
- `nonInline` columns and `layoutHashes` in `TableSchema`; `packSchemas` and `unpackSchemas`.
- `DBC_TS_CLIENT_DB2` and `DBC_TS_CLIENT_BUILD` to test a folder of real client files.
- WDB6 common data fields that the schema leaves out open as `field_<n>` columns, and non-inline
  columns of tables without relationship data read from the common data.

### Changed

- `schemaFromDbd` keeps non-inline columns; WDBC and WDB2 tables leave them out.
- WDB3 and later files no longer throw `UNSUPPORTED`.
- The bundled definitions are stored in a compact form and import the package to expand it.

### Fixed

- 3.3.5a `Spell` bit masks (`Attributes*`, `ShapeshiftMask`, `SpellClassMask`, the interrupt and
  proc flags and the rest listed in `scripts/definition-overrides.ts`) are `uint32`, so a mask
  with bit 31 set reads as a positive number, as in AzerothCore and TrinityCore.
- More 3.3.5a columns are `uint32`: `Spell.EffectItemType`, the race and class masks of
  `SkillRaceClassInfo` and `TalentTab`, `Talent.CategoryMask`, `TotemCategory.TotemCategoryMask`,
  `Vehicle.Flags`, `HelmetGeosetVisData.HideGeoset`, the ARGB colours of `LightIntBand` and
  `ParticleColor` and the MD5 words of `BannedAddons`. The `VehicleSeat` flags, which WoWDBDefs
  reads as floats and names `Field_3_3_5_12213_001` and `Field_3_3_5_12213_043`, are `uint32` too.
- 4.3.4 gets the same corrections in the tables it shares with 3.3.5 (`TalentTab` has only
  `ClassMask`, and the `Spell` masks moved to other tables), plus the masks of the tables
  that Cataclysm split out of `Spell` (`SpellInterrupts`, `SpellShapeshift`, `SpellClassOptions`,
  `SpellEffect` and the rest), `Spell.AttributesEx*` up to `AttributesExJ`, `AreaTable.Flags`,
  `VehicleSeat.Flags` and `FlagsB`, the `JournalEncounter*` difficulty and faction masks, the
  `SpellFlyout` race and class masks and the colours of `ItemNameDescription`, `UnitPowerBar`
  and `SpellActivationOverlay`.

## [0.1.0]

### Added

- Read and write WDBC (`.dbc`) and WDB2 (`.db2`) files: typed values, 8/16/32/64-bit signed and
  unsigned integers, floats, strings, localized strings as one column, arrays.
- Get, set, add, insert and delete records, keeping the row order; find rows by ID.
- Unchanged files are written back byte for byte; new strings are appended to the original
  string block, or the block can be rebuilt with `strings: 'compact'`.
- WoWDBDefs `.dbd` parser and build selection, and bundled table layouts for 1.12.1, 2.4.3,
  3.3.5a and 4.3.4 generated from a pinned WoWDBDefs commit.
- `DbcError` with a `code` for every failure.

[Unreleased]: https://github.com/wowgaming/dbc-ts/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/wowgaming/dbc-ts/releases/tag/v0.1.0
