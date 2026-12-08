import {
  OBSERVATION_WINDOWS,
  type BuildSummary,
  type EvaluatedBranchRecord,
  type FileSummary,
  type ObservationWindow,
} from '../report-types.ts';

type EvaluatedBranch = EvaluatedBranchRecord;

export interface ViewerHashState {
  readonly file: string | null;
  readonly window: ObservationWindow;
  readonly buildId: string | null;
  readonly tenant: string | null;
  readonly line: number | null;
}

export interface LegendFilterState {
  readonly mature: boolean;
  readonly provisional: boolean;
  readonly warm: boolean;
}

export const DEFAULT_LEGEND_FILTERS: LegendFilterState = {
  mature: true,
  provisional: true,
  warm: true,
};

const VALID_WINDOWS: ReadonlySet<string> = new Set(OBSERVATION_WINDOWS);

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export function buildBuildSelectOptions(
  builds: readonly BuildSummary[],
  latestBuildId: string | null,
): readonly SelectOption[] {
  if (builds.length === 1) {
    const only = builds[0];
    if (only !== undefined) {
      return [
        {
          value: '',
          label: `${only.buildId} (latest · ${String(only.probeCount)} probes)`,
        },
      ];
    }
  }

  const effectiveLatest = builds[0]?.buildId ?? latestBuildId;
  return [
    {
      value: '',
      label:
        effectiveLatest !== null
          ? `Latest (${effectiveLatest})`
          : 'Latest build',
    },
    ...builds.map((build) => ({
      value: build.buildId,
      label: `${build.buildId} (${String(build.probeCount)} probes)`,
    })),
  ];
}

export function isObservationWindow(value: string): value is ObservationWindow {
  return VALID_WINDOWS.has(value);
}

