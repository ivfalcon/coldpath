import path from 'node:path';

import MagicString from 'magic-string';

import { instrument, type Probe, type SourceMap } from '../core/instrument.ts';
import {
  buildManifest,
  isValidBuildId,
  type Manifest,
} from '../core/manifest.ts';

const DEFAULT_MANIFEST_PATH = '.coldpath/manifest.json';
const BUILD_ID_PLACEHOLDER = '__COLDPATH_BUILD_ID__';
const PROBE_COUNT_PLACEHOLDER = '__COLDPATH_PROBE_COUNT__';
const METADATA_PLACEHOLDER_PATTERN =
  /(?<![\w$])(__COLDPATH_BUILD_ID__|__COLDPATH_PROBE_COUNT__)(?![\w$])/g;

const SUPPORTED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.mts',
]);

const DEFAULT_EXCLUDE_PATTERNS: readonly (string | RegExp)[] = [
  '**/node_modules/**',
  '**/*.test.*',
  '**/*.spec.*',
];

const ASSET_QUERY_KEYS: ReadonlySet<string> = new Set([
  'raw',
  'url',
  'inline',
  'worker',
  'sharedworker',
]);

/** File-matching pattern: a POSIX glob string, a `RegExp`, or an array of either. */
export type FilterPattern = string | RegExp | readonly (string | RegExp)[];

/** Configuration options for the `coldpath` bundler plugin and `BuildSession`. */
export interface ColdpathPluginOptions {
  /**
   * Files to instrument. Defaults to `true` (all project JS/TS/JSX/TSX/MJS/MTS files).
   * Pass `[]` to match nothing, or a glob/`RegExp` pattern to scope instrumentation.
   */
  readonly include?: true | FilterPattern;
  /**
   * Additional files to exclude, appended onto the default exclusions
   * (`node_modules`, `*.test.*`, `*.spec.*`).
   */
  readonly exclude?: FilterPattern;
  /** Explicit Build ID overriding the content-derived manifest hash. */
  readonly buildId?: string;
  /** Output path for the emitted Manifest JSON, relative to `root`. Defaults to `.coldpath/manifest.json`. */
  readonly manifestPath?: string;
  /** Project root used to compute relative `filePath` entries and resolve `manifestPath`. Defaults to `process.cwd()`. */
  readonly root?: string;
}

/** Discriminated outcome of instrumenting a single module in a build session. */
export type TransformFileResult =
  | { readonly action: 'skip' }
  | {
      readonly action: 'transform';
      readonly code: string;
      readonly map: SourceMap;
    }
  | { readonly action: 'warn'; readonly message: string };

/** Build-level metadata injected into emitted bundles for the runtime. */
export interface BuildMetadata {
  readonly buildId: string;
  readonly probeCount: number;
}

/** Output of `injectBuildMetadata()` when at least one placeholder was replaced. */
export interface InjectMetadataResult {
  readonly code: string;
  readonly map: SourceMap;
}

/** Pure per-build instrumentation session shared across all bundler adapters. */
export interface BuildSession {
  /** Sets the fallback project root when `options.root` was not explicitly provided. Preserved across `reset()`. */
  setDefaultRoot(root: string): void;
  /** Sets the fallback Build ID when `options.buildId` was not explicitly provided. Preserved across `reset()`. */
  setDefaultBuildId(buildId: string): void;
  /** Returns the resolved absolute path where the Manifest JSON should be written. */
  getManifestPath(): string;
  /** Returns `true` if `rawId` should be instrumented according to `include`/`exclude` and bundler query rules. */
  shouldInstrument(rawId: string): boolean;
  /** Instruments a single module, assigning contiguous `probeId` values across the build. */
  transformFile(code: string, rawId: string): TransformFileResult;
  /** Returns the current Manifest for all probes accumulated so far in this build. */
  getManifest(): Manifest;
  /** Resets accumulated probes for a fresh build while preserving configured options and bundler defaults. */
  reset(): void;
}

function assertNonBlankString(value: string, name: string): void {
  if (value.trim().length === 0) {
    throw new RangeError(`${name} must be a non-empty string`);
  }
}

