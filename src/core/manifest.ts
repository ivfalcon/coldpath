import { createHash } from 'node:crypto';

import { isValidBranchHash } from './branch-hash.ts';
import { BRANCH_KINDS, type BranchKind, type Probe } from './instrument.ts';

export const MANIFEST_VERSION = 1;
export const DEFAULT_MANIFEST_PATH = '.coldpath/manifest.json';

const BUILD_ID_LENGTH = 16;
const VALID_BRANCH_KINDS: ReadonlySet<string> = new Set(BRANCH_KINDS);

export interface Manifest {
  readonly version: typeof MANIFEST_VERSION;
  readonly buildId: string;
  readonly probes: readonly Probe[];
}

export interface BuildManifestOptions {
  /**
   * Explicit Build ID overriding the content-derived 16-character hex hash.
   * Must be a non-empty string without leading or trailing whitespace.
   */
  readonly buildId?: string;
}

export type ParseManifestResult =
  | { readonly ok: true; readonly value: Manifest }
  | {
      readonly ok: false;
      readonly reason: 'invalid-manifest';
      readonly message: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isBranchKind(value: string): value is BranchKind {
  return VALID_BRANCH_KINDS.has(value);
}

/** Returns `true` when `value` is a non-empty Build ID without surrounding whitespace. */
export function isValidBuildId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.trim() === value
  );
}

function parseProbeAt(
  entry: unknown,
  expectedIndex: number,
):
  | { readonly ok: true; readonly value: Probe }
  | { readonly ok: false; readonly message: string } {
  if (!isRecord(entry)) {
    return {
      ok: false,
      message: `Expected probe object at index ${String(expectedIndex)}`,
    };
  }

  const { probeId, branchHash, kind, filePath, line, column } = entry;
  if (probeId !== expectedIndex) {
    return {
      ok: false,
      message: `Expected contiguous probeId ${String(expectedIndex)}, received ${String(probeId)}`,
    };
  }
  if (typeof branchHash !== 'string' || !isValidBranchHash(branchHash)) {
    return {
      ok: false,
      message: `Invalid branchHash at probeId ${String(expectedIndex)}`,
    };
  }
  if (typeof kind !== 'string' || !isBranchKind(kind)) {
    return {
      ok: false,
      message: `Invalid branch kind at probeId ${String(expectedIndex)}`,
    };
  }
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    return {
      ok: false,
      message: `Invalid filePath at probeId ${String(expectedIndex)}`,
    };
  }
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
    return {
      ok: false,
      message: `Invalid line at probeId ${String(expectedIndex)}`,
    };
  }
  if (
    typeof column !== 'number' ||
    !Number.isSafeInteger(column) ||
    column < 0
  ) {
    return {
      ok: false,
      message: `Invalid column at probeId ${String(expectedIndex)}`,
    };
  }

  return {
    ok: true,
    value: {
      probeId,
      branchHash,
      kind,
      filePath,
      line,
      column,
    },
  };
}

function deriveBuildId(sortedProbes: readonly Probe[]): string {
  const canonicalPayload = JSON.stringify([
    MANIFEST_VERSION,
    sortedProbes.map((probe) => [
      probe.probeId,
      probe.branchHash,
      probe.kind,
      probe.filePath,
      probe.line,
      probe.column,
    ]),
  ]);
  return createHash('sha256')
    .update(canonicalPayload)
    .digest('hex')
    .slice(0, BUILD_ID_LENGTH);
}

/**
 * Builds a deterministic Manifest sorted by `probeId` (`0..N-1`).
 * Derives a 16-character lowercase hex `buildId` from the canonical probe list
 * unless `options.buildId` is provided.
 * Throws `RangeError` if `options.buildId` is blank/invalid or if `probes` do
 * not form a valid contiguous `0..N-1` `probeId` sequence.
 */
export function buildManifest(
  probes: readonly Probe[],
  options?: BuildManifestOptions,
): Manifest {
  if (options?.buildId !== undefined && !isValidBuildId(options.buildId)) {
    throw new RangeError(
      'buildId must be a non-empty string without leading or trailing whitespace',
    );
  }

  const sortedCopy = [...probes].sort((a, b) => a.probeId - b.probeId);
  const validatedProbes: Probe[] = [];
  for (let index = 0; index < sortedCopy.length; index += 1) {
    const parsed = parseProbeAt(sortedCopy[index], index);
    if (!parsed.ok) {
      throw new RangeError(parsed.message);
    }
    validatedProbes.push(parsed.value);
  }

  const buildId = options?.buildId ?? deriveBuildId(validatedProbes);
  return {
    version: MANIFEST_VERSION,
    buildId,
    probes: validatedProbes,
  };
}

function invalidManifest(message: string): ParseManifestResult {
  return {
    ok: false,
    reason: 'invalid-manifest',
    message,
  };
}

/**
 * Strictly parses and validates an untrusted Manifest JSON string or object.
 * Never throws; rejects the whole payload if `version`, `buildId`, contiguous
 * `0..N-1` `probeId` ordering, or any `Probe` field is invalid.
 */
export function parseManifest(input: unknown): ParseManifestResult {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return invalidManifest('Manifest JSON is malformed');
    }
  }

  if (!isRecord(raw)) {
    return invalidManifest('Manifest must be a JSON object');
  }
  if (raw['version'] !== MANIFEST_VERSION) {
    return invalidManifest(
      `Unsupported manifest version: expected ${String(MANIFEST_VERSION)}`,
    );
  }
  if (!isValidBuildId(raw['buildId'])) {
    return invalidManifest(
      'Manifest buildId must be a non-empty string without surrounding whitespace',
    );
  }
  if (!Array.isArray(raw['probes'])) {
    return invalidManifest('Manifest probes must be an array');
  }

  const parsedProbes: Probe[] = [];
  for (let index = 0; index < raw['probes'].length; index += 1) {
    const parsed = parseProbeAt(raw['probes'][index], index);
    if (!parsed.ok) {
      return invalidManifest(parsed.message);
    }
    parsedProbes.push(parsed.value);
  }

  return {
    ok: true,
    value: {
      version: MANIFEST_VERSION,
      buildId: raw['buildId'],
      probes: parsedProbes,
    },
  };
}
