export const OBSERVATION_WINDOWS = ['all', '7d', '30d', '90d'] as const;
export type ObservationWindow = (typeof OBSERVATION_WINDOWS)[number];

export type BranchStatus = 'cold' | 'warm';
export type BranchMaturity = 'immature' | 'mature';

export interface WindowCoverage {
  readonly windowDays: number | null;
  readonly observedDays: number;
  readonly isComplete: boolean;
}

export interface EvaluatedBranchRecord<TKind extends string = string> {
  readonly probeId: number;
  readonly branchHash: string;
  readonly kind: TKind;
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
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

export interface FileReportRecord<TKind extends string = string> {
  readonly buildId: string;
  readonly filePath: string;
  readonly generatedAt: number;
  readonly window: ObservationWindow;
  readonly tenant: string | null;
  readonly coverage: WindowCoverage;
  readonly source: string | null;
  readonly branches: readonly EvaluatedBranchRecord<TKind>[];
}
