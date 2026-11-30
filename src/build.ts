import { DbcError } from './errors.js';

/** A client build such as `3.3.5.12340`. */
export interface Build {
  expansion: number;
  major: number;
  minor: number;
  build: number;
}

export function parseBuild(text: string): Build {
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!match) throw new DbcError('BAD_INPUT', `Invalid build "${text}", expected e.g. 3.3.5.12340`);
  return {
    expansion: Number(match[1]),
    major: Number(match[2]),
    minor: Number(match[3]),
    build: Number(match[4]),
  };
}

export function formatBuild(build: Build): string {
  return `${build.expansion}.${build.major}.${build.minor}.${build.build}`;
}

export function compareBuilds(a: Build, b: Build): number {
  return a.expansion - b.expansion || a.major - b.major || a.minor - b.minor || a.build - b.build;
}

export function toBuild(build: Build | string): Build {
  return typeof build === 'string' ? parseBuild(build) : build;
}

/**
 * How many string offsets a `locstring` takes in this build, not counting the flags field that
 * follows them when there is more than one. Same rule as DBCD: 8 locales up to 1.12, 16 from
 * 2.0 (build 6692) to 3.3.5 (build 12340), and a single string from 4.0 on.
 */
export function localeCountForBuild(build: Build | string): number {
  const b = toBuild(build);
  if (b.expansion >= 4 || b.build > 12340) return 1;
  if (b.build >= 6692) return 16;
  return 8;
}

/** Locale names of the 16 `locstring` slots used by 2.x and 3.x clients, in file order. */
export const LOCALES_16 = [
  'enUS',
  'koKR',
  'frFR',
  'deDE',
  'zhCN',
  'zhTW',
  'esES',
  'esMX',
  'ruRU',
  'jaJP',
  'ptPT',
  'itIT',
  'unknown12',
  'unknown13',
  'unknown14',
  'unknown15',
] as const;

/** Locale names of the 8 `locstring` slots used by 0.x and 1.x clients, in file order. */
export const LOCALES_8 = ['enUS', 'koKR', 'frFR', 'deDE', 'zhCN', 'zhTW', 'esES', 'esMX'] as const;
