// Builds DBC and DB2 files byte by byte, independently of the library's writer.
export class Bytes {
  private readonly parts: number[] = [];

  u8(...values: number[]): this {
    for (const v of values) this.parts.push(v & 0xff);
    return this;
  }

  u16(...values: number[]): this {
    for (const v of values) this.u8(v, v >>> 8);
    return this;
  }

  u32(...values: number[]): this {
    for (const v of values) this.u8(v, v >>> 8, v >>> 16, v >>> 24);
    return this;
  }

  f32(value: number): this {
    const dv = new DataView(new ArrayBuffer(4));
    dv.setFloat32(0, value, true);
    return this.u8(...new Uint8Array(dv.buffer));
  }

  u64(value: bigint): this {
    return this.u32(Number(value & 0xffffffffn), Number(value >> 32n));
  }

  ascii(text: string): this {
    return this.u8(...[...text].map((c) => c.charCodeAt(0)));
  }

  bytes(data: Uint8Array): this {
    return this.u8(...data);
  }

  get length(): number {
    return this.parts.length;
  }

  done(): Uint8Array {
    return new Uint8Array(this.parts);
  }
}

/** A string block: a leading NUL, then each string NUL-terminated. Returns offsets too. */
export function stringBlock(...strings: string[]): { block: Uint8Array; offsets: number[] } {
  const enc = new TextEncoder();
  const parts: number[] = [0];
  const offsets: number[] = [];
  for (const s of strings) {
    offsets.push(parts.length);
    parts.push(...enc.encode(s), 0);
  }
  return { block: new Uint8Array(parts), offsets };
}

export function wdbc(
  fieldCount: number,
  recordSize: number,
  records: Uint8Array[],
  strings: Uint8Array,
): Uint8Array {
  const b = new Bytes().ascii('WDBC').u32(records.length, fieldCount, recordSize, strings.length);
  for (const r of records) b.bytes(r);
  return b.bytes(strings).done();
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