function assertValidBuildId(value: string): void {
  if (!isValidBuildId(value)) {
    throw new RangeError(
      'buildId must be a non-empty string without leading or trailing whitespace',
    );
  }
}

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join(path.posix.sep);
}

function resolveProjectPath(
  root: string,
  cleanId: string,
): {
  readonly absPosix: string;
  readonly relPosix: string | null;
} {
  const absPath = path.resolve(root, cleanId);
  const relNative = path.relative(root, absPath);
  const isInsideRoot =
    relNative.length > 0 &&
    relNative !== '..' &&
    !relNative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relNative);
  return {
    absPosix: toPosixPath(absPath),
    relPosix: isInsideRoot ? toPosixPath(relNative) : null,
  };
}

function normalizePattern(
  pattern: FilterPattern | undefined,
): readonly (string | RegExp)[] {
  if (pattern === undefined) {
    return [];
  }
  if (typeof pattern === 'string' || pattern instanceof RegExp) {
    return [pattern];
  }
  return pattern;
}

function stripIdQueryAndHash(rawId: string): {
  readonly cleanId: string;
  readonly hasAssetQuery: boolean;
} {
  const hashIndex = rawId.indexOf('#');
  const withoutHash = hashIndex === -1 ? rawId : rawId.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf('?');
  if (queryIndex === -1) {
    return { cleanId: withoutHash, hasAssetQuery: false };
  }

  const cleanId = withoutHash.slice(0, queryIndex);
  const query = withoutHash.slice(queryIndex + 1);
  const params = new URLSearchParams(query);
  for (const key of params.keys()) {
    if (ASSET_QUERY_KEYS.has(key)) {
      return { cleanId, hasAssetQuery: true };
    }
  }
  return { cleanId, hasAssetQuery: false };
}

function matchesSinglePattern(
  pattern: string | RegExp,
  relPosix: string | null,
  absPosix: string,
): boolean {
  if (typeof pattern === 'string') {
    if (relPosix !== null && path.posix.matchesGlob(relPosix, pattern)) {
      return true;
    }
    return path.posix.matchesGlob(absPosix, pattern);
  }

  if (relPosix !== null) {
    pattern.lastIndex = 0;
    if (pattern.test(relPosix)) {
      return true;
    }
  }
  pattern.lastIndex = 0;
  return pattern.test(absPosix);
}

function matchesAnyPattern(
  patterns: readonly (string | RegExp)[],
  relPosix: string | null,
  absPosix: string,
): boolean {
  for (const pattern of patterns) {
    if (matchesSinglePattern(pattern, relPosix, absPosix)) {
      return true;
    }
  }
  return false;
}

/**
 * Creates a pure `BuildSession` managing file filtering, contiguous `probeId`
 * allocation, and Manifest assembly across a multi-file build.
 * Throws `RangeError` if `buildId`, `manifestPath`, or `root` is blank/invalid.
 */
