// Little-endian bit access, as the bitpacked records of WDC1 and later use: bit 0 is the lowest
// bit of the first byte. Bytes past the end read as 0.

/** Reads `count` (0 to 64) bits at bit `at`. Up to 32 bits give a number, more a bigint. */
export function readBits(bytes: Uint8Array, at: number, count: number): number | bigint {
  if (count > 32) {
    const low = readBits(bytes, at, 32) as number;
    const high = readBits(bytes, at + 32, count - 32) as number;
    return (BigInt(high) << 32n) | BigInt(low);
  }
  let value = 0;
  let done = 0;
  while (done < count) {
    const pos = at + done;
    const shift = pos & 7;
    const take = Math.min(8 - shift, count - done);
    const part = ((bytes[pos >> 3] ?? 0) >> shift) & ((1 << take) - 1);
    value += part * 2 ** done;
    done += take;
  }
  return value;
}

/** Sign-extends the low `count` bits of a value read by `readBits`. */
export function signExtend(value: number | bigint, count: number): number | bigint {
  if (typeof value === 'bigint') return BigInt.asIntN(count, value);
  return count === 0 ? 0 : value >= 2 ** (count - 1) ? value - 2 ** count : value;
}

/** Writes the low `count` bits of `value` at bit `at`; the bytes must be large enough. */
export function writeBits(
  bytes: Uint8Array,
  at: number,
  count: number,
  value: number | bigint,
): void {
  let v = BigInt.asUintN(count, BigInt(value));
  let done = 0;
  while (done < count) {
    const pos = at + done;
    const shift = pos & 7;
    const take = Math.min(8 - shift, count - done);
    const mask = (1 << take) - 1;
    const part = Number(v & BigInt(mask));
    bytes[pos >> 3] = (bytes[pos >> 3]! & ~(mask << shift)) | (part << shift);
    v >>= BigInt(take);
    done += take;
  }
}

/** Bits needed to store a non-negative integer (0 needs 0 bits). */
export function unsignedBits(value: number | bigint): number {
  return BigInt(value).toString(2).length - (BigInt(value) === 0n ? 1 : 0);
}

/** Bits needed to store an integer in two's complement. */
export function signedBits(value: number | bigint): number {
  const v = BigInt(value);
  return unsignedBits(v < 0n ? -v - 1n : v) + 1;
}
