# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- 3.3.5a `Spell` bit masks (`Attributes*`, `ShapeshiftMask`, `SpellClassMask`, the interrupt and
  proc flags and the rest listed in `scripts/definition-overrides.ts`) are `uint32`, so a mask
  with bit 31 set reads as a positive number, as in AzerothCore and TrinityCore.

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