function readNonEmptyParam(
  params: URLSearchParams,
  key: string,
): string | null {
  const raw = params.get(key);
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readPositiveIntegerParam(
  params: URLSearchParams,
  key: string,
): number | null {
  const raw = readNonEmptyParam(params, key);
  if (raw === null || !/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

export function parseViewerHash(hash: string): ViewerHashState {
  const query = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(query);

  const rawWindow = readNonEmptyParam(params, 'window');
  const window: ObservationWindow =
    rawWindow !== null && isObservationWindow(rawWindow) ? rawWindow : 'all';

  return {
    file: readNonEmptyParam(params, 'file'),
    window,
    buildId: readNonEmptyParam(params, 'build'),
    tenant: readNonEmptyParam(params, 'tenant'),
    line: readPositiveIntegerParam(params, 'line'),
  };
}

export function serializeViewerHash(state: ViewerHashState): string {
  const params = new URLSearchParams();
  if (state.file !== null && state.file.trim().length > 0) {
    params.set('file', state.file.trim());
  }
  if (state.window !== 'all') {
    params.set('window', state.window);
  }
  if (state.buildId !== null && state.buildId.trim().length > 0) {
    params.set('build', state.buildId.trim());
  }
  if (state.tenant !== null && state.tenant.trim().length > 0) {
    params.set('tenant', state.tenant.trim());
  }
  if (
    state.line !== null &&
    Number.isSafeInteger(state.line) &&
    state.line >= 1
  ) {
    params.set('line', String(state.line));
  }

  const encoded = params.toString();
  return encoded.length > 0 ? `#${encoded}` : '';
}

export interface FileFilterOptions {
  readonly onlyCold: boolean;
  readonly search: string;
}

export function filterFiles(
  files: readonly FileSummary[],
  options: FileFilterOptions,
): readonly FileSummary[] {
  const needle = options.search.trim().toLowerCase();
  return files.filter((file) => {
    if (options.onlyCold && file.coldBranches === 0) {
      return false;
    }
    if (needle.length > 0 && !file.filePath.toLowerCase().includes(needle)) {
      return false;
    }
    return true;
  });
}

export type LineStatus =
  'none' | 'warm' | 'cold-immature' | 'cold-mature' | 'mixed';

export interface SourceLineGroup {
  readonly lineNumber: number;
  readonly text: string;
  readonly probes: readonly EvaluatedBranch[];
  readonly status: LineStatus;
  readonly coldCount: number;
  readonly matureColdCount: number;
  readonly immatureColdCount: number;
  readonly warmCount: number;
  readonly hasColdImplicitElse: boolean;
}

export interface GroupedSourceLines {
  readonly lines: readonly SourceLineGroup[];
  readonly unmappedBranches: readonly EvaluatedBranch[];
}

export interface TriageItem {
  readonly branch: EvaluatedBranch;
  readonly lineNumber: number;
  readonly snippet: string;
  readonly isMixedLine: boolean;
  readonly coldCountOnLine: number;
  readonly totalBranchesOnLine: number;
}

function classifyLineStatus(
  coldCount: number,
  matureColdCount: number,
  warmCount: number,
): LineStatus {
  if (coldCount === 0 && warmCount === 0) {
    return 'none';
  }
  if (coldCount === 0) {
    return 'warm';
  }
  if (warmCount > 0) {
    return 'mixed';
  }
  return matureColdCount > 0 ? 'cold-mature' : 'cold-immature';
}

export function groupBranchesByLine(
  source: string,
  branches: readonly EvaluatedBranch[],
): GroupedSourceLines {
  const rawLines = source.split(/\r?\n/);
  const byLine = new Map<number, EvaluatedBranch[]>();
  const unmappedBranches: EvaluatedBranch[] = [];

  for (const branch of branches) {
    if (branch.line < 1 || branch.line > rawLines.length) {
      unmappedBranches.push(branch);
      continue;
    }
    const existing = byLine.get(branch.line);
    if (existing !== undefined) {
      existing.push(branch);
    } else {
      byLine.set(branch.line, [branch]);
    }
  }

  const lines: SourceLineGroup[] = rawLines.map((text, index) => {
    const lineNumber = index + 1;
    const probes = (byLine.get(lineNumber) ?? []).sort(
      (a, b) => a.column - b.column || a.probeId - b.probeId,
    );

    let coldCount = 0;
    let matureColdCount = 0;
    let immatureColdCount = 0;
    let warmCount = 0;
    let hasColdImplicitElse = false;

    for (const probe of probes) {
      if (probe.status === 'warm') {
        warmCount += 1;
      } else {
        coldCount += 1;
        if (probe.maturity === 'mature') {
          matureColdCount += 1;
        } else {
          immatureColdCount += 1;
        }
        if (probe.kind === 'if-implicit-else') {
          hasColdImplicitElse = true;
        }
      }
    }

    return {
      lineNumber,
      text,
      probes,
      status: classifyLineStatus(coldCount, matureColdCount, warmCount),
      coldCount,
      matureColdCount,
      immatureColdCount,
      warmCount,
      hasColdImplicitElse,
    };
  });

  unmappedBranches.sort(
    (a, b) => a.line - b.line || a.column - b.column || a.probeId - b.probeId,
  );

  return { lines, unmappedBranches };
}

export function buildTriageQueue(
  grouped: GroupedSourceLines,
  filters: LegendFilterState = DEFAULT_LEGEND_FILTERS,
): readonly TriageItem[] {
  const items: TriageItem[] = [];

  for (const line of grouped.lines) {
    if (line.coldCount === 0) {
      continue;
    }
    const snippet = line.text.trim();
    for (const branch of line.probes) {
      if (branch.status !== 'cold') {
        continue;
      }
      if (branch.maturity === 'mature' && !filters.mature) {
        continue;
      }
      if (branch.maturity === 'immature' && !filters.provisional) {
        continue;
      }
      items.push({
        branch,
        lineNumber: line.lineNumber,
        snippet,
        isMixedLine: line.status === 'mixed',
        coldCountOnLine: line.coldCount,
        totalBranchesOnLine: line.probes.length,
      });
    }
  }

  items.sort((a, b) => {
    const aMature = a.branch.maturity === 'mature' ? 0 : 1;
    const bMature = b.branch.maturity === 'mature' ? 0 : 1;
    if (aMature !== bMature) {
      return aMature - bMature;
    }
    if (a.branch.observedDays !== b.branch.observedDays) {
      return b.branch.observedDays - a.branch.observedDays;
    }
    return (
      a.lineNumber - b.lineNumber ||
      a.branch.column - b.branch.column ||
      a.branch.probeId - b.branch.probeId
    );
  });

  return items;
}

export function isLineVisibleForFilters(
  line: SourceLineGroup,
  filters: LegendFilterState,
): boolean {
  if (line.probes.length === 0) {
    return true;
  }
  if (line.matureColdCount > 0 && filters.mature) {
    return true;
  }
  if (line.immatureColdCount > 0 && filters.provisional) {
    return true;
  }
  if (line.warmCount > 0 && filters.warm) {
    return true;
  }
  return false;
}

export function findAdjacentColdLine(
  lines: readonly SourceLineGroup[],
  currentLine: number | null,
  direction: 'next' | 'previous',
  filters: LegendFilterState = DEFAULT_LEGEND_FILTERS,
): number | null {
  const coldLineNumbers = lines
    .filter((line) => {
      if (line.coldCount === 0) {
        return false;
      }
      return (
        (line.matureColdCount > 0 && filters.mature) ||
        (line.immatureColdCount > 0 && filters.provisional)
      );
    })
    .map((line) => line.lineNumber);

  if (coldLineNumbers.length === 0) {
    return null;
  }

  const firstCold = coldLineNumbers[0];
  const lastCold = coldLineNumbers[coldLineNumbers.length - 1];
  if (firstCold === undefined || lastCold === undefined) {
    return null;
  }

  if (currentLine === null) {
    return direction === 'next' ? firstCold : lastCold;
  }

  if (direction === 'next') {
    const next = coldLineNumbers.find((line) => line > currentLine);
    return next ?? firstCold;
  }

  for (let i = coldLineNumbers.length - 1; i >= 0; i -= 1) {
    const candidate = coldLineNumbers[i];
    if (candidate !== undefined && candidate < currentLine) {
      return candidate;
    }
  }
  return lastCold;
}

export const TABLE_SORT_COLUMNS = [
  'line',
  'kind',
  'status',
  'maturity',
  'observedDays',
  'lastSeenAt',
  'tenants',
] as const;

export type TableSortColumn = (typeof TABLE_SORT_COLUMNS)[number];

const VALID_TABLE_SORT_COLUMNS: ReadonlySet<string> = new Set(
  TABLE_SORT_COLUMNS,
);

export function isTableSortColumn(value: string): value is TableSortColumn {
  return VALID_TABLE_SORT_COLUMNS.has(value);
}

export type TableSortDirection = 'asc' | 'desc';

export interface TableSortState {
  readonly column: TableSortColumn;
  readonly direction: TableSortDirection;
}

function compareLocation(a: EvaluatedBranch, b: EvaluatedBranch): number {
  return a.line - b.line || a.column - b.column || a.probeId - b.probeId;
}

function compareByColumn(
  a: EvaluatedBranch,
  b: EvaluatedBranch,
  column: TableSortColumn,
): number {
  switch (column) {
    case 'line':
      return compareLocation(a, b);
    case 'kind':
      return a.kind.localeCompare(b.kind);
    case 'status':
      return a.status.localeCompare(b.status);
    case 'maturity':
      return a.maturity.localeCompare(b.maturity);
    case 'observedDays':
      return a.observedDays - b.observedDays;
    case 'lastSeenAt':
      return (a.lastSeenAt ?? -1) - (b.lastSeenAt ?? -1);
    case 'tenants':
      return a.tenants.join(', ').localeCompare(b.tenants.join(', '));
  }
}

export function sortBranchesForTable(
  branches: readonly EvaluatedBranch[],
  sort: TableSortState,
): readonly EvaluatedBranch[] {
  const factor = sort.direction === 'asc' ? 1 : -1;
  return [...branches].sort((a, b) => {
    const primary = compareByColumn(a, b, sort.column);
    if (primary !== 0) {
      return primary * factor;
    }
    return compareLocation(a, b);
  });
}
