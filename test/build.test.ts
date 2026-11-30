import { describe, expect, it } from 'vitest';
import {
  compareBuilds,
  formatBuild,
  localeCountForBuild,
  parseBuild,
  LOCALES_8,
  LOCALES_16,
} from '../src/index.js';

describe('builds', () => {
  it('parses and formats', () => {
    expect(parseBuild(' 3.3.5.12340 ')).toEqual({ expansion: 3, major: 3, minor: 5, build: 12340 });
    expect(formatBuild(parseBuild('1.12.1.5875'))).toBe('1.12.1.5875');
  });

  it('rejects malformed builds', () => {
    expect(() => parseBuild('3.3.5')).toThrow(expect.objectContaining({ code: 'BAD_INPUT' }));
  });

  it('compares field by field', () => {
    const c = (a: string, b: string) => Math.sign(compareBuilds(parseBuild(a), parseBuild(b)));
    expect(c('3.3.5.12340', '3.3.5.12340')).toBe(0);
    expect(c('3.3.5.12340', '3.3.3.11723')).toBe(1);
    expect(c('2.4.3.8606', '3.0.1.8622')).toBe(-1);
    expect(c('3.10.0.1', '3.9.9.99999')).toBe(1);
  });

  it('knows the locstring size of each era', () => {
    expect(localeCountForBuild('0.5.3.3368')).toBe(8);
    expect(localeCountForBuild('1.12.1.5875')).toBe(8);
    expect(localeCountForBuild('2.1.0.6692')).toBe(16);
    expect(localeCountForBuild(parseBuild('3.3.5.12340'))).toBe(16);
    expect(localeCountForBuild('3.3.5.12341')).toBe(1);
    expect(localeCountForBuild('4.3.4.15595')).toBe(1);
    expect(LOCALES_8).toHaveLength(8);
    expect(LOCALES_16).toHaveLength(16);
    expect(LOCALES_16.slice(0, 8)).toEqual([...LOCALES_8]);
  });
});
