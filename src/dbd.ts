// Parser for the WoWDBDefs `.dbd` format, https://github.com/wowdev/WoWDBDefs#dbd-format.
// Follows the reference reader (code/C#/DBDefsLib/DBDReader.cs) except that build ranges compare
// builds in order instead of field by field.
import { compareBuilds, parseBuild, toBuild, type Build } from './build.js';
import { DbcError } from './errors.js';

export type DbdColumnType = 'int' | 'float' | 'string' | 'locstring';

export interface DbdForeignKey {
  table: string;
  column: string;
}

/** A column from the `COLUMNS` block. */
export interface DbdColumn {
  type: DbdColumnType;
  foreignKey?: DbdForeignKey;
  /** `false` when the name ends with `?` in the file: a guess. */
  verified: boolean;
  comment?: string;
  /** Set for the legacy `uint` type, which means an unsigned `int`. */
  unsigned?: boolean;
}

/** A column as laid out in one version block. */
export interface DbdField {
  name: string;
  /** Integer size in bits. */
  size?: 8 | 16 | 32 | 64;
  /** Only meaningful when `size` is set. */
  signed: boolean;
  arrayLength?: number;
  isId: boolean;
  isRelation: boolean;
  isNonInline: boolean;
  comment?: string;
}

export interface DbdBuildRange {
  min: Build;
  max: Build;
}

export interface DbdVersion {
  builds: Build[];
  buildRanges: DbdBuildRange[];
  layoutHashes: string[];
  comment?: string;
  fields: DbdField[];
}

export interface DbdDefinition {
  columns: Record<string, DbdColumn>;
  versions: DbdVersion[];
}

const COLUMN_TYPES = new Set(['int', 'uint', 'float', 'string', 'locstring']);
const COLUMN_RE = /^([a-z]+)(?:<([^:>\s]+)::([^>\s]+)>)?\s+([^\s?/]+)(\?)?\s*(?:\/\/(.*))?$/;
const FIELD_RE = /^(?:\$([^$]*)\$)?([^\s<[/]+)(?:<(u?)(\d+)>)?(?:\[(\d+)\])?\s*(?:\/\/(.*))?$/;

function fail(line: number, message: string): never {
  throw new DbcError('BAD_DBD', `Line ${line}: ${message}`);
}

function parseBuildAt(text: string, line: number): Build {
  try {
    return parseBuild(text);
  } catch {
    return fail(line, `invalid build "${text}"`);
  }
}

/** Parses the text of a `.dbd` file. Throws a `BAD_DBD` error on malformed input. */
export function parseDbd(text: string): DbdDefinition {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== 'COLUMNS') fail(1, 'the file must start with COLUMNS');

  const columns: Record<string, DbdColumn> = Object.create(null);
  let i = 1;
  for (; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line === '') break;
    const m = COLUMN_RE.exec(line);
    if (!m) fail(i + 1, `invalid column definition "${line}"`);
    const [, rawType, fkTable, fkColumn, name, unverified, comment] = m;
    if (!COLUMN_TYPES.has(rawType!)) fail(i + 1, `invalid type "${rawType}"`);
    const column: DbdColumn = {
      type: rawType === 'uint' ? 'int' : (rawType as DbdColumnType),
      verified: !unverified,
    };
    if (rawType === 'uint') column.unsigned = true;
    if (fkTable) column.foreignKey = { table: fkTable, column: fkColumn! };
    if (comment?.trim()) column.comment = comment.trim();
    // The reference reader keeps the first definition of a duplicated name.
    columns[name!] ??= column;
  }

  const versions: DbdVersion[] = [];
  let current: DbdVersion | undefined;
  const flush = (line: number) => {
    if (!current) return;
    if (
      current.builds.length === 0 &&
      current.buildRanges.length === 0 &&
      current.layoutHashes.length === 0
    ) {
      fail(line, 'version block without BUILD or LAYOUT');
    }
    versions.push(current);
    current = undefined;
  };

  for (; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const lineNumber = i + 1;
    if (line === '') {
      flush(lineNumber);
      continue;
    }
    current ??= { builds: [], buildRanges: [], layoutHashes: [], fields: [] };
    if (line.startsWith('LAYOUT')) {
      current.layoutHashes.push(
        ...line
          .slice(6)
          .split(',')
          .map((h) => h.trim().toUpperCase())
          .filter(Boolean),
      );
    } else if (line.startsWith('BUILD')) {
      for (const part of line.slice(5).split(',')) {
        const entry = part.trim();
        if (entry === '') continue;
        if (entry.includes('-')) {
          const [min, max] = entry.split('-');
          current.buildRanges.push({
            min: parseBuildAt(min!, lineNumber),
            max: parseBuildAt(max!, lineNumber),
          });
        } else {
          current.builds.push(parseBuildAt(entry, lineNumber));
        }
      }
    } else if (line.startsWith('COMMENT')) {
      current.comment = line.slice(7).trim();
    } else {
      const m = FIELD_RE.exec(line);
      if (!m) fail(lineNumber, `invalid field "${line}"`);
      const [, annotations, name, unsigned, size, arrayLength, comment] = m;
      const column = columns[name!];
      if (!column) fail(lineNumber, `"${name}" is not in COLUMNS`);
      const flags = new Set((annotations ?? '').split(',').map((a) => a.trim()));
      const field: DbdField = {
        name: name!,
        signed: !unsigned && !column.unsigned,
        isId: flags.has('id'),
        isRelation: flags.has('relation'),
        isNonInline: flags.has('noninline'),
      };
      if (size) {
        const bits = Number(size);
        if (bits !== 8 && bits !== 16 && bits !== 32 && bits !== 64) {
          fail(lineNumber, `invalid size ${size}`);
        }
        field.size = bits;
      }
      if (arrayLength) field.arrayLength = Number(arrayLength);
      if (comment?.trim()) field.comment = comment.trim();
      current.fields.push(field);
    }
  }
  flush(lines.length);

  return { columns, versions };
}

function inRange(build: Build, range: DbdBuildRange): boolean {
  return compareBuilds(build, range.min) >= 0 && compareBuilds(build, range.max) <= 0;
}

/**
 * Finds the version block for a build, or for a layout hash (WDB5 and later files carry one).
 * Exact builds win over ranges; returns `undefined` when nothing matches.
 */
export function findDbdVersion(
  definition: DbdDefinition,
  build: Build | string,
  layoutHash?: string,
): DbdVersion | undefined {
  const b = toBuild(build);
  const hash = layoutHash?.toUpperCase();
  return (
    (hash ? definition.versions.find((v) => v.layoutHashes.includes(hash)) : undefined) ??
    definition.versions.find((v) => v.builds.some((x) => compareBuilds(x, b) === 0)) ??
    definition.versions.find((v) => v.buildRanges.some((r) => inRange(b, r)))
  );
}