export function createBuildSession(
  options?: ColdpathPluginOptions,
): BuildSession {
  if (options?.buildId !== undefined) {
    assertValidBuildId(options.buildId);
  }
  if (options?.manifestPath !== undefined) {
    assertNonBlankString(options.manifestPath, 'manifestPath');
  }
  if (options?.root !== undefined) {
    assertNonBlankString(options.root, 'root');
  }

  const explicitRoot =
    options?.root !== undefined ? path.resolve(options.root) : undefined;
  const explicitBuildId = options?.buildId;
  const manifestPathOption = options?.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const includeAll = options?.include === undefined || options.include === true;
  const includePatterns = includeAll ? [] : normalizePattern(options.include);
  const excludePatterns: readonly (string | RegExp)[] = [
    ...DEFAULT_EXCLUDE_PATTERNS,
    ...normalizePattern(options?.exclude),
  ];

  let defaultRoot = path.resolve(process.cwd());
  let defaultBuildId: string | undefined;
  let probes: Probe[] = [];
  let nextProbeId = 0;
  let cachedManifest: Manifest | null = null;

  function effectiveRoot(): string {
    return explicitRoot ?? defaultRoot;
  }

  function toManifestFilePath(rawId: string): string {
    const { cleanId } = stripIdQueryAndHash(rawId);
    const { relPosix, absPosix } = resolveProjectPath(effectiveRoot(), cleanId);
    return relPosix ?? absPosix;
  }

  return {
    setDefaultRoot(root: string): void {
      assertNonBlankString(root, 'root');
      defaultRoot = path.resolve(root);
    },

    setDefaultBuildId(buildId: string): void {
      assertValidBuildId(buildId);
      defaultBuildId = buildId;
      cachedManifest = null;
    },

    getManifestPath(): string {
      return path.resolve(effectiveRoot(), manifestPathOption);
    },

    shouldInstrument(rawId: string): boolean {
      if (rawId.length === 0 || rawId.startsWith('\0')) {
        return false;
      }

      const { cleanId, hasAssetQuery } = stripIdQueryAndHash(rawId);
      if (hasAssetQuery) {
        return false;
      }

      const ext = path.extname(cleanId).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        return false;
      }

      const { relPosix, absPosix } = resolveProjectPath(
        effectiveRoot(),
        cleanId,
      );

      if (matchesAnyPattern(excludePatterns, relPosix, absPosix)) {
        return false;
      }

      if (includeAll) {
        return relPosix !== null;
      }

      return matchesAnyPattern(includePatterns, relPosix, absPosix);
    },

    transformFile(code: string, rawId: string): TransformFileResult {
      const filePath = toManifestFilePath(rawId);
      const result = instrument(code, filePath, { startProbeId: nextProbeId });
      if (!result.ok) {
        const detail = result.errors[0]?.message ?? 'parse error';
        return {
          action: 'warn',
          message: `coldpath: skipped "${filePath}" due to parse error: ${detail}`,
        };
      }

      if (result.value.probes.length === 0) {
        return { action: 'skip' };
      }

      probes.push(...result.value.probes);
      nextProbeId += result.value.probes.length;
      cachedManifest = null;

      return {
        action: 'transform',
        code: result.value.code,
        map: result.value.map,
      };
    },

    getManifest(): Manifest {
      if (cachedManifest === null) {
        const effectiveBuildId = explicitBuildId ?? defaultBuildId;
        cachedManifest = buildManifest(
          probes,
          effectiveBuildId !== undefined
            ? { buildId: effectiveBuildId }
            : undefined,
        );
      }
      return cachedManifest;
    },

    reset(): void {
      probes = [];
      nextProbeId = 0;
      cachedManifest = null;
    },
  };
}

/**
 * Replaces `__COLDPATH_BUILD_ID__` and `__COLDPATH_PROBE_COUNT__` placeholders
 * in an emitted chunk with concrete build metadata.
 * Returns `null` when no exact placeholder identifier is present.
 */
export function injectBuildMetadata(
  code: string,
  metadata: BuildMetadata,
): InjectMetadataResult | null {
  if (
    !code.includes(BUILD_ID_PLACEHOLDER) &&
    !code.includes(PROBE_COUNT_PLACEHOLDER)
  ) {
    return null;
  }

  const buildIdLiteral = JSON.stringify(metadata.buildId);
  const probeCountLiteral = String(metadata.probeCount);
  const magic = new MagicString(code);
  let replaced = false;

  METADATA_PLACEHOLDER_PATTERN.lastIndex = 0;
  for (const match of code.matchAll(METADATA_PLACEHOLDER_PATTERN)) {
    const start = match.index;
    const token = match[0];
    const replacement =
      token === BUILD_ID_PLACEHOLDER ? buildIdLiteral : probeCountLiteral;
    magic.overwrite(start, start + token.length, replacement);
    replaced = true;
  }

  if (!replaced) {
    return null;
  }

  const rawMap = magic.generateMap({ hires: 'boundary' });
  return {
    code: magic.toString(),
    map: {
      version: rawMap.version,
      sources: rawMap.sources,
      names: rawMap.names,
      mappings: rawMap.mappings,
    },
  };
}
