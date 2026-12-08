import type { Manifest, Probe } from 'coldpath';
import { createBitset, encodeBitset, recordHit } from 'coldpath/bitset';
import { describe, expect, test } from 'vitest';

import { decodeCoverage } from './coverage.ts';

function createProbeFixture(probeId: number): Probe {
  return {
    probeId,
    branchHash: probeId.toString(16).padStart(16, '0'),
    kind: 'if-consequent',
    filePath: 'src/checkout.ts',
    line: 10 + probeId,
    column: 2,
  };
}

function createManifestFixture(options?: {
  readonly buildId?: string;
  readonly probeCount?: number;
}): Pick<Manifest, 'buildId' | 'probes'> {
  const probeCount = options?.probeCount ?? 4;
  return {
    buildId: options?.buildId ?? 'build-a1b2c3d4',
    probes: Array.from({ length: probeCount }, (_, index) =>
      createProbeFixture(index),
    ),
  };
}

describe('decodeCoverage', () => {
  describe('when the Flush Build ID matches the Manifest with a full-length bitset', () => {
    test('should classify hit probes as warm and unhit probes as cold', () => {
      const manifestFixture = createManifestFixture({ probeCount: 4 });
      const rawBitset = createBitset(4);
      recordHit(rawBitset, 0);
      recordHit(rawBitset, 2);

      const result = decodeCoverage(manifestFixture, {
        buildId: manifestFixture.buildId,
        bitset: encodeBitset(rawBitset),
      });

      expect(result).toEqual({
        ok: true,
        value: [
          { probe: manifestFixture.probes[0], state: 'warm' },
          { probe: manifestFixture.probes[1], state: 'cold' },
          { probe: manifestFixture.probes[2], state: 'warm' },
          { probe: manifestFixture.probes[3], state: 'cold' },
        ],
      });
    });
  });

  describe('when the Flush contains a shorter dev-mode bitset for trailing unhit probes', () => {
    test('should decode the shorter bitset and classify trailing probes as cold', () => {
      const manifestFixture = createManifestFixture({
        buildId: 'dev',
        probeCount: 10,
      });
      // Runtime in Vite dev mode allocates only as many bytes as the highest hit probe.
      const shortBitset = createBitset(2);
      recordHit(shortBitset, 1);

      const result = decodeCoverage(manifestFixture, {
        buildId: 'dev',
        bitset: encodeBitset(shortBitset),
      });

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(
        result.value.map((entry) => [entry.probe.probeId, entry.state]),
      ).toEqual([
        [0, 'cold'],
        [1, 'warm'],
        [2, 'cold'],
        [3, 'cold'],
        [4, 'cold'],
        [5, 'cold'],
        [6, 'cold'],
        [7, 'cold'],
        [8, 'cold'],
        [9, 'cold'],
      ]);
    });
  });

  describe('when the Flush Build ID differs from the Manifest Build ID', () => {
    test('should reject the Flush with build-id-mismatch', () => {
      const manifestFixture = createManifestFixture({
        buildId: 'prod-11223344',
        probeCount: 2,
      });
      const rawBitset = createBitset(2);
      recordHit(rawBitset, 0);

      const result = decodeCoverage(manifestFixture, {
        buildId: 'dev',
        bitset: encodeBitset(rawBitset),
      });

      expect(result).toEqual({
        ok: false,
        reason: 'build-id-mismatch',
      });
    });
  });

  describe('when the Flush bitset is malformed or exceeds the Manifest probe count', () => {
    test('should reject invalid Base64url characters with invalid-bitset', () => {
      const manifestFixture = createManifestFixture({ probeCount: 3 });

      const result = decodeCoverage(manifestFixture, {
        buildId: manifestFixture.buildId,
        bitset: 'not+valid/base64url=',
      });

      expect(result).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
    });

    test('should reject a bitset longer than the Manifest probe count with invalid-bitset', () => {
      const manifestFixture = createManifestFixture({ probeCount: 2 });
      const oversizedBitset = createBitset(16);
      recordHit(oversizedBitset, 12);

      const result = decodeCoverage(manifestFixture, {
        buildId: manifestFixture.buildId,
        bitset: encodeBitset(oversizedBitset),
      });

      expect(result).toEqual({
        ok: false,
        reason: 'invalid-bitset',
      });
    });
  });
});
