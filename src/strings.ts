import { DbcError } from './errors.js';

interface TextCodecs {
  TextDecoder: new (label: string) => { decode(bytes: Uint8Array): string };
  TextEncoder: new () => { encode(text: string): Uint8Array };
}

// Typed through globalThis so the build needs neither the DOM nor the Node type library.
const codecs = globalThis as unknown as TextCodecs;
const decoder = new codecs.TextDecoder('utf-8');
const encoder = new codecs.TextEncoder();

export function decodeUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

export function encodeUtf8(text: string): Uint8Array {
  return encoder.encode(text);
}

/**
 * A string block. The original block is kept as it is and new strings are appended after it, so
 * unchanged records keep their offsets and an unchanged file is written back byte for byte.
 * Equal strings share one offset.
 */
export class StringPool {
  private readonly original: Uint8Array;
  private readonly appended: Uint8Array[] = [];
  private size: number;
  private readonly decoded = new Map<number, string>();
  private offsets: Map<string, number> | undefined;

  constructor(block: Uint8Array) {
    this.original = block;
    this.size = block.length;
  }

  read(offset: number): string {
    const cached = this.decoded.get(offset);
    if (cached !== undefined) return cached;
    if (offset >= this.original.length) {
      throw new DbcError(
        'BAD_STRING',
        `String offset ${offset} is outside the string block (${this.size} bytes)`,
      );
    }
    let end = this.original.indexOf(0, offset);
    if (end < 0) end = this.original.length;
    const text = decoder.decode(this.original.subarray(offset, end));
    this.decoded.set(offset, text);
    return text;
  }

  /** The offset of `text`, appending it when the block does not hold it yet. */
  intern(text: string): number {
    const offsets = (this.offsets ??= this.indexOriginal());
    const known = offsets.get(text);
    if (known !== undefined) return known;
    const bytes = encodeUtf8(text);
    const entry = new Uint8Array(bytes.length + 1);
    entry.set(bytes);
    const offset = this.size;
    this.appended.push(entry);
    this.size += entry.length;
    offsets.set(text, offset);
    this.decoded.set(offset, text);
    return offset;
  }

  bytes(): Uint8Array {
    if (this.appended.length === 0) return this.original;
    const out = new Uint8Array(this.size);
    out.set(this.original);
    let at = this.original.length;
    for (const entry of this.appended) {
      out.set(entry, at);
      at += entry.length;
    }
    return out;
  }

  // Maps each string that starts the block or follows a NUL to its first offset. A string that
  // runs to the end of the block without a NUL is left out: reusing it would need a terminator.
  private indexOriginal(): Map<string, number> {
    const offsets = new Map<string, number>();
    const block = this.original;
    let start = 0;
    while (start < block.length) {
      const end = block.indexOf(0, start);
      if (end < 0) break;
      const text = this.read(start);
      if (!offsets.has(text)) offsets.set(text, start);
      start = end + 1;
    }
    return offsets;
  }
}
