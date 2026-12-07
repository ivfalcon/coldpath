export type DecodeBitsetResult =
  | { readonly ok: true; readonly value: Uint8Array }
  | { readonly ok: false; readonly reason: 'invalid-bitset' };

export interface DecodeBitsetOptions {
  /**
   * When `true`, accepts shorter canonical Base64url bitsets emitted by dynamic
   * environments and zero-pads trailing unset bytes to `ceil(probeCount / 8)`.
   * Defaults to `false` (exact byte length required).
   */
  readonly allowShorter?: boolean;
}

function isValidProbeCount(probeCount: number): boolean {
  return Number.isSafeInteger(probeCount) && probeCount >= 0;
}

function byteLengthFor(probeCount: number): number {
  return Math.ceil(probeCount / 8);
}

/**
 * Allocates a zeroed bitset of `ceil(probeCount / 8)` bytes.
 * Throws `RangeError` if `probeCount` is not a non-negative safe integer.
 */
export function createBitset(probeCount: number): Uint8Array {
  if (!isValidProbeCount(probeCount)) {
    throw new RangeError(
      `probeCount must be a non-negative safe integer, received ${String(probeCount)}`,
    );
  }
  return new Uint8Array(byteLengthFor(probeCount));
}

function isValidProbeId(bitset: Uint8Array, probeId: number): boolean {
  return (
    Number.isInteger(probeId) && probeId >= 0 && probeId < bitset.length * 8
  );
}

/**
 * Marks `probeId` as hit in `bitset`.
 * Out-of-range, negative, fractional, or non-finite IDs are ignored without throwing.
 */
export function recordHit(bitset: Uint8Array, probeId: number): void {
  if (!isValidProbeId(bitset, probeId)) {
    return;
  }
  const byteIndex = probeId >>> 3;
  const current = bitset[byteIndex];
  if (current === undefined) {
    return;
  }
  bitset[byteIndex] = current | (1 << (probeId & 7));
}

/**
 * Returns `true` if `probeId` is marked as hit in `bitset`, or `false` if unset
 * or if `probeId` is out of range, negative, fractional, or non-finite.
 */
export function hasHit(bitset: Uint8Array, probeId: number): boolean {
  if (!isValidProbeId(bitset, probeId)) {
    return false;
  }
  const byteIndex = probeId >>> 3;
  const current = bitset[byteIndex];
  if (current === undefined) {
    return false;
  }
  return (current & (1 << (probeId & 7))) !== 0;
}

/** Encodes `bitset` as an unpadded Base64url string (`-` and `_`, no `=`). */
export function encodeBitset(bitset: Uint8Array): string {
  if (bitset.length === 0) {
    return '';
  }
  let binary = '';
  for (const byte of bitset) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;
const INVALID_BITSET: DecodeBitsetResult = {
  ok: false,
  reason: 'invalid-bitset',
};

/**
 * Decodes an unpadded Base64url bitset for `probeCount` probes.
 * Never throws; returns `{ ok: false, reason: 'invalid-bitset' }` when `probeCount`
 * is invalid, the length or alphabet does not match, trailing Base64url bits are
 * non-canonical, or spare bits past `probeCount` are non-zero.
 */
export function decodeBitset(
  encoded: string,
  probeCount: number,
  options?: DecodeBitsetOptions,
): DecodeBitsetResult {
  if (!isValidProbeCount(probeCount)) {
    return INVALID_BITSET;
  }

  const allowShorter = options?.allowShorter ?? false;
  const expectedBytes = byteLengthFor(probeCount);
  const expectedEncodedLength = Math.ceil((expectedBytes * 4) / 3);
  const hasValidLength = allowShorter
    ? encoded.length <= expectedEncodedLength && encoded.length % 4 !== 1
    : encoded.length === expectedEncodedLength;
  if (!hasValidLength || !BASE64URL_PATTERN.test(encoded)) {
    return INVALID_BITSET;
  }
  if (encoded.length === 0) {
    return { ok: true, value: new Uint8Array(expectedBytes) };
  }

  const standardBase64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standardBase64.padEnd(
    Math.ceil(standardBase64.length / 4) * 4,
    '=',
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  // Reject non-canonical trailing Base64url bits that atob silently ignores.
  if (encodeBitset(bytes) !== encoded) {
    return INVALID_BITSET;
  }

  const usedBitsInLastByte = probeCount & 7;
  if (bytes.length === expectedBytes && usedBitsInLastByte !== 0) {
    const lastByte = bytes[bytes.length - 1];
    if (lastByte === undefined || lastByte >> usedBitsInLastByte !== 0) {
      return INVALID_BITSET;
    }
  }

  if (bytes.length < expectedBytes) {
    const paddedBytes = new Uint8Array(expectedBytes);
    paddedBytes.set(bytes);
    return { ok: true, value: paddedBytes };
  }

  return { ok: true, value: bytes };
}
