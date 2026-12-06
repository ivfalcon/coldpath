import { SourceMap as NodeSourceMap } from 'node:module';

import { parseSync } from 'oxc-parser';
import { describe, expect, test } from 'vitest';

import { createBitset, hasHit, recordHit } from './bitset.ts';
import { instrument, type InstrumentOutput } from './instrument.ts';

function compileInstrumentedFunction(
  output: InstrumentOutput,
  functionName: string,
): {
  readonly fn: (...args: unknown[]) => unknown;
  readonly bitset: Uint8Array;
} {
  const bitset = createBitset(output.probes.length);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function(
    '__cp',
    `${output.code}\nreturn ${functionName};`,
  ) as (cp: (probeId: number) => void) => (...args: unknown[]) => unknown;
  const fn = factory((probeId) => {
    recordHit(bitset, probeId);
  });
  return { fn, bitset };
}

describe('instrument()', () => {
  describe('when the file has zero branches', () => {
    test('should return untouched source code, empty probes, and no runtime import', () => {
      const source = 'export const taxRate: number = 0.21;\n';

      const result = instrument(source, 'src/constants.ts');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.code).toBe(source);
        expect(result.value.probes).toEqual([]);
        expect(result.value.map.version).toBe(3);
        expect(result.value.map.sources).toEqual(['src/constants.ts']);
      }
    });
  });

  describe('when the source contains invalid syntax', () => {
    test('should return a parse-error result without throwing for TS, JS, and JSX', () => {
      const invalidCases = [
        {
          code: 'const ok = 1;\nconst x: = 1;',
          filePath: 'src/broken.ts',
          expectedLine: 2,
        },
        {
          code: 'function calculateTotal( { return 1; }',
          filePath: 'src/broken.js',
          expectedLine: 1,
        },
        {
          code: 'export const App = () => <div><span></div>;',
          filePath: 'src/broken.tsx',
          expectedLine: 1,
        },
      ];

      for (const { code, filePath, expectedLine } of invalidCases) {
        const result = instrument(code, filePath);

        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toBe('parse-error');
          expect(result.errors.length).toBeGreaterThan(0);
          expect(result.errors[0]?.message).toBeTruthy();
          expect(result.errors[0]?.line).toBe(expectedLine);
          expect(result.errors[0]?.column).toBeGreaterThanOrEqual(0);
        }
      }
    });
  });

  describe('when instrumenting braced if/else and omitted else statements', () => {
    test('should record warm and cold branches accurately for braced if/else', () => {
      const source = [
        'function classify(value) {',
        '  if (value > 0) {',
        '    return "positive";',
        '  } else {',
        '    return "non-positive";',
        '  }',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/classify.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes).toEqual([
          {
            probeId: 0,
            kind: 'if-consequent',
            filePath: 'src/classify.js',
            line: 2,
            column: 17,
          },
          {
            probeId: 1,
            kind: 'if-alternate',
            filePath: 'src/classify.js',
            line: 4,
            column: 9,
          },
        ]);

        const { fn, bitset } = compileInstrumentedFunction(
          result.value,
          'classify',
        );
        expect(fn(5)).toBe('positive');
        expect(hasHit(bitset, 0)).toBe(true);
        expect(hasHit(bitset, 1)).toBe(false);

        expect(fn(-2)).toBe('non-positive');
        expect(hasHit(bitset, 1)).toBe(true);
      }
    });

    test('should emit an if-implicit-else probe that fires only when condition is falsy', () => {
      const source = [
        'function applyDiscount(price, isVip) {',
        '  if (isVip) {',
        '    return price * 0.8;',
        '  }',
        '  return price;',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/pricing.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes).toEqual([
          {
            probeId: 0,
            kind: 'if-consequent',
            filePath: 'src/pricing.js',
            line: 2,
            column: 13,
          },
          {
            probeId: 1,
            kind: 'if-implicit-else',
            filePath: 'src/pricing.js',
            line: 2,
            column: 2,
          },
        ]);

        const falsyRun = compileInstrumentedFunction(
          result.value,
          'applyDiscount',
        );
        expect(falsyRun.fn(100, false)).toBe(100);
        expect(hasHit(falsyRun.bitset, 0)).toBe(false);
        expect(hasHit(falsyRun.bitset, 1)).toBe(true);

        const truthyRun = compileInstrumentedFunction(
          result.value,
          'applyDiscount',
        );
        expect(truthyRun.fn(100, true)).toBe(80);
        expect(hasHit(truthyRun.bitset, 0)).toBe(true);
        expect(hasHit(truthyRun.bitset, 1)).toBe(false);
      }
    });
  });

  describe('when instrumenting braceless and chained if / else if / else statements', () => {
    test('should wrap nested braceless if statements without altering control flow', () => {
      const source = [
        'function pick(a, b) {',
        '  if (a) if (b) return "ab";',
        '  return "other";',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/pick.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'if-consequent',
          'if-consequent',
          'if-implicit-else',
          'if-implicit-else',
        ]);

        const outerFalsy = compileInstrumentedFunction(result.value, 'pick');
        expect(outerFalsy.fn(false, true)).toBe('other');
        expect(hasHit(outerFalsy.bitset, 0)).toBe(false);
        expect(hasHit(outerFalsy.bitset, 1)).toBe(false);
        expect(hasHit(outerFalsy.bitset, 2)).toBe(false);
        expect(hasHit(outerFalsy.bitset, 3)).toBe(true);

        const innerFalsy = compileInstrumentedFunction(result.value, 'pick');
        expect(innerFalsy.fn(true, false)).toBe('other');
        expect(hasHit(innerFalsy.bitset, 0)).toBe(true);
        expect(hasHit(innerFalsy.bitset, 1)).toBe(false);
        expect(hasHit(innerFalsy.bitset, 2)).toBe(true);
        expect(hasHit(innerFalsy.bitset, 3)).toBe(false);

        const bothTruthy = compileInstrumentedFunction(result.value, 'pick');
        expect(bothTruthy.fn(true, true)).toBe('ab');
        expect(hasHit(bothTruthy.bitset, 0)).toBe(true);
        expect(hasHit(bothTruthy.bitset, 1)).toBe(true);
        expect(hasHit(bothTruthy.bitset, 2)).toBe(false);
        expect(hasHit(bothTruthy.bitset, 3)).toBe(false);
      }
    });

    test('should instrument if / else if / else chains without duplicating else-if probes', () => {
      const source = [
        'function tier(score) {',
        '  if (score >= 90) return "gold";',
        '  else if (score >= 70) return "silver";',
        '  else return "bronze";',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/tier.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'if-consequent',
          'if-consequent',
          'if-alternate',
        ]);

        const { fn, bitset } = compileInstrumentedFunction(
          result.value,
          'tier',
        );

        expect(fn(75)).toBe('silver');
        expect(hasHit(bitset, 0)).toBe(false);
        expect(hasHit(bitset, 1)).toBe(true);
        expect(hasHit(bitset, 2)).toBe(false);

        expect(fn(50)).toBe('bronze');
        expect(hasHit(bitset, 2)).toBe(true);
      }
    });
  });

  describe('when instrumenting TypeScript and JSX files', () => {
    test('should handle TypeScript and JSX syntax cleanly', () => {
      const source = [
        'export function Banner({ vip }: { vip: boolean }) {',
        '  if (vip) {',
        '    return <strong>VIP</strong>;',
        '  }',
        '  return <span>Standard</span>;',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/banner.tsx');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'if-consequent',
          'if-implicit-else',
        ]);
        expect(result.value.code).toContain(
          'import { __cp } from "coldpath/runtime";',
        );
        expect(result.value.code).toContain('__cp(0);');
        expect(result.value.code).toContain('else { __cp(1); }');
        expect(parseSync('src/banner.tsx', result.value.code).errors).toEqual(
          [],
        );
      }
    });
  });

  describe('when the file starts with a hashbang or directive prologue', () => {
    test('should insert the runtime import after a hashbang so the output stays valid', () => {
      const source = [
        '#!/usr/bin/env node',
        'if (process.argv.length > 2) {',
        '  console.log("args");',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/cli.ts');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.code.startsWith('#!/usr/bin/env node\n')).toBe(
          true,
        );
        expect(result.value.code).toContain(
          'import { __cp } from "coldpath/runtime";',
        );
        const reparsed = parseSync('src/cli.ts', result.value.code);
        expect(reparsed.errors).toEqual([]);
        expect(reparsed.program.hashbang?.value).toBe('/usr/bin/env node');
      }
    });

    test('should insert the runtime import after leading directives such as "use client"', () => {
      const source = [
        "'use client';",
        'export function Toggle(enabled: boolean) {',
        '  if (enabled) {',
        '    return "on";',
        '  }',
        '  return "off";',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/toggle.ts');

      expect(result.ok).toBe(true);
      if (result.ok) {
        const reparsed = parseSync('src/toggle.ts', result.value.code);
        expect(reparsed.errors).toEqual([]);
        const firstStatement = reparsed.program.body[0];
        expect(firstStatement?.type).toBe('ExpressionStatement');
        if (firstStatement?.type === 'ExpressionStatement') {
          expect(firstStatement.directive).toBe('use client');
        }
        expect(reparsed.program.body[1]?.type).toBe('ImportDeclaration');
      }
    });
  });

  describe('when configured with startProbeId and runtimeImport options', () => {
    test('should offset probeIds from startProbeId and emit the configured runtimeImport', () => {
      const source = 'if (ready) { run(); }';

      const result = instrument(source, 'src/init.ts', {
        startProbeId: 12,
        runtimeImport: '@acme/coldpath-runtime',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.probeId)).toEqual([
          12, 13,
        ]);
        expect(result.value.code).toContain(
          'import { __cp } from "@acme/coldpath-runtime";',
        );
        expect(result.value.code).toContain('__cp(12);');
        expect(result.value.code).toContain('__cp(13);');
      }
    });

    test('should throw RangeError when startProbeId is negative, fractional, or non-finite', () => {
      const source = 'if (ready) { run(); }';

      expect(() =>
        instrument(source, 'src/init.ts', { startProbeId: -1 }),
      ).toThrow(RangeError);
      expect(() =>
        instrument(source, 'src/init.ts', { startProbeId: 1.5 }),
      ).toThrow(RangeError);
      expect(() =>
        instrument(source, 'src/init.ts', { startProbeId: Number.NaN }),
      ).toThrow(RangeError);
      expect(() =>
        instrument(source, 'src/init.ts', {
          startProbeId: Number.POSITIVE_INFINITY,
        }),
      ).toThrow(RangeError);
    });

    test('should throw RangeError when runtimeImport is empty or whitespace-only', () => {
      const source = 'if (ready) { run(); }';

      expect(() =>
        instrument(source, 'src/init.ts', { runtimeImport: '' }),
      ).toThrow(RangeError);
      expect(() =>
        instrument(source, 'src/init.ts', { runtimeImport: '   ' }),
      ).toThrow(RangeError);
    });
  });

  describe('when generating source maps', () => {
    test('should map instrumented statement positions back to original lines and columns', () => {
      const source = [
        'export function compute(flag: boolean): number {',
        '  if (flag) {',
        '    return 42;',
        '  }',
        '  return 7;',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/compute.ts');

      expect(result.ok).toBe(true);
      if (result.ok) {
        const lines = result.value.code.split('\n');
        const return42LineIndex = lines.findIndex((line) =>
          line.includes('return 42;'),
        );
        const return42Column =
          lines[return42LineIndex]?.indexOf('return 42;') ?? -1;

        const sourceMap = new NodeSourceMap({
          version: result.value.map.version,
          file: 'src/compute.ts',
          sourceRoot: '',
          sources: [...result.value.map.sources],
          sourcesContent: [],
          names: [...result.value.map.names],
          mappings: result.value.map.mappings,
        });

        // NodeSourceMap.findOrigin uses 1-based line and 1-based column.
        const origin = sourceMap.findOrigin(
          return42LineIndex + 1,
          return42Column + 1,
        );
        expect(origin).toMatchObject({
          fileName: 'src/compute.ts',
          lineNumber: 3,
          columnNumber: 5,
        });
      }
    });
  });
});
