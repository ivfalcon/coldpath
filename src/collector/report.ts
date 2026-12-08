import type { Probe } from '../core/instrument.ts';
import { isValidBuildId } from '../core/manifest.ts';

export const OBSERVATION_WINDOWS = ['all', '7d', '30d', '90d'] as const;
export type ObservationWindow = (typeof OBSERVATION_WINDOWS)[number];

export type BranchStatus = 'cold' | 'warm';
export type BranchMaturity = 'immature' | 'mature';

export interface WindowCoverage {
  readonly windowDays: number | null;
  readonly observedDays: number;
  readonly isComplete: boolean;
}

export interface EvaluatedBranch extends Probe {
  readonly status: BranchStatus;
  readonly maturity: BranchMaturity;
  readonly firstObservedAt: number;
  readonly lastSeenAt: number | null;
  readonly observedDays: number;
  readonly tenants: readonly string[];
}

export interface FileSummary {
  readonly filePath: string;
  readonly totalBranches: number;
  readonly coldBranches: number;
  readonly matureColdBranches: number;
  readonly warmBranches: number;
}

export interface BuildSummary {
  readonly buildId: string;
  readonly ingestedAt: number;
  readonly probeCount: number;
}

export interface CollectorReport {
  readonly buildId: string | null;
  readonly generatedAt: number;
  readonly window: ObservationWindow;
  readonly tenant: string | null;
  readonly coverage: WindowCoverage;
  readonly builds: readonly BuildSummary[];
  readonly tenants: readonly string[];
  readonly files: readonly FileSummary[];
}

export interface FileReport {
  readonly buildId: string;
  readonly filePath: string;
  readonly generatedAt: number;
  readonly window: ObservationWindow;
  readonly tenant: string | null;
  readonly coverage: WindowCoverage;
  readonly source: string | null;
  readonly branches: readonly EvaluatedBranch[];
}

export interface IngestManifestResult {
  readonly buildId: string;
  readonly probeCount: number;
}

export interface ParsedFlushPayload {
  readonly buildId: string;
  readonly bitset: string;
  readonly tenant: string;
}

export type ParseFlushResult =
  | { readonly ok: true; readonly value: ParsedFlushPayload }
  | {
      readonly ok: false;
      readonly reason: 'invalid-flush';
      readonly message: string;
    };

export interface ReportQuery {
  readonly buildId?: string;
  readonly window: ObservationWindow;
  readonly tenant?: string;
}

export type ParseReportQueryResult =
  | { readonly ok: true; readonly value: ReportQuery }
  | {
      readonly ok: false;
      readonly reason: 'invalid-query';
      readonly message: string;
    };

export interface BranchHitRow {
  readonly branchHash: string;
  readonly tenant: string;
  readonly lastSeenAt: number;
}

export interface BuildProbeRow extends Probe {
  readonly firstObservedAt: number;
}

