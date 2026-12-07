import { describe, expect, test } from 'vitest';

import {
  createBitset,
  decodeBitset,
  encodeBitset,
  hasHit,
  recordHit,
} from './bitset.ts';
import { instrument, type Probe } from './instrument.ts';
import { buildManifest, MANIFEST_VERSION, parseManifest } from './manifest.ts';

function createProbeFixture(options?: Partial<Probe>): Probe {
  return {
    probeId: 0,
    branchHash: 'a1b2c3d4e5f60708',
    kind: 'if-consequent',
    filePath: 'src/checkout/pricing.ts',
    line: 14,
    column: 4,
    ...options,
  };
}

describe('buildManifest()', () => {
  describe('when given valid probes in arbitrary order', () => {
    test('should return a version 1 manifest sorted by probeId with a deterministic 16-char hex buildId', () => {
      const probe0 = createProbeFixture({
        probeId: 0,
        branchHash: '1122334455667788',
        kind: 'if-consequent',
        filePath: 'src/checkout/pricing.ts',
        line: 14,
        column: 4,
      });
      const probe1 = createProbeFixture({
        probeId: 1,
        branchHash: '99aabbccddeeff00',
        kind: 'if-implicit-else',
        filePath: 'src/checkout/pricing.ts',
        line: 14,
        column: 2,
      });

      const fromUnordered = buildManifest([probe1, probe0]);
      const fromOrdered = buildManifest([probe0, probe1]);

      expect(fromUnordered.buildId).toMatch(/^[0-9a-f]{16}$/);
      expect(fromUnordered).toEqual({
        version: MANIFEST_VERSION,
        buildId: fromUnordered.buildId,
        probes: [probe0, probe1],
      });
      expect(fromUnordered).toEqual(fromOrdered);

      const emptyManifest = buildManifest([]);
      expect(emptyManifest.buildId).toMatch(/^[0-9a-f]{16}$/);
      expect(emptyManifest).toEqual({
        version: MANIFEST_VERSION,
        buildId: emptyManifest.buildId,
        probes: [],
      });
      expect(buildManifest([])).toEqual(emptyManifest);

      const altered = buildManifest([
        probe0,
        createProbeFixture({ ...probe1, line: 22 }),
      ]);
      expect(altered.buildId).not.toBe(fromOrdered.buildId);
    });
  });

  describe('when an explicit buildId option is provided', () => {
    test('should use the provided buildId override', () => {
      const probe0 = createProbeFixture({ probeId: 0 });
      const manifest = buildManifest([probe0], { buildId: 'sha-9f8e7d6c' });

      expect(manifest.buildId).toBe('sha-9f8e7d6c');
    });

    test('should throw RangeError when buildId is blank or has surrounding whitespace', () => {
      const probe0 = createProbeFixture({ probeId: 0 });

      expect(() => buildManifest([probe0], { buildId: '' })).toThrow(
        RangeError,
      );
      expect(() => buildManifest([probe0], { buildId: '   ' })).toThrow(
        RangeError,
      );
      expect(() =>
        buildManifest([probe0], { buildId: ' sha-9f8e7d6c' }),
      ).toThrow(RangeError);
      expect(() =>
        buildManifest([probe0], { buildId: 'sha-9f8e7d6c\n' }),
      ).toThrow(RangeError);
    });
  });

  describe('when probes are non-contiguous, duplicated, or have invalid fields', () => {
    test('should throw RangeError', () => {
      const probe0 = createProbeFixture({ probeId: 0 });
      const probe2 = createProbeFixture({ probeId: 2 });

      expect(() => buildManifest([probe0, probe2])).toThrow(RangeError);
      expect(() => buildManifest([probe0, probe0])).toThrow(RangeError);
      expect(() => buildManifest([probe2])).toThrow(RangeError);
      expect(() =>
        buildManifest([createProbeFixture({ probeId: -1 })]),
      ).toThrow(RangeError);
      expect(() =>
        buildManifest([createProbeFixture({ filePath: '' })]),
      ).toThrow(RangeError);
      expect(() => buildManifest([createProbeFixture({ line: 0 })])).toThrow(
        RangeError,
      );
      expect(() =>
        buildManifest([createProbeFixture({ branchHash: 'not-a-hex-hash' })]),
      ).toThrow(RangeError);
    });
  });
});

