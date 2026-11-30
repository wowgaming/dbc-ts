import { describe, expect, it } from 'vitest';
import { readDbcHeader } from '../src/index.js';
import { Bytes } from './build.js';

const code = (c: string) => expect.objectContaining({ code: c });

describe('readDbcHeader', () => {
  it('reads a WDBC header', () => {
    const file = new Bytes().ascii('WDBC').u32(1, 2, 8, 1).u32(7, 9).u8(0).done();
    expect(readDbcHeader(file)).toEqual({
      format: 'WDBC',
      recordCount: 1,
      fieldCount: 2,
      recordSize: 8,
      stringBlockSize: 1,
      dataOffset: 20,
    });
  });

  it('reads a short WDB2 header (build 12880 and before)', () => {
    const file = new Bytes().ascii('WDB2').u32(0, 1, 4, 0, 0xabcd, 12880, 99).done();
    expect(readDbcHeader(file)).toMatchObject({
      format: 'WDB2',
      dataOffset: 32,
      wdb2: { tableHash: 0xabcd, build: 12880, timestamp: 99, extended: false, maxId: 0 },
    });
  });

  it('reads an extended WDB2 header with its ID index', () => {
    const file = new Bytes()
      .ascii('WDB2')
      .u32(0, 1, 4, 0, 1, 15595, 0, 5, 6, 2, 0)
      .u32(0, 0)
      .u16(0, 0)
      .done();
    expect(readDbcHeader(file)).toMatchObject({
      dataOffset: 60,
      wdb2: { extended: true, minId: 5, maxId: 6, locale: 2 },
    });
  });

  it('rejects bad input', () => {
    expect(() => readDbcHeader([] as unknown as Uint8Array)).toThrow(code('BAD_INPUT'));
    expect(() => readDbcHeader(new Uint8Array(2))).toThrow(code('TRUNCATED'));
    expect(() => readDbcHeader(new Bytes().ascii('ABCD').done())).toThrow(code('BAD_MAGIC'));
    expect(() => readDbcHeader(new Bytes().ascii('WDC3').done())).toThrow(code('UNSUPPORTED'));
    expect(() => readDbcHeader(new Bytes().ascii('WDBC').u32(0).done())).toThrow(code('TRUNCATED'));
    expect(() =>
      readDbcHeader(new Bytes().ascii('WDB2').u32(0, 1, 4, 0, 0, 15595, 0).done()),
    ).toThrow(code('TRUNCATED'));
    expect(() =>
      readDbcHeader(new Bytes().ascii('WDB2').u32(0, 1, 4, 0, 0, 15595, 0, 0, 0, 0, 4).done()),
    ).toThrow(code('UNSUPPORTED'));
    expect(() =>
      readDbcHeader(new Bytes().ascii('WDB2').u32(0, 1, 4, 0, 0, 15595, 0, 9, 3, 0, 0).done()),
    ).toThrow(code('BAD_HEADER'));
    expect(() => readDbcHeader(new Bytes().ascii('WDBC').u32(1, 1, 0, 0).done())).toThrow(
      code('BAD_HEADER'),
    );
    expect(() => readDbcHeader(new Bytes().ascii('WDBC').u32(2, 1, 4, 1).u32(0).done())).toThrow(
      code('TRUNCATED'),
    );
  });
});