export interface BuildSnapshot {
  readonly buildId: string;
  readonly probes: readonly BuildProbeRow[];
  readonly hits: readonly BranchHitRow[];
  readonly builds: readonly BuildSummary[];
  readonly allTenants: readonly string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MATURITY_THRESHOLD_DAYS = 7;
const MAX_TENANT_LENGTH = 128;

const WINDOW_DAYS: Readonly<Record<ObservationWindow, number | null>> = {
  all: null,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

const VALID_WINDOWS: ReadonlySet<string> = new Set(OBSERVATION_WINDOWS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isObservationWindow(value: string): value is ObservationWindow {
  return VALID_WINDOWS.has(value);
}

function invalidFlush(message: string): ParseFlushResult {
  return { ok: false, reason: 'invalid-flush', message };
}

export function parseFlushPayload(raw: unknown): ParseFlushResult {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return invalidFlush('Flush JSON is malformed');
    }
  }

  if (!isRecord(parsed)) {
    return invalidFlush('Flush payload must be a JSON object');
  }
  if (!isValidBuildId(parsed['buildId'])) {
    return invalidFlush(
      'Flush buildId must be a non-empty string without surrounding whitespace',
    );
  }
  if (typeof parsed['bitset'] !== 'string') {
    return invalidFlush('Flush bitset must be a Base64url string');
  }

  const rawTenant = parsed['tenant'];
  let tenant = '';
  if (rawTenant !== undefined) {
    if (typeof rawTenant !== 'string') {
      return invalidFlush('Flush tenant must be a string when provided');
    }
    const trimmed = rawTenant.trim();
    if (trimmed.length > MAX_TENANT_LENGTH) {
      return invalidFlush(
        `Flush tenant must be at most ${String(MAX_TENANT_LENGTH)} characters`,
      );
    }
    tenant = trimmed;
  }

  return {
    ok: true,
    value: {
      buildId: parsed['buildId'],
      bitset: parsed['bitset'],
      tenant,
    },
  };
}

export function parseReportQuery(
  searchParams: URLSearchParams,
): ParseReportQueryResult {
  const rawWindow = searchParams.get('window');
  let window: ObservationWindow = 'all';
  if (rawWindow !== null && rawWindow.trim().length > 0) {
    const trimmedWindow = rawWindow.trim();
    if (!isObservationWindow(trimmedWindow)) {
      return {
        ok: false,
        reason: 'invalid-query',
        message: `Invalid window: expected one of ${OBSERVATION_WINDOWS.join(', ')}`,
      };
    }
    window = trimmedWindow;
  }

  const rawBuildId = searchParams.get('buildId');
  let buildId: string | undefined;
  if (rawBuildId !== null) {
    if (!isValidBuildId(rawBuildId)) {
      return {
        ok: false,
        reason: 'invalid-query',
        message:
          'buildId must be a non-empty string without surrounding whitespace',
      };
    }
    buildId = rawBuildId;
  }

  const rawTenant = searchParams.get('tenant');
  let tenant: string | undefined;
  if (rawTenant !== null) {
    const trimmedTenant = rawTenant.trim();
    if (trimmedTenant.length > MAX_TENANT_LENGTH) {
      return {
        ok: false,
        reason: 'invalid-query',
        message: `tenant must be at most ${String(MAX_TENANT_LENGTH)} characters`,
      };
    }
    if (trimmedTenant.length > 0) {
      tenant = trimmedTenant;
    }
  }

  const value: ReportQuery = {
    window,
    ...(buildId !== undefined ? { buildId } : {}),
    ...(tenant !== undefined ? { tenant } : {}),
  };
  return { ok: true, value };
}

function computeObservedDays(firstObservedAt: number, nowMs: number): number {
  return Math.floor(Math.max(0, nowMs - firstObservedAt) / DAY_MS);
}

function computeCoverage(
  probes: readonly BuildProbeRow[],
  window: ObservationWindow,
  nowMs: number,
): WindowCoverage {
  const windowDays = WINDOW_DAYS[window];
  if (probes.length === 0) {
    return {
      windowDays,
      observedDays: 0,
      isComplete: windowDays === null,
    };
  }

  let earliestObservedAt = Number.POSITIVE_INFINITY;
  for (const probe of probes) {
    if (probe.firstObservedAt < earliestObservedAt) {
      earliestObservedAt = probe.firstObservedAt;
    }
  }
  const observedDays = computeObservedDays(earliestObservedAt, nowMs);
  return {
    windowDays,
    observedDays,
    isComplete: windowDays === null || observedDays >= windowDays,
  };
}

function indexHitsByBranch(
  hits: readonly BranchHitRow[],
): Map<string, BranchHitRow[]> {
  const map = new Map<string, BranchHitRow[]>();
  for (const hit of hits) {
    const existing = map.get(hit.branchHash);
    if (existing !== undefined) {
      existing.push(hit);
    } else {
      map.set(hit.branchHash, [hit]);
    }
  }
  return map;
}

function evaluateProbes(
  probes: readonly BuildProbeRow[],
  hitsByBranch: ReadonlyMap<string, readonly BranchHitRow[]>,
  query: ReportQuery,
  nowMs: number,
): EvaluatedBranch[] {
  const windowDays = WINDOW_DAYS[query.window];
  const cutoffMs =
    windowDays !== null
      ? nowMs - windowDays * DAY_MS
      : Number.NEGATIVE_INFINITY;
  const tenantFilter = query.tenant;

  return probes.map((probe) => {
    const branchHits = hitsByBranch.get(probe.branchHash) ?? [];
    let lastSeenAt: number | null = null;
    const windowTenants = new Set<string>();

    for (const hit of branchHits) {
      if (tenantFilter !== undefined && hit.tenant !== tenantFilter) {
        continue;
      }
      if (lastSeenAt === null || hit.lastSeenAt > lastSeenAt) {
        lastSeenAt = hit.lastSeenAt;
      }
      if (hit.tenant.length > 0 && hit.lastSeenAt >= cutoffMs) {
        windowTenants.add(hit.tenant);
      }
    }

    const isWarm = lastSeenAt !== null && lastSeenAt >= cutoffMs;
    const observedDays = computeObservedDays(probe.firstObservedAt, nowMs);
    const maturity: BranchMaturity =
      observedDays >= MATURITY_THRESHOLD_DAYS ? 'mature' : 'immature';

    return {
      probeId: probe.probeId,
      branchHash: probe.branchHash,
      kind: probe.kind,
      filePath: probe.filePath,
      line: probe.line,
      column: probe.column,
      status: isWarm ? 'warm' : 'cold',
      maturity,
      firstObservedAt: probe.firstObservedAt,
      lastSeenAt,
      observedDays,
      tenants: [...windowTenants].sort(),
    };
  });
}

export function emptyReport(
  query: ReportQuery,
  nowMs: number,
): CollectorReport {
  return {
    buildId: null,
    generatedAt: nowMs,
    window: query.window,
    tenant: query.tenant ?? null,
    coverage: computeCoverage([], query.window, nowMs),
    builds: [],
    tenants: [],
    files: [],
  };
}

export function buildReport(
  snapshot: BuildSnapshot,
  query: ReportQuery,
  nowMs: number,
): CollectorReport {
  const hitsByBranch = indexHitsByBranch(snapshot.hits);
  const evaluated = evaluateProbes(snapshot.probes, hitsByBranch, query, nowMs);

  const byFile = new Map<
    string,
    {
      totalBranches: number;
      coldBranches: number;
      matureColdBranches: number;
      warmBranches: number;
    }
  >();

  for (const branch of evaluated) {
    let summary = byFile.get(branch.filePath);
    if (summary === undefined) {
      summary = {
        totalBranches: 0,
        coldBranches: 0,
        matureColdBranches: 0,
        warmBranches: 0,
      };
      byFile.set(branch.filePath, summary);
    }
    summary.totalBranches += 1;
    if (branch.status === 'warm') {
      summary.warmBranches += 1;
    } else {
      summary.coldBranches += 1;
      if (branch.maturity === 'mature') {
        summary.matureColdBranches += 1;
      }
    }
  }

  const files: FileSummary[] = [...byFile.entries()]
    .map(([filePath, counts]) => ({ filePath, ...counts }))
    .sort(
      (a, b) =>
        b.coldBranches - a.coldBranches || a.filePath.localeCompare(b.filePath),
    );

  return {
    buildId: snapshot.buildId,
    generatedAt: nowMs,
    window: query.window,
    tenant: query.tenant ?? null,
    coverage: computeCoverage(snapshot.probes, query.window, nowMs),
    builds: snapshot.builds,
    tenants: snapshot.allTenants,
    files,
  };
}

export function buildFileReport(
  snapshot: BuildSnapshot,
  filePath: string,
  source: string | null,
  query: ReportQuery,
  nowMs: number,
): FileReport {
  const fileProbes = snapshot.probes.filter(
    (probe) => probe.filePath === filePath,
  );
  const hitsByBranch = indexHitsByBranch(snapshot.hits);
  const branches = evaluateProbes(fileProbes, hitsByBranch, query, nowMs);

  return {
    buildId: snapshot.buildId,
    filePath,
    generatedAt: nowMs,
    window: query.window,
    tenant: query.tenant ?? null,
    coverage: computeCoverage(snapshot.probes, query.window, nowMs),
    source,
    branches,
  };
}
