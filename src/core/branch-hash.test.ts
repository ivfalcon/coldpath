import { parseSync, type Expression } from 'oxc-parser';
import { describe, expect, test } from 'vitest';

import { createBranchHasher } from './branch-hash.ts';

function parseExpression(source: string): Expression {
  const parsed = parseSync('expr.ts', `(${source});`);
  expect(parsed.errors).toEqual([]);
  const firstStatement = parsed.program.body[0];
  if (firstStatement?.type !== 'ExpressionStatement') {
    throw new Error(`Expected ExpressionStatement for ${source}`);
  }
  return firstStatement.expression;
}

describe('createBranchHasher()', () => {
  describe('when hashing a branch identity', () => {
    test('should produce a deterministic 16-character lowercase hex hash sensitive to filePath, scopePath, kind, and condition', () => {
      const vipCondition = parseExpression('isVip');
      const vipAndCardCondition = parseExpression('isVip && hasCard');

      const hashA = createBranchHasher('src/pricing.ts').nextHash(
        ['applyDiscount'],
        'if-consequent',
        vipCondition,
      );
      const hashARepeat = createBranchHasher('src/pricing.ts').nextHash(
        ['applyDiscount'],
        'if-consequent',
        parseExpression('isVip'),
      );
      const differentFile = createBranchHasher('src/checkout.ts').nextHash(
        ['applyDiscount'],
        'if-consequent',
        vipCondition,
      );
      const differentScope = createBranchHasher('src/pricing.ts').nextHash(
        ['calculateTax'],
        'if-consequent',
        vipCondition,
      );
      const differentKind = createBranchHasher('src/pricing.ts').nextHash(
        ['applyDiscount'],
        'if-implicit-else',
        vipCondition,
      );
      const differentCondition = createBranchHasher('src/pricing.ts').nextHash(
        ['applyDiscount'],
        'if-consequent',
        vipAndCardCondition,
      );

      expect(hashA).toMatch(/^[0-9a-f]{16}$/);
      expect(hashARepeat).toBe(hashA);
      expect(
        new Set([
          hashA,
          differentFile,
          differentScope,
          differentKind,
          differentCondition,
        ]).size,
      ).toBe(5);
    });
  });

  describe('when file paths differ only in formatting or platform separators', () => {
    test('should normalize equivalent POSIX and Windows paths to the same hash', () => {
      const condition = parseExpression('isVip');
      const equivalentPaths = [
        'src/pricing.ts',
        './src/pricing.ts',
        'src\\pricing.ts',
        '.\\src\\pricing.ts',
        'src//pricing.ts',
        'src/./pricing.ts',
        'src/core/../pricing.ts',
        '  src/pricing.ts  ',
      ];

      const hashes = equivalentPaths.map((filePath) =>
        createBranchHasher(filePath).nextHash(
          ['applyDiscount'],
          'if-consequent',
          condition,
        ),
      );

      expect(new Set(hashes).size).toBe(1);
    });

    test('should keep an empty filePath distinct from "."', () => {
      const condition = parseExpression('isVip');
      const emptyHash = createBranchHasher('   ').nextHash(
        [],
        'if-consequent',
        condition,
      );
      const dotHash = createBranchHasher('.').nextHash(
        [],
        'if-consequent',
        condition,
      );

      expect(emptyHash).not.toBe(dotHash);
    });
  });

  describe('when condition ASTs differ only in formatting, offsets, or TypeScript type wrappers', () => {
    test('should normalize whitespace, comments, parens, literal raw formatting, offsets, and TS assertions to the same hash', () => {
      const equivalentConditions = [
        parseExpression('tier === "vip" && total > 1000'),
        parseExpression("  tier==='vip' /* check */ && total > 1_000  "),
        parseExpression('((tier === "vip") && ((total) > 1000))'),
        parseExpression(
          '(tier as string) === "vip" && total! > (1000 satisfies number)',
        ),
        // Leading newlines shift AST start/end offsets without changing semantics.
        parseExpression('\n\n\n  tier === "vip" && total > 1000'),
      ];

      const hashes = equivalentConditions.map((condition) =>
        createBranchHasher('src/pricing.ts').nextHash(
          ['applyDiscount'],
          'if-consequent',
          condition,
        ),
      );

      expect(new Set(hashes).size).toBe(1);
    });

    test('should keep distinct regex flags and BigInt literals producing distinct hashes', () => {
      const regexCaseSensitive = createBranchHasher('src/match.ts').nextHash(
        ['check'],
        'if-consequent',
        parseExpression('/^vip/.test(code)'),
      );
      const regexCaseInsensitive = createBranchHasher('src/match.ts').nextHash(
        ['check'],
        'if-consequent',
        parseExpression('/^vip/i.test(code)'),
      );
      const smallBigInt = createBranchHasher('src/match.ts').nextHash(
        ['check'],
        'if-consequent',
        parseExpression('amount > 10n'),
      );
      const largerBigInt = createBranchHasher('src/match.ts').nextHash(
        ['check'],
        'if-consequent',
        parseExpression('amount > 20n'),
      );

      expect(
        new Set([
          regexCaseSensitive,
          regexCaseInsensitive,
          smallBigInt,
          largerBigInt,
        ]).size,
      ).toBe(4);
    });
  });

  describe('when identical sibling branches appear in the same scope', () => {
    test('should disambiguate identical siblings deterministically via siblingIndex without affecting other scopes or conditions', () => {
      const conditionA = parseExpression('isVip');
      const conditionB = parseExpression('hasCoupon');

      const firstRun = createBranchHasher('src/pricing.ts');
      const firstSibling = firstRun.nextHash(
        ['applyDiscount'],
        'if-consequent',
        conditionA,
      );
      const otherCondition = firstRun.nextHash(
        ['applyDiscount'],
        'if-consequent',
        conditionB,
      );
      const secondSibling = firstRun.nextHash(
        ['applyDiscount'],
        'if-consequent',
        conditionA,
      );
      const otherScope = firstRun.nextHash(
        ['otherFn'],
        'if-consequent',
        conditionA,
      );

      // Re-running without the intervening `otherCondition` must yield the
      // exact same sibling hashes for `conditionA`.
      const secondRun = createBranchHasher('src/pricing.ts');
      const firstSiblingAgain = secondRun.nextHash(
        ['applyDiscount'],
        'if-consequent',
        conditionA,
      );
      const secondSiblingAgain = secondRun.nextHash(
        ['applyDiscount'],
        'if-consequent',
        conditionA,
      );

      expect(firstSibling).not.toBe(secondSibling);
      expect(firstSiblingAgain).toBe(firstSibling);
      expect(secondSiblingAgain).toBe(secondSibling);
      expect(
        new Set([firstSibling, secondSibling, otherCondition, otherScope]).size,
      ).toBe(4);
    });
  });
});
