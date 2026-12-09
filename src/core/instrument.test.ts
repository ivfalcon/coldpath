import { SourceMap as NodeSourceMap } from 'node:module';

import { parseSync } from 'oxc-parser';
import { describe, expect, test } from 'vitest';

import { createBitset, hasHit, recordHit } from './bitset.ts';
import { instrument, type InstrumentOutput } from './instrument.ts';

/**
 * Evaluates instrumented JS code in memory with an in-memory `__utd` recorder,
 * calls `functionName(...args)`, and returns both the function's return value
 * and the list of probe IDs that fired (tracked through the real bitset).
 */
function executeInstrumented(
  output: InstrumentOutput,
  functionName: string,
  args: readonly unknown[],
): {
  readonly returnValue: unknown;
  readonly hitProbeIds: readonly number[];
} {
  const bitset = createBitset(output.probes.length);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function(
    '__utd',
    `${output.code}\nreturn ${functionName};`,
  ) as (cp: (probeId: number) => void) => (...fnArgs: unknown[]) => unknown;
  const fn = factory((probeId) => {
    recordHit(bitset, probeId);
  });
  const returnValue = fn(...args);
  const hitProbeIds = output.probes
    .map((probe) => probe.probeId)
    .filter((probeId) => hasHit(bitset, probeId));
  return { returnValue, hitProbeIds };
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
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'if-consequent',
            filePath: 'src/classify.js',
            line: 2,
            column: 17,
          },
          {
            probeId: 1,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'if-alternate',
            filePath: 'src/classify.js',
            line: 4,
            column: 9,
          },
        ]);

        const positive = executeInstrumented(result.value, 'classify', [5]);
        expect(positive.returnValue).toBe('positive');
        expect(positive.hitProbeIds).toEqual([0]);

        const nonPositive = executeInstrumented(result.value, 'classify', [-2]);
        expect(nonPositive.returnValue).toBe('non-positive');
        expect(nonPositive.hitProbeIds).toEqual([1]);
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
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'if-consequent',
            filePath: 'src/pricing.js',
            line: 2,
            column: 13,
          },
          {
            probeId: 1,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'if-implicit-else',
            filePath: 'src/pricing.js',
            line: 2,
            column: 2,
          },
        ]);

        const falsyRun = executeInstrumented(result.value, 'applyDiscount', [
          100,
          false,
        ]);
        expect(falsyRun.returnValue).toBe(100);
        expect(falsyRun.hitProbeIds).toEqual([1]);

        const truthyRun = executeInstrumented(result.value, 'applyDiscount', [
          100,
          true,
        ]);
        expect(truthyRun.returnValue).toBe(80);
        expect(truthyRun.hitProbeIds).toEqual([0]);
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

        const outerFalsy = executeInstrumented(result.value, 'pick', [
          false,
          true,
        ]);
        expect(outerFalsy.returnValue).toBe('other');
        expect(outerFalsy.hitProbeIds).toEqual([3]);

        const innerFalsy = executeInstrumented(result.value, 'pick', [
          true,
          false,
        ]);
        expect(innerFalsy.returnValue).toBe('other');
        expect(innerFalsy.hitProbeIds).toEqual([0, 2]);

        const bothTruthy = executeInstrumented(result.value, 'pick', [
          true,
          true,
        ]);
        expect(bothTruthy.returnValue).toBe('ab');
        expect(bothTruthy.hitProbeIds).toEqual([0, 1]);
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

        const silver = executeInstrumented(result.value, 'tier', [75]);
        expect(silver.returnValue).toBe('silver');
        expect(silver.hitProbeIds).toEqual([1]);

        const bronze = executeInstrumented(result.value, 'tier', [50]);
        expect(bronze.returnValue).toBe('bronze');
        expect(bronze.hitProbeIds).toEqual([2]);
      }
    });
  });

  describe('when instrumenting switch statements', () => {
    test('should instrument each case and default branch including fallthrough and block-scoped cases', () => {
      const source = [
        'function describeStatus(code) {',
        '  switch (code) {',
        '    case 200:',
        '    case 201:',
        '      return "ok";',
        '    case 404: {',
        '      const label = "missing";',
        '      return label;',
        '    }',
        '    default:',
        '      return "unknown";',
        '  }',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/status.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes).toEqual([
          {
            probeId: 0,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'switch-case',
            filePath: 'src/status.js',
            line: 3,
            column: 4,
          },
          {
            probeId: 1,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'switch-case',
            filePath: 'src/status.js',
            line: 4,
            column: 4,
          },
          {
            probeId: 2,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'switch-case',
            filePath: 'src/status.js',
            line: 6,
            column: 4,
          },
          {
            probeId: 3,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'switch-default',
            filePath: 'src/status.js',
            line: 10,
            column: 4,
          },
        ]);

        const fallthroughRun = executeInstrumented(
          result.value,
          'describeStatus',
          [200],
        );
        expect(fallthroughRun.returnValue).toBe('ok');
        expect(fallthroughRun.hitProbeIds).toEqual([0, 1]);

        const directCaseRun = executeInstrumented(
          result.value,
          'describeStatus',
          [201],
        );
        expect(directCaseRun.returnValue).toBe('ok');
        expect(directCaseRun.hitProbeIds).toEqual([1]);

        const blockCaseRun = executeInstrumented(
          result.value,
          'describeStatus',
          [404],
        );
        expect(blockCaseRun.returnValue).toBe('missing');
        expect(blockCaseRun.hitProbeIds).toEqual([2]);

        const defaultRun = executeInstrumented(
          result.value,
          'describeStatus',
          [500],
        );
        expect(defaultRun.returnValue).toBe('unknown');
        expect(defaultRun.hitProbeIds).toEqual([3]);
      }
    });

    test('should preserve break semantics across non-returning switch cases', () => {
      const source = [
        'function accumulate(kind) {',
        '  let total = 0;',
        '  switch (kind) {',
        '    case "a":',
        '      total += 1;',
        '      break;',
        '    case "b":',
        '      total += 2;',
        '    case "c":',
        '      total += 4;',
        '      break;',
        '    default:',
        '      total += 8;',
        '  }',
        '  return total;',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/accumulate.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        const breakRun = executeInstrumented(result.value, 'accumulate', ['a']);
        expect(breakRun.returnValue).toBe(1);
        expect(breakRun.hitProbeIds).toEqual([0]);

        const fallthroughRun = executeInstrumented(result.value, 'accumulate', [
          'b',
        ]);
        expect(fallthroughRun.returnValue).toBe(6);
        expect(fallthroughRun.hitProbeIds).toEqual([1, 2]);
      }
    });
  });

  describe('when instrumenting try/catch clauses', () => {
    test('should record catch execution for both parameterized and parameterless catch blocks', () => {
      const source = [
        'function safeParse(raw, useFallback) {',
        '  try {',
        '    return JSON.parse(raw);',
        '  } catch (error) {',
        '    try {',
        '      if (useFallback) {',
        '        return { fallback: error.name };',
        '      }',
        '      throw error;',
        '    } catch {',
        '      return null;',
        '    }',
        '  }',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/parse.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes).toEqual([
          {
            probeId: 0,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'catch',
            filePath: 'src/parse.js',
            line: 4,
            column: 4,
          },
          {
            probeId: 1,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'if-consequent',
            filePath: 'src/parse.js',
            line: 6,
            column: 23,
          },
          {
            probeId: 2,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'if-implicit-else',
            filePath: 'src/parse.js',
            line: 6,
            column: 6,
          },
          {
            probeId: 3,
            branchHash: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
            kind: 'catch',
            filePath: 'src/parse.js',
            line: 10,
            column: 6,
          },
        ]);

        const okRun = executeInstrumented(result.value, 'safeParse', [
          '{"ok":true}',
          false,
        ]);
        expect(okRun.returnValue).toEqual({ ok: true });
        expect(okRun.hitProbeIds).toEqual([]);

        const outerCatchRun = executeInstrumented(result.value, 'safeParse', [
          '{invalid',
          true,
        ]);
        expect(outerCatchRun.returnValue).toEqual({ fallback: 'SyntaxError' });
        expect(outerCatchRun.hitProbeIds).toEqual([0, 1]);

        const innerCatchRun = executeInstrumented(result.value, 'safeParse', [
          '{invalid',
          false,
        ]);
        expect(innerCatchRun.returnValue).toBeNull();
        expect(innerCatchRun.hitProbeIds).toEqual([0, 2, 3]);
      }
    });
  });

  describe('when instrumenting ternary expressions', () => {
    test('should instrument both arms while preserving return values, precedence, and nested ternaries', () => {
      const source = [
        'function computeFee(amount, tier) {',
        '  let rate = 0;',
        '  const fee = tier === "vip" ? (rate = 0.05, amount * rate) : tier === "pro" ? amount * 0.1 : amount * 0.2;',
        '  return 10 + (fee > 5 ? fee : 5);',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/fees.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'ternary-consequent',
          'ternary-alternate',
          'ternary-consequent',
          'ternary-alternate',
          'ternary-consequent',
          'ternary-alternate',
        ]);

        const vipRun = executeInstrumented(result.value, 'computeFee', [
          200,
          'vip',
        ]);
        expect(vipRun.returnValue).toBe(20);
        expect(vipRun.hitProbeIds).toEqual([0, 4]);

        const proRun = executeInstrumented(result.value, 'computeFee', [
          30,
          'pro',
        ]);
        expect(proRun.returnValue).toBe(15);
        expect(proRun.hitProbeIds).toEqual([1, 2, 5]);

        const standardRun = executeInstrumented(result.value, 'computeFee', [
          100,
          'standard',
        ]);
        expect(standardRun.returnValue).toBe(30);
        expect(standardRun.hitProbeIds).toEqual([1, 3, 4]);
      }
    });
  });

  describe('when instrumenting logical short-circuit expressions', () => {
    test('should fire the right-hand probe for &&, ||, and ?? only when evaluation does not short-circuit', () => {
      const source = [
        'function evaluate(enabled, label, count) {',
        '  const guarded = enabled && "allowed";',
        '  const titled = label || "untitled";',
        '  const total = count ?? 10;',
        '  return { guarded, titled, total };',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/logical.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'logical-and',
          'logical-or',
          'logical-nullish',
        ]);

        const shortCircuitRun = executeInstrumented(result.value, 'evaluate', [
          false,
          'custom',
          0,
        ]);
        expect(shortCircuitRun.returnValue).toEqual({
          guarded: false,
          titled: 'custom',
          total: 0,
        });
        expect(shortCircuitRun.hitProbeIds).toEqual([]);

        const evaluatedRun = executeInstrumented(result.value, 'evaluate', [
          true,
          '',
          null,
        ]);
        expect(evaluatedRun.returnValue).toEqual({
          guarded: 'allowed',
          titled: 'untitled',
          total: 10,
        });
        expect(evaluatedRun.hitProbeIds).toEqual([0, 1, 2]);
      }
    });

    test('should preserve chained fallback semantics and method this binding', () => {
      const source = [
        'function resolveWithFallback(service, enabled, v1, v2, v3) {',
        '  const value = v1() ?? v2() ?? v3();',
        '  const computed = enabled && service.format(value);',
        '  return { value, computed };',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/fallback.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'logical-nullish',
          'logical-nullish',
          'logical-and',
        ]);

        const service = {
          prefix: 'ok:',
          format(val: string) {
            return `${this.prefix}${val}`;
          },
        };

        const firstWins = executeInstrumented(
          result.value,
          'resolveWithFallback',
          [service, false, () => 'v1', () => 'v2', () => 'v3'],
        );
        expect(firstWins.returnValue).toEqual({ value: 'v1', computed: false });
        expect(firstWins.hitProbeIds).toEqual([]);

        const secondWins = executeInstrumented(
          result.value,
          'resolveWithFallback',
          [service, true, () => null, () => 'v2', () => 'v3'],
        );
        expect(secondWins.returnValue).toEqual({
          value: 'v2',
          computed: 'ok:v2',
        });
        expect(secondWins.hitProbeIds).toEqual([0, 2]);

        const thirdWins = executeInstrumented(
          result.value,
          'resolveWithFallback',
          [service, true, () => null, () => undefined, () => 'v3'],
        );
        expect(thirdWins.returnValue).toEqual({
          value: 'v3',
          computed: 'ok:v3',
        });
        expect(thirdWins.hitProbeIds).toEqual([0, 1, 2]);
      }
    });
  });

  describe('when instrumenting nested control-flow combinations', () => {
    test('should preserve syntax and hit accuracy for ternaries inside if conditions and braceless if bodies', () => {
      const source = [
        'function decide(mode, flag, fallback) {',
        '  if (mode === "strict" ? flag : flag || fallback) return mode === "strict" ? "strict-ok" : "loose-ok"',
        '  return "rejected";',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/decide.js', {
        runtimeImport: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'ternary-consequent',
          'ternary-alternate',
          'logical-or',
          'if-consequent',
          'ternary-consequent',
          'ternary-alternate',
          'if-implicit-else',
        ]);

        const fallbackAccepted = executeInstrumented(result.value, 'decide', [
          'loose',
          false,
          true,
        ]);
        expect(fallbackAccepted.returnValue).toBe('loose-ok');
        expect(fallbackAccepted.hitProbeIds).toEqual([1, 2, 3, 5]);

        const strictAccepted = executeInstrumented(result.value, 'decide', [
          'strict',
          true,
          false,
        ]);
        expect(strictAccepted.returnValue).toBe('strict-ok');
        expect(strictAccepted.hitProbeIds).toEqual([0, 3, 4]);

        const strictRejected = executeInstrumented(result.value, 'decide', [
          'strict',
          false,
          true,
        ]);
        expect(strictRejected.returnValue).toBe('rejected');
        expect(strictRejected.hitProbeIds).toEqual([0, 6]);
      }
    });

    test('should instrument short-circuits and ternaries inside JSX without instrumenting TypeScript types', () => {
      const source = [
        'type Label<T> = T extends string ? T : never;',
        'export function StatusBadge({ isAdmin, title }: { isAdmin: boolean; title?: string | null }) {',
        '  const label: Label<string> = title ?? "Guest";',
        '  return (',
        '    <section>',
        '      {isAdmin && <strong>Admin</strong>}',
        '      {title ? <span>{label}</span> : <em>Anonymous</em>}',
        '    </section>',
        '  );',
        '}',
      ].join('\n');

      const result = instrument(source, 'src/status-badge.tsx');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.kind)).toEqual([
          'logical-nullish',
          'logical-and',
          'ternary-consequent',
          'ternary-alternate',
        ]);
        expect(
          parseSync('src/status-badge.tsx', result.value.code).errors,
        ).toEqual([]);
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
          'import { __utd } from "untrod/runtime";',
        );
        expect(result.value.code).toContain('__utd(0);');
        expect(result.value.code).toContain('else { __utd(1); }');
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
          'import { __utd } from "untrod/runtime";',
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
        runtimeImport: '@acme/untrod-runtime',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.probes.map((probe) => probe.probeId)).toEqual([
          12, 13,
        ]);
        expect(result.value.code).toContain(
          'import { __utd } from "@acme/untrod-runtime";',
        );
        expect(result.value.code).toContain('__utd(12);');
        expect(result.value.code).toContain('__utd(13);');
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

  describe('when computing structural branchHash values', () => {
    test('should preserve exact 16-char hex branchHashes when unrelated lines, comments, or whitespace are added around branches', () => {
      const original = [
        'export function evaluate(status: string, isVip: boolean, fallback?: string) {',
        '  if (isVip) {',
        '    return "vip";',
        '  }',
        '  switch (status) {',
        '    case "ok":',
        '      return fallback ?? "default";',
        '    default:',
        '      try {',
        '        return isVip ? "yes" : "no";',
        '      } catch (err) {',
        '        return String(err);',
        '      }',
        '  }',
        '}',
      ].join('\n');

      const shifted = [
        '// Unrelated header comment',
        '',
        'const UNRELATED_CONSTANT = 42;',
        '',
        'export function evaluate(status: string, isVip: boolean, fallback?: string) {',
        '  // Comment before if',
        '  if (isVip) {',
        '    const label = "vip-updated-body";',
        '    return label;',
        '  }',
        '',
        '  switch (status) {',
        '    case "ok":',
        '      return fallback ?? "updated-default";',
        '    default:',
        '      try {',
        '        return isVip ? "yes-updated" : "no-updated";',
        '      } catch (renamedError) {',
        '        return String(renamedError);',
        '      }',
        '  }',
        '}',
      ].join('\n');

      const originalResult = instrument(original, 'src/evaluate.ts');
      const shiftedResult = instrument(shifted, 'src/evaluate.ts');

      expect(originalResult.ok).toBe(true);
      expect(shiftedResult.ok).toBe(true);
      if (originalResult.ok && shiftedResult.ok) {
        const originalHashes = originalResult.value.probes.map(
          (probe) => probe.branchHash,
        );
        const shiftedHashes = shiftedResult.value.probes.map(
          (probe) => probe.branchHash,
        );

        expect(originalHashes.length).toBeGreaterThan(0);
        for (const hash of originalHashes) {
          expect(hash).toMatch(/^[0-9a-f]{16}$/);
        }
        expect(shiftedHashes).toEqual(originalHashes);
      }
    });

    test('should distinguish identical conditions across lexical scopes and keep hashes stable when declarations are reordered', () => {
      const alphaFn =
        'function alpha(isVip: boolean) { if (isVip) { return 1; } }';
      const betaFn =
        'function beta(isVip: boolean) { if (isVip) { return 1; } }';
      const arrowFn =
        'const gamma = (isVip: boolean) => { if (isVip) { return 1; } };';
      const funcExpr =
        'const delta = function (isVip: boolean) { if (isVip) { return 1; } };';
      const classDecl = [
        'class Billing {',
        '  run(isVip: boolean) { if (isVip) { return 1; } }',
        '  get active() { if (isVip) { return 1; } }',
        '  set active(isVip: boolean) { if (isVip) { return; } }',
        '  static check(isVip: boolean) { if (isVip) { return 1; } }',
        '  onSave = (isVip: boolean) => { if (isVip) { return 1; } };',
        '}',
      ].join('\n');
      const objLiteral = [
        'const handlers = {',
        '  onClick(isVip: boolean) { if (isVip) { return 1; } },',
        '  onHover: (isVip: boolean) => { if (isVip) { return 1; } },',
        '};',
      ].join('\n');
      const withCallback = [
        'function process(items: boolean[], isVip: boolean) {',
        '  items.map(() => { if (isVip) { return 1; } });',
        '  if (isVip) { return 2; }',
        '}',
      ].join('\n');

      const orderA = [
        alphaFn,
        betaFn,
        arrowFn,
        funcExpr,
        classDecl,
        objLiteral,
        withCallback,
      ].join('\n');

      const orderB = [
        betaFn,
        alphaFn,
        funcExpr,
        arrowFn,
        classDecl,
        objLiteral,
        withCallback,
      ].join('\n');

      const resultA = instrument(orderA, 'src/scopes.ts');
      const resultB = instrument(orderB, 'src/scopes.ts');

      expect(resultA.ok).toBe(true);
      expect(resultB.ok).toBe(true);
      if (resultA.ok && resultB.ok) {
        const consequentHashesA = resultA.value.probes
          .filter((probe) => probe.kind === 'if-consequent')
          .map((probe) => probe.branchHash);
        const consequentHashesB = resultB.value.probes
          .filter((probe) => probe.kind === 'if-consequent')
          .map((probe) => probe.branchHash);

        // 13 distinct lexical scopes (including callback vs enclosing `process`).
        expect(consequentHashesA).toHaveLength(13);
        expect(new Set(consequentHashesA).size).toBe(13);

        // Swapping alpha/beta and arrowFn/funcExpr must preserve each scope's
        // exact branchHash (proving scopePath, not siblingIndex, separates them).
        expect(consequentHashesB[0]).toBe(consequentHashesA[1]);
        expect(consequentHashesB[1]).toBe(consequentHashesA[0]);
        expect(consequentHashesB[2]).toBe(consequentHashesA[3]);
        expect(consequentHashesB[3]).toBe(consequentHashesA[2]);
      }
    });

    test('should disambiguate identical sibling branches in the same scope deterministically via siblingIndex', () => {
      const twoSiblings = [
        'function check(isVip: boolean) {',
        '  if (isVip) { log("first"); }',
        '  if (isVip) { log("second"); }',
        '}',
      ].join('\n');

      const withInterveningBranch = [
        'function check(isVip: boolean, hasCoupon: boolean) {',
        '  if (isVip) { log("first"); }',
        '  if (hasCoupon) { log("coupon"); }',
        '  if (isVip) { log("second"); }',
        '}',
      ].join('\n');

      const resultA = instrument(twoSiblings, 'src/check.ts');
      const resultB = instrument(withInterveningBranch, 'src/check.ts');

      expect(resultA.ok).toBe(true);
      expect(resultB.ok).toBe(true);
      if (resultA.ok && resultB.ok) {
        const aConsequents = resultA.value.probes
          .filter((probe) => probe.kind === 'if-consequent')
          .map((probe) => probe.branchHash);
        const bConsequents = resultB.value.probes
          .filter((probe) => probe.kind === 'if-consequent')
          .map((probe) => probe.branchHash);

        expect(aConsequents).toHaveLength(2);
        expect(aConsequents[0]).not.toBe(aConsequents[1]);
        // Removing or adding an unrelated branch between identical siblings
        // must not shift their siblingIndex hashes.
        expect(bConsequents[0]).toBe(aConsequents[0]);
        expect(bConsequents[2]).toBe(aConsequents[1]);
      }
    });

    test('should change branchHash on semantic condition or filePath changes while normalizing cosmetic condition formatting', () => {
      const base =
        'function gate(isVip: boolean, hasCard: boolean) { if (isVip && hasCard) { return 1; } }';
      const compactWhitespace =
        'function gate(isVip: boolean, hasCard: boolean) { if (isVip&&hasCard) { return 1; } }';
      const withTypeAssertion =
        'function gate(isVip: unknown, hasCard: boolean) { if ((isVip as boolean) && hasCard) { return 1; } }';
      const semanticChange =
        'function gate(isVip: boolean) { if (isVip) { return 1; } }';

      const baseResult = instrument(base, 'src/gate.ts');
      const compactResult = instrument(compactWhitespace, 'src/gate.ts');
      const assertionResult = instrument(withTypeAssertion, 'src/gate.ts');
      const semanticResult = instrument(semanticChange, 'src/gate.ts');
      const differentFileResult = instrument(base, 'src/other-gate.ts');

      expect(baseResult.ok).toBe(true);
      expect(compactResult.ok).toBe(true);
      expect(assertionResult.ok).toBe(true);
      expect(semanticResult.ok).toBe(true);
      expect(differentFileResult.ok).toBe(true);
      if (
        baseResult.ok &&
        compactResult.ok &&
        assertionResult.ok &&
        semanticResult.ok &&
        differentFileResult.ok
      ) {
        const findIfConsequentHash = (output: InstrumentOutput) =>
          output.probes.find((probe) => probe.kind === 'if-consequent')
            ?.branchHash;

        const baseHash = findIfConsequentHash(baseResult.value);
        const compactHash = findIfConsequentHash(compactResult.value);
        const assertionHash = findIfConsequentHash(assertionResult.value);
        const semanticHash = findIfConsequentHash(semanticResult.value);
        const differentFileHash = findIfConsequentHash(
          differentFileResult.value,
        );

        expect(baseHash).toMatch(/^[0-9a-f]{16}$/);
        expect(compactHash).toBe(baseHash);
        expect(assertionHash).toBe(baseHash);
        expect(semanticHash).not.toBe(baseHash);
        expect(differentFileHash).not.toBe(baseHash);
      }
    });

    test('should include switch discriminant so separate switch statements keep stable hashes when reordered', () => {
      const statusSwitch =
        'switch (status) { case "ok": break; default: break; }';
      const modeSwitch = 'switch (mode) { case "ok": break; default: break; }';

      const orderA = `function run(status: string, mode: string) { ${statusSwitch} ${modeSwitch} }`;
      const orderB = `function run(status: string, mode: string) { ${modeSwitch} ${statusSwitch} }`;

      const resultA = instrument(orderA, 'src/switch.ts');
      const resultB = instrument(orderB, 'src/switch.ts');

      expect(resultA.ok).toBe(true);
      expect(resultB.ok).toBe(true);
      if (resultA.ok && resultB.ok) {
        const hashesA = resultA.value.probes.map((probe) => probe.branchHash);
        const hashesB = resultB.value.probes.map((probe) => probe.branchHash);

        expect(new Set(hashesA).size).toBe(4);
        // Swapping the two switches swaps their pairs of [case, default] hashes.
        expect(hashesB).toEqual([
          hashesA[2],
          hashesA[3],
          hashesA[0],
          hashesA[1],
        ]);
      }
    });
  });
});
