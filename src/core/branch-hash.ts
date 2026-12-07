import { createHash } from 'node:crypto';
import { posix as posixPath } from 'node:path';

import type { Expression } from 'oxc-parser';

import type { BranchKind } from './instrument.ts';

const BRANCH_HASH_LENGTH = 16;
const BRANCH_HASH_PATTERN = new RegExp(
  `^[0-9a-f]{${String(BRANCH_HASH_LENGTH)}}$`,
);

/** Returns `true` if `value` is a valid 16-character lowercase hex Branch Hash. */
export function isValidBranchHash(value: string): boolean {
  return BRANCH_HASH_PATTERN.test(value);
}

const IGNORED_AST_KEYS = new Set(['start', 'end', 'loc', 'range']);
/**
 * Runtime-transparent JS/TS expression wrapper AST node types whose runtime
 * value is their `.expression` child.
 */
export const TRANSPARENT_WRAPPER_TYPES: ReadonlySet<string> = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function unwrapTransparentNode(value: unknown): unknown {
  let current = value;
  while (
    isRecord(current) &&
    typeof current['type'] === 'string' &&
    TRANSPARENT_WRAPPER_TYPES.has(current['type']) &&
    'expression' in current
  ) {
    current = current['expression'];
  }
  return current;
}

function canonicalizeLiteral(node: Record<string, unknown>): unknown {
  const regex = node['regex'];
  if (isRecord(regex)) {
    return ['Literal', 'regex', regex['pattern'], regex['flags']];
  }
  const bigint = node['bigint'];
  if (typeof bigint === 'string') {
    return ['Literal', 'bigint', bigint];
  }
  const value = node['value'];
  if (typeof value === 'bigint') {
    return ['Literal', 'bigint', value.toString()];
  }
  return ['Literal', typeof value, value];
}

function canonicalizeAst(value: unknown): unknown {
  const unwrapped = unwrapTransparentNode(value);
  if (unwrapped === null || unwrapped === undefined) {
    return null;
  }
  if (Array.isArray(unwrapped)) {
    return unwrapped.map((item) => canonicalizeAst(item));
  }
  if (typeof unwrapped === 'bigint') {
    return unwrapped.toString();
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }
  if (unwrapped['type'] === 'Literal') {
    return canonicalizeLiteral(unwrapped);
  }

  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(unwrapped).sort()) {
    if (IGNORED_AST_KEYS.has(key)) {
      continue;
    }
    normalized[key] = canonicalizeAst(unwrapped[key]);
  }
  return normalized;
}

function serializeCondition(condition: BranchCondition): string {
  return JSON.stringify(canonicalizeAst(condition));
}

function normalizeFilePath(filePath: string): string {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) {
    return '';
  }
  return posixPath.normalize(trimmed.replaceAll('\\', '/'));
}

/** Condition AST passed to {@link BranchHasher.nextHash}. */
export type BranchCondition =
  Expression | readonly [Expression, Expression | null] | null;

export interface BranchHasher {
  /**
   * Computes the deterministic 16-character lowercase hex Branch Hash for a
   * Branch in the current file, disambiguating identical siblings in the same
   * enclosing scope automatically.
   */
  nextHash(
    scopePath: readonly string[],
    kind: BranchKind,
    condition: BranchCondition,
  ): string;
}

/**
 * Creates a per-file Branch Hash generator backed by SHA-256 (`node:crypto`).
 * Normalizes `filePath` once up front and tracks `siblingIndex` per
 * `(scopePath, kind, normalizedCondition)`.
 */
export function createBranchHasher(filePath: string): BranchHasher {
  const normalizedFilePath = normalizeFilePath(filePath);
  const siblingCounts = new Map<string, number>();

  return {
    nextHash(scopePath, kind, condition) {
      const normalizedCondition = serializeCondition(condition);
      const siblingKey = JSON.stringify([scopePath, kind, normalizedCondition]);
      const siblingIndex = siblingCounts.get(siblingKey) ?? 0;
      siblingCounts.set(siblingKey, siblingIndex + 1);

      const payload = JSON.stringify([
        normalizedFilePath,
        scopePath,
        kind,
        normalizedCondition,
        siblingIndex,
      ]);
      return createHash('sha256')
        .update(payload)
        .digest('hex')
        .slice(0, BRANCH_HASH_LENGTH);
    },
  };
}
