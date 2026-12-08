import type {
  EvaluatedBranchRecord,
  FileSummary,
  ObservationWindow,
  WindowCoverage,
} from '../report-types.ts';
import {
  DEFAULT_LEGEND_FILTERS,
  isLineVisibleForFilters,
  sortBranchesForTable,
  type GroupedSourceLines,
  type LegendFilterState,
  type SourceLineGroup,
  type TableSortColumn,
  type TableSortState,
  type TriageItem,
} from './state.ts';

type EvaluatedBranch = EvaluatedBranchRecord;

const MATURITY_THRESHOLD_DAYS = 7;

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatWindowLabel(window: ObservationWindow): string {
  switch (window) {
    case '7d':
      return 'last 7 days';
    case '30d':
      return 'last 30 days';
    case '90d':
      return 'last 90 days';
    case 'all':
      return 'all time';
  }
}

export function describeBranchKind(kind: string): string {
  switch (kind) {
    case 'if-consequent':
      return 'if body';
    case 'if-alternate':
      return 'else block';
    case 'if-implicit-else':
      return 'false path (if skipped)';
    case 'switch-case':
      return 'switch case';
    case 'switch-default':
      return 'default case';
    case 'catch':
      return 'catch block';
    case 'ternary-consequent':
      return 'ternary true branch';
    case 'ternary-alternate':
      return 'ternary false branch';
    case 'logical-and':
      return 'right side of &&';
    case 'logical-or':
      return 'right side of ||';
    case 'nullish-coalescing':
      return 'right side of ??';
    default:
      return kind.replaceAll('-', ' ');
  }
}

