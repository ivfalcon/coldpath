import { describe, expect, test } from 'vitest';

import {
  createBitset,
  decodeBitset,
  encodeBitset,
  hasHit,
  recordHit,
} from './bitset.ts';

describe('createBitset()', () => {
  describe('when probeCount is a non-negative safe integer', () => {
    test('should allocate ceil(probeCount / 8) zeroed bytes including zero probes', () => {
      expect(createBitset(0)).toEqual(new Uint8Array(0));
      expect(createBitset(1)).toEqual(new Uint8Array([0]));
      expect(createBitset(8)).toEqual(new Uint8Array([0]));
      expect(createBitset(9)).toEqual(new Uint8Array([0, 0]));
      expect(createBitset(17)).toEqual(new Uint8Array([0, 0, 0]));
    });
  });

  describe('when probeCount is negative, fractional, or non-finite', () => {
    test('should throw a RangeError', () => {
      expect(() => createBitset(-1)).toThrow(RangeError);
      expect(() => createBitset(1.5)).toThrow(RangeError);
      expect(() => createBitset(Number.NaN)).toThrow(RangeError);
      expect(() => createBitset(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    });
  });
});

describe('recordHit() and hasHit()', () => {
  describe('when probeIds are within bounds across byte boundaries', () => {
    test('should mark each probe idempotently without affecting neighbors', () => {
      const bitset = createBitset(17);

      recordHit(bitset, 0);
      recordHit(bitset, 7);
      recordHit(bitset, 8);
      recordHit(bitset, 16);
      recordHit(bitset, 8);

      expect(hasHit(bitset, 0)).toBe(true);
      expect(hasHit(bitset, 1)).toBe(false);
      expect(hasHit(bitset, 6)).toBe(false);
      expect(hasHit(bitset, 7)).toBe(true);
      expect(hasHit(bitset, 8)).toBe(true);
      expect(hasHit(bitset, 9)).toBe(false);
      expect(hasHit(bitset, 15)).toBe(false);
      expect(hasHit(bitset, 16)).toBe(true);
    });
  });

  describe('when probeIds are out of range, negative, fractional, or non-finite', () => {
    test('should ignore writes and report false without mutating the bitset', () => {
      const bitset = createBitset(8);
      const invalidIds = [
        -1,
        8,
        100,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ];

      for (const probeId of invalidIds) {
        recordHit(bitset, probeId);
        expect(hasHit(bitset, probeId)).toBe(false);
      }

      expect(bitset).toEqual(new Uint8Array([0]));
    });
  });
});

describe('encodeBitset()', () => {
  describe('when given arbitrary bitset bytes', () => {
    test('should emit unpadded Base64url using - and _ instead of + and /', () => {
      expect(encodeBitset(new Uint8Array(0))).toBe('');
      expect(encodeBitset(new Uint8Array([0x01]))).toBe('AQ');
      expect(encodeBitset(new Uint8Array([0xfb]))).toBe('-w');
      expect(encodeBitset(new Uint8Array([0xff]))).toBe('_w');
      expect(encodeBitset(new Uint8Array([0xfb, 0xff, 0x01]))).toBe('-_8B');
    });
  });
});

describe('decodeBitset()', () => {
  describe('when the encoded payload is valid', () => {
    test('should round-trip bitsets across 0, 1, 8, 17, and 4,096 probes', () => {
      const cases: ReadonlyArray<{
        readonly probeCount: number;
        readonly hits: readonly number[];
      }> = [
        { probeCount: 0, hits: [] },
        { probeCount: 1, hits: [0] },
        { probeCount: 8, hits: [0, 3, 7] },
        { probeCount: 17, hits: [0, 7, 8, 13, 16] },
        { probeCount: 4096, hits: [0, 1, 255, 256, 1023, 2048, 4095] },
      ];

      for (const { probeCount, hits } of cases) {
        const bitset = createBitset(probeCount);
        for (const probeId of hits) {
          recordHit(bitset, probeId);
        }

        const encoded = encodeBitset(bitset);
        expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);

        const decoded = decodeBitset(encoded, probeCount);
        expect(decoded).toEqual({ ok: true, value: bitset });
        if (decoded.ok) {
          const hitSet = new Set(hits);
          for (let probeId = 0; probeId < probeCount; probeId += 1) {
            expect(hasHit(decoded.value, probeId)).toBe(hitSet.has(probeId));
          }
        }
      }
    });
  });

  describe('when the encoded string is malformed, padded, or contains whitespace', () => {
    test('should return invalid-bitset', () => {
      // Every 2-char input matches expectedEncodedLength for 8 probes so the
      // alphabet/padding/whitespace check is exercised rather than length.
      const malformedTwoCharInputs = ['+w', '/w', 'A!', 'A=', ' A', 'A\n'];

      for (const encoded of malformedTwoCharInputs) {
        expect(decodeBitset(encoded, 8)).toEqual({
          ok: false,
          reason: 'invalid-bitset',
        });
      }

      // 24 probes expect 4 unpadded Base64url chars, so padded 'AQ==' passes
      // the length check and exercises padding rejection directly.
      expect(decodeBitset('AQ==', 24)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
    });
  });

  describe('when the encoded string has non-canonical trailing Base64url bits', () => {
    test('should return invalid-bitset', () => {
      // 'AQ' is canonical for [0x01]; 'AR' sets an unused trailing Base64 bit.
      expect(decodeBitset('AR', 8)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
    });
  });

  describe('when the byte length does not match probeCount or probeCount is invalid', () => {
    test('should return invalid-bitset', () => {
      expect(decodeBitset('', 1)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset('AA', 0)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset('AA', 9)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset('AAA', 8)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset('', -1)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset('AA', Number.NaN)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset('AA', 1.5)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
    });
  });

  describe('when spare trailing bits are non-zero', () => {
    test('should return invalid-bitset', () => {
      const bit1SetFor1Probe = encodeBitset(new Uint8Array([0b0000_0010]));
      const bit3SetFor3Probes = encodeBitset(new Uint8Array([0b0000_1000]));
      const bit9SetFor9Probes = encodeBitset(
        new Uint8Array([0b0000_0000, 0b0000_0010]),
      );

      expect(decodeBitset(bit1SetFor1Probe, 1)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset(bit3SetFor3Probes, 3)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
      expect(decodeBitset(bit9SetFor9Probes, 9)).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
    });
  });

  describe('when all valid bits in the final byte are set and spare bits are zero', () => {
    test('should return the decoded bitset', () => {
      expect(decodeBitset('Bw', 3)).toEqual({
        ok: true,
        value: new Uint8Array([0b0000_0111]),
      });
      expect(decodeBitset('_w', 8)).toEqual({
        ok: true,
        value: new Uint8Array([0xff]),
      });
    });
  });

  describe('when allowShorter is true and fewer bytes were sent than ceil(probeCount / 8)', () => {
    test('should zero-pad trailing unset bytes and preserve recorded hits', () => {
      const partialBitset = createBitset(8);
      recordHit(partialBitset, 0);
      recordHit(partialBitset, 5);
      const partialEncoded = encodeBitset(partialBitset);

      const paddedFromPartial = decodeBitset(partialEncoded, 20, {
        allowShorter: true,
      });
      expect(paddedFromPartial).toEqual({
        ok: true,
        value: new Uint8Array([0b0010_0001, 0, 0]),
      });

      const paddedFromEmpty = decodeBitset('', 17, { allowShorter: true });
      expect(paddedFromEmpty).toEqual({
        ok: true,
        value: new Uint8Array([0, 0, 0]),
      });

      expect(decodeBitset('', 0, { allowShorter: true })).toEqual({
        ok: true,
        value: new Uint8Array(0),
      });
    });
  });

  describe('when allowShorter is true and the encoded payload is malformed or out of bounds', () => {
    test('should still return invalid-bitset', () => {
      const bit9SetFor9Probes = encodeBitset(
        new Uint8Array([0b0000_0000, 0b0000_0010]),
      );
      const twoBytesFor8Probes = encodeBitset(new Uint8Array([0x01, 0x00]));

      // Invalid Base64url length (mod 4 === 1), non-canonical trailing bits ('AR'),
      // invalid alphabet/padding, longer than expected, and spare trailing bits.
      const invalidCases: ReadonlyArray<readonly [string, number]> = [
        ['A', 16],
        ['AR', 16],
        ['+w', 16],
        ['AQ==', 24],
        ['AA', 0],
        [twoBytesFor8Probes, 8],
        [bit9SetFor9Probes, 9],
      ];

      for (const [encoded, probeCount] of invalidCases) {
        expect(
          decodeBitset(encoded, probeCount, { allowShorter: true }),
        ).toEqual({
          ok: false,
          reason: 'invalid-bitset',
        });
      }
    });
  });
});