describe('parseManifest()', () => {
  describe('when given a valid manifest object or JSON string', () => {
    test('should round-trip manifests from objects and JSON strings', () => {
      const manifestFixture = buildManifest(
        [
          createProbeFixture({
            probeId: 0,
            branchHash: '1122334455667788',
            kind: 'if-consequent',
            filePath: 'src/checkout/pricing.ts',
            line: 14,
            column: 4,
          }),
          createProbeFixture({
            probeId: 1,
            branchHash: '99aabbccddeeff00',
            kind: 'catch',
            filePath: 'src/checkout/pricing.ts',
            line: 27,
            column: 2,
          }),
        ],
        { buildId: 'release-2026-12' },
      );

      expect(parseManifest(manifestFixture)).toEqual({
        ok: true,
        value: manifestFixture,
      });
      expect(parseManifest(JSON.stringify(manifestFixture))).toEqual({
        ok: true,
        value: manifestFixture,
      });

      const emptyManifest = buildManifest([]);
      expect(parseManifest(JSON.stringify(emptyManifest))).toEqual({
        ok: true,
        value: emptyManifest,
      });
    });
  });

  describe('when the top-level payload, version, buildId, or probes list is invalid', () => {
    test('should reject the whole payload with invalid-manifest', () => {
      const validManifest = buildManifest([createProbeFixture({ probeId: 0 })]);
      const sparseProbes: unknown[] = [];
      sparseProbes.length = 1;

      const corruptInputs: readonly unknown[] = [
        '{not valid json',
        null,
        undefined,
        42,
        [],
        { ...validManifest, version: 2 },
        { ...validManifest, version: '1' },
        { ...validManifest, buildId: '' },
        { ...validManifest, buildId: '   ' },
        { ...validManifest, buildId: ' padded ' },
        { ...validManifest, buildId: 1234 },
        { ...validManifest, probes: null },
        { ...validManifest, probes: {} },
        { ...validManifest, probes: sparseProbes },
      ];

      for (const input of corruptInputs) {
        const result = parseManifest(input);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toBe('invalid-manifest');
          expect(result.message.length).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('when any Probe entry has an invalid field or breaks contiguous 0..N-1 ordering', () => {
    test('should reject the entire manifest rather than dropping corrupt probes', () => {
      const probe0 = createProbeFixture({ probeId: 0 });
      const probe1 = createProbeFixture({
        probeId: 1,
        branchHash: '99aabbccddeeff00',
      });
      const baseManifest = buildManifest([probe0, probe1]);

      const corruptProbeLists: ReadonlyArray<readonly unknown[]> = [
        [probe1, probe0],
        [probe0, probe0],
        [probe0, createProbeFixture({ probeId: 2 })],
        [probe0, null],
        [probe0, { ...probe1, branchHash: 'AABBCCDDEEFF0011' }],
        [probe0, { ...probe1, branchHash: '1234' }],
        [probe0, { ...probe1, kind: 'unknown-branch' }],
        [probe0, { ...probe1, filePath: '' }],
        [probe0, { ...probe1, filePath: '   ' }],
        [probe0, { ...probe1, line: 0 }],
        [probe0, { ...probe1, line: 1.5 }],
        [probe0, { ...probe1, line: Number.NaN }],
        [probe0, { ...probe1, column: -1 }],
        [probe0, { ...probe1, column: 2.5 }],
      ];

      for (const probes of corruptProbeLists) {
        const result = parseManifest({ ...baseManifest, probes });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toBe('invalid-manifest');
        }
      }
    });
  });

  describe('when decoding a shorter dynamic bitset against a parsed Manifest', () => {
    test('should decode warm and cold probes accurately across all instrumented branches', () => {
      const sourceFixture = `
        export function classify(score: number, isBonus: boolean) {
          if (score > 90) { return 'gold'; }
          if (score > 70) { return 'silver'; }
          if (score > 50) { return 'bronze'; }
          if (score > 30) { return 'iron'; }
          return isBonus ? 'bonus' : 'none';
        }
      `;
      const instrumented = instrument(sourceFixture, 'src/scoring.ts', {
        runtimeImport: false,
      });
      expect(instrumented.ok).toBe(true);
      if (!instrumented.ok) {
        return;
      }
      // 4 ifs with implicit else (8 probes) + 1 ternary (2 probes) = 10 probes (2 bytes)
      expect(instrumented.value.probes.length).toBe(10);

      const manifest = buildManifest(instrumented.value.probes);
      const parsed = parseManifest(JSON.stringify(manifest));
      expect(parsed).toEqual({ ok: true, value: manifest });
      if (!parsed.ok) {
        return;
      }

      // Dynamic environment (Vite dev / esbuild) only grew its bitset to 1 byte
      // because only probeId 0 was hit before flushing.
      const dynamicBitset = createBitset(8);
      recordHit(dynamicBitset, 0);
      const encodedDynamic = encodeBitset(dynamicBitset);

      const decoded = decodeBitset(encodedDynamic, parsed.value.probes.length, {
        allowShorter: true,
      });
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) {
        return;
      }

      const warmProbeIds = parsed.value.probes
        .filter((probe) => hasHit(decoded.value, probe.probeId))
        .map((probe) => probe.probeId);
      expect(warmProbeIds).toEqual([0]);
    });
  });
});