function capitalize(text: string): string {
  if (text.length === 0) {
    return text;
  }
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function formatDayCount(days: number): string {
  return days === 1 ? '1 day' : `${String(days)} days`;
}

function formatTimestamp(timestampMs: number | null): string {
  if (timestampMs === null) {
    return 'Never';
  }
  return DATE_TIME_FORMATTER.format(new Date(timestampMs));
}

function renderStateGlyph(state: 'mature' | 'provisional' | 'warm'): string {
  if (state === 'mature') {
    return '<span class="state-glyph" aria-hidden="true"><span class="glyph-mature"></span></span>';
  }
  if (state === 'provisional') {
    return '<span class="state-glyph" aria-hidden="true"><span class="glyph-provisional"></span></span>';
  }
  return '<span class="state-glyph" aria-hidden="true"><span class="glyph-warm">&#x2713;</span></span>';
}

function formatBranchStateTag(branch: EvaluatedBranch): string {
  if (branch.status === 'warm') {
    return `<span class="state-tag state-tag--warm">${renderStateGlyph('warm')}<span>Ran</span></span>`;
  }
  if (branch.maturity === 'mature') {
    return `<span class="state-tag state-tag--mature">${renderStateGlyph('mature')}<span>Never ran</span></span>`;
  }
  return `<span class="state-tag state-tag--provisional">${renderStateGlyph('provisional')}<span>Provisional</span></span>`;
}

function renderSevenSegmentMeter(
  observedDays: number,
  variant: 'mature' | 'provisional' | 'warm',
): string {
  const clamped = Math.max(
    0,
    Math.min(MATURITY_THRESHOLD_DAYS, Math.floor(observedDays)),
  );
  const ticks: string[] = [];
  for (let i = 0; i < MATURITY_THRESHOLD_DAYS; i += 1) {
    const filledClass = i < clamped ? 'is-filled' : 'is-empty';
    ticks.push(`<span class="confidence-seg ${filledClass}"></span>`);
  }
  const valueLabel =
    observedDays >= MATURITY_THRESHOLD_DAYS
      ? `${String(observedDays)}d`
      : `${String(observedDays)}/${String(MATURITY_THRESHOLD_DAYS)}d`;
  const ariaLabel =
    observedDays >= MATURITY_THRESHOLD_DAYS
      ? `Reliable: observed ${formatDayCount(observedDays)}`
      : `Provisional: observed ${String(observedDays)} of ${String(MATURITY_THRESHOLD_DAYS)} days`;

  return (
    `<span class="confidence-meter confidence-meter--${variant}" role="img" aria-label="${escapeHtml(ariaLabel)}">` +
    `<span class="confidence-ticks" aria-hidden="true">${ticks.join('')}</span>` +
    `<span class="confidence-value tabular-nums">${escapeHtml(valueLabel)}</span>` +
    `</span>`
  );
}

export function formatBranchSentence(branch: EvaluatedBranch): string {
  const kindLabel = capitalize(describeBranchKind(branch.kind));
  if (branch.status === 'warm') {
    const tenantPart =
      branch.tenants.length > 0
        ? ` (${branch.tenants.length === 1 ? 'tenant' : 'tenants'}: ${branch.tenants.join(', ')})`
        : '';
    return `${kindLabel} ran. Last seen ${formatTimestamp(branch.lastSeenAt)}${tenantPart}.`;
  }
  if (branch.maturity === 'mature') {
    return `${kindLabel} did not run once in ${formatDayCount(branch.observedDays)} of observation. Reliable dead-code candidate.`;
  }
  const remaining = Math.max(1, MATURITY_THRESHOLD_DAYS - branch.observedDays);
  return `${kindLabel} has not run yet (${String(branch.observedDays)} of ${String(MATURITY_THRESHOLD_DAYS)} days observed). Needs ${formatDayCount(remaining)} more before it is reliable.`;
}

function getLineWorstColdVariant(
  line: SourceLineGroup,
): 'mature' | 'provisional' | 'warm' {
  if (line.matureColdCount > 0) {
    return 'mature';
  }
  if (line.immatureColdCount > 0) {
    return 'provisional';
  }
  return 'warm';
}

function formatGutterLabel(line: SourceLineGroup): string {
  const variant = getLineWorstColdVariant(line);
  if (variant === 'warm') {
    return renderStateGlyph('warm');
  }
  const countText =
    line.probes.length > 1
      ? `${String(line.coldCount)}/${String(line.probes.length)}`
      : String(line.coldCount);
  return `${renderStateGlyph(variant)}<span class="tabular-nums">${countText}</span>`;
}

function formatGutterAriaLabel(line: SourceLineGroup): string {
  const parts: string[] = [`Line ${String(line.lineNumber)}`];
  if (line.coldCount === 0) {
    parts.push(
      line.warmCount === 1
        ? '1 branch ran'
        : `${String(line.warmCount)} branches ran`,
    );
  } else if (line.status === 'mixed') {
    parts.push(
      `${String(line.coldCount)} of ${String(line.probes.length)} branches never ran`,
    );
  } else if (line.matureColdCount > 0) {
    parts.push(
      line.coldCount === 1
        ? '1 branch never ran (reliable)'
        : `${String(line.coldCount)} branches never ran (reliable)`,
    );
  } else {
    parts.push(
      line.coldCount === 1
        ? '1 provisional branch (not run yet)'
        : `${String(line.coldCount)} provisional branches (not run yet)`,
    );
  }
  parts.push('Inspect branch details');
  return parts.join('. ');
}

function formatGutterTitle(line: SourceLineGroup): string {
  if (line.coldCount === 0) {
    return line.warmCount === 1
      ? '1 branch ran. Click to inspect.'
      : `${String(line.warmCount)} branches ran. Click to inspect.`;
  }
  if (line.status === 'mixed') {
    return `${String(line.coldCount)} of ${String(line.probes.length)} branches on this line never ran. Click to expand.`;
  }
  if (line.matureColdCount > 0) {
    return `${String(line.coldCount)} branch${line.coldCount === 1 ? '' : 'es'} never ran (reliable). Click to expand.`;
  }
  return `${String(line.coldCount)} provisional branch${line.coldCount === 1 ? '' : 'es'} (<7 days of data). Click to expand.`;
}

function formatInlineMarkerText(branch: EvaluatedBranch): string {
  const kindLabel = describeBranchKind(branch.kind);
  if (branch.maturity === 'mature') {
    return `${kindLabel} never ran`;
  }
  return `${kindLabel} not run yet (${String(branch.observedDays)}/${String(MATURITY_THRESHOLD_DAYS)}d)`;
}

function renderCodeWithInlineMarkers(
  line: SourceLineGroup,
  filters: LegendFilterState,
): string {
  const raw = line.text;
  const visibleColdProbes = line.probes.filter((probe) => {
    if (probe.status !== 'cold') {
      return false;
    }
    if (probe.maturity === 'mature') {
      return filters.mature;
    }
    return filters.provisional;
  });

  if (raw.length === 0) {
    return '&nbsp;';
  }

  if (visibleColdProbes.length === 0) {
    return escapeHtml(raw);
  }

  // Group visible cold probes by clamped column so overlapping probes never duplicate text.
  const byColumn = new Map<number, EvaluatedBranch[]>();
  for (const probe of visibleColdProbes) {
    const col = Math.max(0, Math.min(raw.length - 1, probe.column));
    const list = byColumn.get(col);
    if (list !== undefined) {
      list.push(probe);
    } else {
      byColumn.set(col, [probe]);
    }
  }

  const sortedCols = [...byColumn.keys()].sort((a, b) => a - b);
  let cursor = 0;
  let output = '';
  let markersHtml = '';

  for (const col of sortedCols) {
    const probesAtCol = byColumn.get(col) ?? [];
    if (col > cursor) {
      output += escapeHtml(raw.slice(cursor, col));
    }

    const worstVariant = probesAtCol.some((p) => p.maturity === 'mature')
      ? 'mature'
      : 'provisional';
    const tokenChar = raw.slice(col, col + 1);
    output += `<span class="col-span col-span--${worstVariant}">${escapeHtml(tokenChar)}</span>`;

    for (const probe of probesAtCol) {
      const markerVariant =
        probe.maturity === 'mature' ? 'mature' : 'provisional';
      const markerText = formatInlineMarkerText(probe);
      markersHtml +=
        `<button type="button" class="inline-marker inline-marker--${markerVariant}" ` +
        `data-toggle-line="${String(line.lineNumber)}" data-hover-line="${String(line.lineNumber)}" ` +
        `aria-label="${escapeHtml(`Line ${String(line.lineNumber)}: ${markerText}. Click to expand details.`)}">` +
        renderStateGlyph(markerVariant) +
        `<span>${escapeHtml(markerText)}</span>` +
        `</button>`;
    }

    cursor = col + 1;
  }

  if (cursor < raw.length) {
    output += escapeHtml(raw.slice(cursor));
  }

  if (markersHtml.length > 0) {
    output += `<span class="inline-markers">${markersHtml}</span>`;
  }

  return output;
}

export function renderLineDetailContent(line: SourceLineGroup): string {
  const items = line.probes
    .map((branch) => {
      const variant =
        branch.status === 'warm'
          ? 'warm'
          : branch.maturity === 'mature'
            ? 'mature'
            : 'provisional';
      const sentence = formatBranchSentence(branch);
      const tenantsText =
        branch.tenants.length > 0 ? branch.tenants.join(', ') : 'None';
      const confidenceHtml =
        branch.status === 'cold'
          ? renderSevenSegmentMeter(branch.observedDays, variant)
          : `<span class="confidence-caption tabular-nums">Observed ${formatDayCount(branch.observedDays)}</span>`;

      return (
        `<li class="branch-entry">` +
        `<div class="branch-entry-head">` +
        formatBranchStateTag(branch) +
        confidenceHtml +
        `</div>` +
        `<p class="branch-sentence">${escapeHtml(sentence)}</p>` +
        `<details class="tech-details">` +
        `<summary>Technical details</summary>` +
        `<dl class="tech-grid">` +
        `<dt>Kind</dt><dd translate="no">${escapeHtml(branch.kind)}</dd>` +
        `<dt>Position</dt><dd class="tabular-nums">line ${String(branch.line)}, col ${String(branch.column)}</dd>` +
        `<dt>First observed</dt><dd>${escapeHtml(formatTimestamp(branch.firstObservedAt))}</dd>` +
        `<dt>Last seen</dt><dd>${escapeHtml(formatTimestamp(branch.lastSeenAt))}</dd>` +
        `<dt>Tenants</dt><dd translate="no">${escapeHtml(tenantsText)}</dd>` +
        `<dt>Branch hash</dt><dd translate="no">${escapeHtml(branch.branchHash)}</dd>` +
        `</dl>` +
        `</details>` +
        `</li>`
      );
    })
    .join('');

  return `<ul class="branch-entry-list">${items}</ul>`;
}

export function renderCoverageBanner(
  coverage: WindowCoverage,
  immatureColdCount: number,
): string {
  if (coverage.isComplete && immatureColdCount === 0) {
    return '';
  }

  const messages: string[] = [];
  if (immatureColdCount > 0) {
    const noun =
      immatureColdCount === 1
        ? '1 result is provisional'
        : `${String(immatureColdCount)} results are provisional`;
    messages.push(
      `${noun}: 7 days of data are needed before they are reliable.`,
    );
  }
  if (!coverage.isComplete && coverage.windowDays !== null) {
    messages.push(
      `Observed ${String(coverage.observedDays)} of ${String(coverage.windowDays)} days in this window.`,
    );
  }

  const meterHtml = renderSevenSegmentMeter(
    coverage.observedDays,
    'provisional',
  );

  return (
    `<div class="provisional-banner" role="note">` +
    `<div class="provisional-banner-main">` +
    renderStateGlyph('provisional') +
    `<span>${escapeHtml(messages.join(' '))}</span>` +
    meterHtml +
    `</div>` +
    `</div>`
  );
}

export function renderFileList(
  files: readonly FileSummary[],
  selectedFile: string | null,
): string {
  if (files.length === 0) {
    return '<p class="empty-hint">No files match the current filter.</p>';
  }

  const items = files
    .map((file) => {
      const isSelected = file.filePath === selectedFile;
      const provisionalCount = Math.max(
        0,
        file.coldBranches - file.matureColdBranches,
      );
      const pills: string[] = [];

      if (file.matureColdBranches > 0) {
        pills.push(
          `<span class="file-pill file-pill--mature tabular-nums">` +
            renderStateGlyph('mature') +
            `<span>${String(file.matureColdBranches)} never ran</span>` +
            `</span>`,
        );
      }
      if (provisionalCount > 0) {
        pills.push(
          `<span class="file-pill file-pill--provisional tabular-nums">` +
            renderStateGlyph('provisional') +
            `<span>${String(provisionalCount)} provisional</span>` +
            `</span>`,
        );
      }
      if (file.coldBranches === 0) {
        pills.push(
          `<span class="file-pill file-pill--warm">` +
            renderStateGlyph('warm') +
            `<span>All ran</span>` +
            `</span>`,
        );
      }

      const selectedClass = isSelected ? ' is-selected' : '';
      const ariaCurrent = isSelected ? ' aria-current="page"' : '';

      return (
        `<li class="file-list-entry">` +
        `<button type="button" class="file-item${selectedClass}" data-file="${escapeHtml(file.filePath)}"${ariaCurrent}>` +
        `<span class="file-item-path" translate="no">${escapeHtml(file.filePath)}</span>` +
        `<span class="file-item-meta">${pills.join('')}</span>` +
        `</button>` +
        `</li>`
      );
    })
    .join('');

  return `<ul class="file-list">${items}</ul>`;
}

export function renderTriageQueue(
  items: readonly TriageItem[],
  activeLine: number | null,
): string {
  if (items.length === 0) {
    return (
      `<div class="triage-empty">` +
      `<p>No unused branches match the active legend filters.</p>` +
      `</div>`
    );
  }

  const rows = items
    .map((item) => {
      const variant =
        item.branch.maturity === 'mature' ? 'mature' : 'provisional';
      const activeClass = item.lineNumber === activeLine ? ' is-active' : '';
      const mixedNote = item.isMixedLine
        ? `<span class="triage-mixed tabular-nums">${String(item.coldCountOnLine)} of ${String(item.totalBranchesOnLine)} branches on line</span>`
        : '';

      return (
        `<li class="triage-entry">` +
        `<button type="button" class="triage-item${activeClass}" data-jump-line="${String(item.lineNumber)}">` +
        `<span class="triage-item-top">` +
        formatBranchStateTag(item.branch) +
        `<span class="triage-loc tabular-nums">Line ${String(item.lineNumber)}</span>` +
        mixedNote +
        renderSevenSegmentMeter(item.branch.observedDays, variant) +
        `</span>` +
        `<span class="triage-sentence">${escapeHtml(formatBranchSentence(item.branch))}</span>` +
        (item.snippet.length > 0
          ? `<code class="triage-snippet" translate="no">${escapeHtml(item.snippet)}</code>`
          : '') +
        `</button>` +
        `</li>`
      );
    })
    .join('');

  return `<ol class="triage-list">${rows}</ol>`;
}

export interface SourceViewOptions {
  readonly activeLine: number | null;
  readonly expandedLines: ReadonlySet<number>;
  readonly filters?: LegendFilterState;
}

export function renderSourceView(
  grouped: GroupedSourceLines,
  options: SourceViewOptions,
): string {
  const filters = options.filters ?? DEFAULT_LEGEND_FILTERS;

  let totalProbes = 0;
  let totalCold = 0;
  let visibleProbedLines = 0;
  let totalProbedLines = 0;

  for (const line of grouped.lines) {
    if (line.probes.length > 0) {
      totalProbedLines += 1;
      totalProbes += line.probes.length;
      totalCold += line.coldCount;
      if (isLineVisibleForFilters(line, filters)) {
        visibleProbedLines += 1;
      }
    }
  }

  let topNotice = '';
  if (totalProbes > 0 && totalCold === 0) {
    topNotice =
      `<div class="all-warm-notice" role="status">` +
      renderStateGlyph('warm') +
      `<span>All branches in this file ran in the selected window.</span>` +
      `</div>`;
  } else if (totalProbedLines > 0 && visibleProbedLines === 0) {
    topNotice =
      `<div class="filter-empty-notice" role="status">` +
      `<span>No branches match the active legend filters.</span>` +
      `<button type="button" class="btn-secondary" data-reset-legend>Show all</button>` +
      `</div>`;
  }

  const rowsHtml = grouped.lines
    .map((line) => {
      const hasProbes = line.probes.length > 0;
      const isExpanded =
        hasProbes && options.expandedLines.has(line.lineNumber);
      const isActive = options.activeLine === line.lineNumber;
      const visible = isLineVisibleForFilters(line, filters);
      const variant = hasProbes ? getLineWorstColdVariant(line) : null;

      const lineClasses = ['code-line'];
      if (variant === 'mature') {
        lineClasses.push('is-mature');
      } else if (variant === 'provisional') {
        lineClasses.push('is-provisional');
      } else if (variant === 'warm') {
        lineClasses.push('is-warm');
      }
      if (isActive) {
        lineClasses.push('is-active');
      }
      if (hasProbes && !visible) {
        lineClasses.push('is-dimmed');
      }

      const stripeHtml =
        variant === 'mature'
          ? '<span class="gutter-stripe gutter-stripe--mature" aria-hidden="true"></span>'
          : variant === 'provisional'
            ? '<span class="gutter-stripe gutter-stripe--provisional" aria-hidden="true"></span>'
            : '';

      const triggerHtml = hasProbes
        ? `<button type="button" class="gutter-trigger gutter-trigger--${variant ?? 'warm'}${isExpanded ? ' is-open' : ''}" ` +
          `data-toggle-line="${String(line.lineNumber)}" data-hover-line="${String(line.lineNumber)}" ` +
          `aria-expanded="${isExpanded ? 'true' : 'false'}" ` +
          `aria-controls="subrow-${String(line.lineNumber)}" ` +
          `aria-label="${escapeHtml(formatGutterAriaLabel(line))}" ` +
          `title="${escapeHtml(formatGutterTitle(line))}">` +
          formatGutterLabel(line) +
          `</button>`
        : '';

      const codeHtml = renderCodeWithInlineMarkers(line, filters);

      const subrowHtml = isExpanded
        ? `<div class="pinned-subrow" id="subrow-${String(line.lineNumber)}" role="region" aria-label="Line ${String(line.lineNumber)} branch details">` +
          `<div class="pinned-subrow-header">` +
          `<span class="pinned-subrow-title tabular-nums">Line ${String(line.lineNumber)} (${String(line.probes.length)} ${line.probes.length === 1 ? 'branch' : 'branches'})</span>` +
          `<button type="button" class="btn-subtle" data-toggle-line="${String(line.lineNumber)}" aria-label="Collapse line ${String(line.lineNumber)} details">Collapse</button>` +
          `</div>` +
          renderLineDetailContent(line) +
          `</div>`
        : '';

      return (
        `<div class="${lineClasses.join(' ')}" data-line="${String(line.lineNumber)}" id="line-${String(line.lineNumber)}">` +
        `<div class="gutter">` +
        `<span class="line-num tabular-nums">${String(line.lineNumber)}</span>` +
        `<span class="gutter-slot">${triggerHtml}</span>` +
        stripeHtml +
        `</div>` +
        `<div class="code-cell"><code class="source-code" translate="no">${codeHtml}</code></div>` +
        `</div>` +
        subrowHtml
      );
    })
    .join('');

  const unmappedHtml =
    grouped.unmappedBranches.length > 0
      ? renderUnmappedBranches(grouped.unmappedBranches)
      : '';

  return `${topNotice}<div class="code-table">${rowsHtml}</div>${unmappedHtml}`;
}

function renderUnmappedBranches(branches: readonly EvaluatedBranch[]): string {
  const items = branches
    .map((branch) => {
      const sentence = formatBranchSentence(branch);
      return (
        `<li class="unmapped-item">` +
        formatBranchStateTag(branch) +
        `<span class="unmapped-loc tabular-nums">Recorded at line ${String(branch.line)}, col ${String(branch.column)}</span>` +
        `<span class="unmapped-sentence">${escapeHtml(sentence)}</span>` +
        `</li>`
      );
    })
    .join('');

  return (
    `<details class="unmapped-wrap">` +
    `<summary>` +
    `<span class="unmapped-summary-left">` +
    `<span class="unmapped-chevron" aria-hidden="true">&#x25B8;</span>` +
    `<span>Unmapped branches (${String(branches.length)})</span>` +
    `</span>` +
    `<span class="unmapped-hint">File on disk changed since this build</span>` +
    `</summary>` +
    `<div class="unmapped-body">` +
    `<p class="unmapped-explain">The file on disk is shorter or shifted compared to the build manifest, so these branches could not be placed on a source line.</p>` +
    `<ul class="unmapped-list">${items}</ul>` +
    `</div>` +
    `</details>`
  );
}

const FALLBACK_COLUMNS: readonly {
  readonly key: TableSortColumn;
  readonly label: string;
}[] = [
  { key: 'line', label: 'Line:Col' },
  { key: 'kind', label: 'Branch' },
  { key: 'status', label: 'Status' },
  { key: 'maturity', label: 'Confidence' },
  { key: 'observedDays', label: 'Observed' },
  { key: 'lastSeenAt', label: 'Last seen' },
  { key: 'tenants', label: 'Tenants' },
];

export function renderFallbackTable(
  filePath: string,
  branches: readonly EvaluatedBranch[],
  sort: TableSortState,
): string {
  const sorted = sortBranchesForTable(branches, sort);

  const headerCells = FALLBACK_COLUMNS.map((col) => {
    const isActive = sort.column === col.key;
    const ariaSortAttr = isActive
      ? ` aria-sort="${sort.direction === 'asc' ? 'ascending' : 'descending'}"`
      : '';
    const indicator = isActive ? (sort.direction === 'asc' ? ' ↑' : ' ↓') : '';
    return (
      `<th scope="col"${ariaSortAttr}>` +
      `<button type="button" class="sort-btn" data-sort-col="${col.key}" aria-description="Sortable">` +
      `${escapeHtml(col.label)}<span class="sort-indicator" aria-hidden="true">${indicator}</span>` +
      `</button>` +
      `</th>`
    );
  }).join('');

  const bodyRows = sorted
    .map((branch) => {
      const tenantsText =
        branch.tenants.length > 0
          ? escapeHtml(branch.tenants.join(', '))
          : 'None';
      const confidenceLabel =
        branch.status === 'warm'
          ? 'Ran'
          : branch.maturity === 'mature'
            ? 'Reliable'
            : 'Provisional';
      const rowVariant =
        branch.status === 'warm'
          ? 'warm'
          : branch.maturity === 'mature'
            ? 'mature'
            : 'provisional';
      return (
        `<tr data-probe-id="${String(branch.probeId)}" class="fallback-row fallback-row--${rowVariant}">` +
        `<td class="tabular-nums">${String(branch.line)}:${String(branch.column)}</td>` +
        `<td><span>${escapeHtml(describeBranchKind(branch.kind))}</span> <code class="kind-code" translate="no">${escapeHtml(branch.kind)}</code></td>` +
        `<td>${formatBranchStateTag(branch)}</td>` +
        `<td>${confidenceLabel}</td>` +
        `<td class="tabular-nums">${String(branch.observedDays)}d</td>` +
        `<td>${escapeHtml(formatTimestamp(branch.lastSeenAt))}</td>` +
        `<td translate="no">${tenantsText}</td>` +
        `</tr>`
      );
    })
    .join('');

  return (
    `<div class="fallback-notice" role="note">` +
    `<p id="fallback-table-heading">Source file unavailable on disk for <code translate="no">${escapeHtml(filePath)}</code>. Showing sortable branch table.</p>` +
    `</div>` +
    `<div class="table-scroll" role="region" tabindex="0" aria-labelledby="fallback-table-heading">` +
    `<table class="fallback-table">` +
    `<caption class="sr-only">Evaluated branches for ${escapeHtml(filePath)}</caption>` +
    `<thead><tr>${headerCells}</tr></thead>` +
    `<tbody data-fallback-tbody>${bodyRows}</tbody>` +
    `</table>` +
    `</div>`
  );
}
