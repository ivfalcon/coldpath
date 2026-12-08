import type { CollectorReport, FileReportRecord } from '../report-types.ts';
import {
  escapeHtml,
  formatWindowLabel,
  renderCoverageBanner,
  renderFallbackTable,
  renderFileList,
  renderLineDetailContent,
  renderSourceView,
  renderTriageQueue,
} from './render.ts';
import {
  buildBuildSelectOptions,
  buildTriageQueue,
  DEFAULT_LEGEND_FILTERS,
  filterFiles,
  findAdjacentColdLine,
  groupBranchesByLine,
  isObservationWindow,
  isTableSortColumn,
  parseViewerHash,
  serializeViewerHash,
  sortBranchesForTable,
  type GroupedSourceLines,
  type LegendFilterState,
  type SourceLineGroup,
  type TableSortColumn,
  type TableSortState,
  type ViewerHashState,
} from './state.ts';

type FileReport = FileReportRecord;
type LegendFilterKey = keyof LegendFilterState;

const API_KEY_STORAGE_KEY = 'coldpath.apiKey';
const HOVER_CLOSE_DELAY_MS = 160;

function safeGetApiKey(): string | null {
  try {
    return window.sessionStorage.getItem(API_KEY_STORAGE_KEY);
  } catch {
    return null;
  }
}

function safeSetApiKey(key: string): void {
  try {
    window.sessionStorage.setItem(API_KEY_STORAGE_KEY, key);
  } catch {
    // Storage unavailable (e.g. private browsing); keep key in memory only.
  }
}

function safeClearApiKey(): void {
  try {
    window.sessionStorage.removeItem(API_KEY_STORAGE_KEY);
  } catch {
    // Ignore storage errors when clearing.
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function isLegendFilterKey(value: string): value is LegendFilterKey {
  return value === 'mature' || value === 'provisional' || value === 'warm';
}

function moveRowToEnd(
  tbody: HTMLTableSectionElement,
  row: HTMLTableRowElement,
): void {
  const moveBefore = (
    tbody as { moveBefore?: (node: Node, child: Node | null) => void }
  ).moveBefore;
  if (typeof moveBefore === 'function') {
    moveBefore.call(tbody, row, null);
  } else {
    tbody.appendChild(row);
  }
}

function requireElement<T extends HTMLElement>(
  id: string,
  ctor: abstract new () => T,
): T {
  const element = document.getElementById(id);
  if (!(element instanceof ctor)) {
    throw new Error(`Missing required viewer element #${id}`);
  }
  return element;
}

function runAsync(task: Promise<void>): void {
  task.catch(() => {
    // Errors are surfaced inside the task UI state.
  });
}

function bootViewer(): void {
  const windowSelect = requireElement('filter-window', HTMLSelectElement);
  const tenantSelect = requireElement('filter-tenant', HTMLSelectElement);
  const buildSelect = requireElement('filter-build', HTMLSelectElement);
  const searchInput = requireElement('file-search', HTMLInputElement);
  const onlyColdInput = requireElement('filter-only-cold', HTMLInputElement);
  const fileListContainer = requireElement(
    'file-list-container',
    HTMLDivElement,
  );
  const fileCountLabel = requireElement('file-count', HTMLSpanElement);
  const legendBar = requireElement('legend-bar', HTMLDivElement);
  const legendCountMature = requireElement(
    'legend-count-mature',
    HTMLSpanElement,
  );
  const legendCountProvisional = requireElement(
    'legend-count-provisional',
    HTMLSpanElement,
  );
  const legendCountWarm = requireElement('legend-count-warm', HTMLSpanElement);
  const helpButton = requireElement('help-btn', HTMLButtonElement);
  const helpPopover = requireElement('help-popover', HTMLDivElement);
  const helpCloseButton = requireElement('help-close-btn', HTMLButtonElement);
  const bannerContainer = requireElement(
    'coverage-banner-slot',
    HTMLDivElement,
  );
  const mainHeader = requireElement('file-header', HTMLDivElement);
  const triageDrawer = requireElement('triage-drawer', HTMLDivElement);
  const mainBody = requireElement('file-body', HTMLDivElement);
  const hoverCard = requireElement('hover-card', HTMLDivElement);
  const hoverCardTitle = requireElement('hover-card-title', HTMLHeadingElement);
  const hoverCardBody = requireElement('hover-card-body', HTMLDivElement);
  const hoverCardWindow = requireElement('hover-card-window', HTMLSpanElement);
  const hoverExpandButton = requireElement(
    'hover-expand-btn',
    HTMLButtonElement,
  );
  const hoverCloseButton = requireElement('hover-close-btn', HTMLButtonElement);
  const liveStatus = requireElement('live-status', HTMLDivElement);
  const authDialog = requireElement('auth-dialog', HTMLDialogElement);
  const authForm = requireElement('auth-form', HTMLFormElement);
  const authInput = requireElement('auth-api-key', HTMLInputElement);
  const authError = requireElement('auth-error', HTMLParagraphElement);
  const signOutButton = requireElement('sign-out-btn', HTMLButtonElement);

  let apiKey: string | null = safeGetApiKey();
  let state: ViewerHashState = parseViewerHash(window.location.hash);
  let onlyCold = true;
  let searchQuery = '';
  let legendFilters: LegendFilterState = { ...DEFAULT_LEGEND_FILTERS };
  let triageOpen = false;
  let currentReport: CollectorReport | null = null;
  let currentFileReport: FileReport | null = null;
  let currentGrouped: GroupedSourceLines | null = null;
  let expandedLines = new Set<number>();
  let tableSort: TableSortState = { column: 'line', direction: 'asc' };

  let hoveredLineNumber: number | null = null;
  let hoverCloseTimer: number | null = null;
  let pointerInsideCard = false;

  let reportAbortController: AbortController | null = null;
  let fileAbortController: AbortController | null = null;

  function announce(message: string): void {
    liveStatus.textContent = '';
    window.requestAnimationFrame(() => {
      liveStatus.textContent = message;
    });
  }

  function updateSignOutVisibility(): void {
    signOutButton.hidden = apiKey === null;
  }

  function syncHash(next: ViewerHashState, replace = false): void {
    state = next;
    const serialized = serializeViewerHash(state);
    if (window.location.hash === serialized) {
      return;
    }
    const targetUrl =
      serialized.length > 0
        ? serialized
        : `${window.location.pathname}${window.location.search}`;
    if (replace) {
      window.history.replaceState(null, '', targetUrl);
    } else {
      window.history.pushState(null, '', targetUrl);
    }
  }

  function openAuthDialog(message?: string): void {
    authError.textContent = message ?? '';
    authError.hidden = message === undefined || message.length === 0;
    if (!authDialog.open) {
      authDialog.showModal();
    }
    authInput.focus();
  }

  function clearHoverCloseTimer(): void {
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  }

  function hideHoverCard(): void {
    clearHoverCloseTimer();
    hoveredLineNumber = null;
    hoverCard.classList.remove('is-visible');
    hoverCard.setAttribute('aria-hidden', 'true');
  }

  function scheduleHideHoverCard(): void {
    clearHoverCloseTimer();
    hoverCloseTimer = window.setTimeout(() => {
      if (!pointerInsideCard) {
        hideHoverCard();
      }
    }, HOVER_CLOSE_DELAY_MS);
  }

  function findGroupedLine(lineNumber: number): SourceLineGroup | undefined {
    return currentGrouped?.lines[lineNumber - 1];
  }

  function showHoverCardForLine(lineNumber: number): void {
    if (expandedLines.has(lineNumber)) {
      hideHoverCard();
      return;
    }
    const line = findGroupedLine(lineNumber);
    if (line === undefined || line.probes.length === 0) {
      hideHoverCard();
      return;
    }
    clearHoverCloseTimer();
    if (hoveredLineNumber !== lineNumber) {
      hoveredLineNumber = lineNumber;
      const countText =
        line.probes.length === 1
          ? '1 branch'
          : `${String(line.probes.length)} branches`;
      hoverCardTitle.textContent = `Line ${String(lineNumber)} (${countText})`;
      hoverCardBody.innerHTML = renderLineDetailContent(line);
      hoverCardWindow.textContent = formatWindowLabel(state.window);
    }
    hoverCard.classList.add('is-visible');
    hoverCard.setAttribute('aria-hidden', 'false');
  }

  function setHelpOpen(open: boolean): void {
    helpPopover.hidden = !open;
    helpButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      helpCloseButton.focus();
    }
  }

  function updateLegendBar(): void {
    let matureCount = 0;
    let provisionalCount = 0;
    let warmCount = 0;

    if (currentFileReport !== null) {
      for (const branch of currentFileReport.branches) {
        if (branch.status === 'warm') {
          warmCount += 1;
        } else if (branch.maturity === 'mature') {
          matureCount += 1;
        } else {
          provisionalCount += 1;
        }
      }
    } else if (currentReport !== null) {
      for (const file of currentReport.files) {
        matureCount += file.matureColdBranches;
        provisionalCount += Math.max(
          0,
          file.coldBranches - file.matureColdBranches,
        );
        warmCount += file.warmBranches;
      }
    }

    legendCountMature.textContent = String(matureCount);
    legendCountProvisional.textContent = String(provisionalCount);
    legendCountWarm.textContent = String(warmCount);

    for (const chip of legendBar.querySelectorAll<HTMLButtonElement>(
      'button[data-legend-filter]',
    )) {
      const key = chip.dataset['legendFilter'];
      if (key !== undefined && isLegendFilterKey(key)) {
        chip.setAttribute(
          'aria-pressed',
          legendFilters[key] ? 'true' : 'false',
        );
      }
    }
  }

  async function fetchJson(
    url: string,
    signal: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly data: unknown }
    | { readonly ok: false; readonly status: number; readonly error: string }
  > {
    const headers: Record<string, string> = {
      accept: 'application/json',
    };
    if (apiKey !== null && apiKey.length > 0) {
      headers['authorization'] = `Bearer ${apiKey}`;
    }

    const response = await fetch(url, { headers, signal });
    if (response.status === 401) {
      return { ok: false, status: 401, error: 'Authentication required' };
    }
    if (!response.ok) {
      let message = `Request failed (${String(response.status)})`;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === 'string' && body.error.length > 0) {
          message = body.error;
        }
      } catch {
        // Use generic status message.
      }
      return { ok: false, status: response.status, error: message };
    }

    const data: unknown = await response.json();
    return { ok: true, data };
  }

  function renderSelectOptions(
    select: HTMLSelectElement,
    options: readonly { readonly value: string; readonly label: string }[],
    selectedValue: string,
  ): void {
    select.innerHTML = options
      .map(
        (opt) =>
          `<option value="${escapeHtml(opt.value)}"${opt.value === selectedValue ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`,
      )
      .join('');
    select.value = selectedValue;
  }

  function renderTopBarControls(report: CollectorReport): void {
    windowSelect.value = state.window;

    const tenantOptions = [
      { value: '', label: 'All tenants' },
      ...report.tenants.map((tenant) => ({ value: tenant, label: tenant })),
    ];
    renderSelectOptions(tenantSelect, tenantOptions, state.tenant ?? '');

    const buildOptions = buildBuildSelectOptions(report.builds, report.buildId);
    const selectedBuild =
      report.builds.length === 1 && state.buildId === report.builds[0]?.buildId
        ? ''
        : (state.buildId ?? '');
    renderSelectOptions(buildSelect, buildOptions, selectedBuild);
  }

  function renderSidebar(): void {
    if (currentReport === null) {
      fileListContainer.innerHTML = '<p class="empty-hint">Loading files…</p>';
      fileCountLabel.textContent = '';
      return;
    }

    const visibleFiles = filterFiles(currentReport.files, {
      onlyCold,
      search: searchQuery,
    });
    fileCountLabel.textContent = `${String(visibleFiles.length)} / ${String(currentReport.files.length)}`;
    fileListContainer.innerHTML = renderFileList(visibleFiles, state.file);
  }

  function renderOverviewBanner(report: CollectorReport): void {
    let immatureColdCount = 0;
    for (const file of report.files) {
      immatureColdCount += Math.max(
        0,
        file.coldBranches - file.matureColdBranches,
      );
    }
    bannerContainer.innerHTML = renderCoverageBanner(
      report.coverage,
      immatureColdCount,
    );
  }

  function renderFileHeader(fileReport: FileReport): void {
    let matureColdCount = 0;
    let provisionalCount = 0;
    for (const branch of fileReport.branches) {
      if (branch.status === 'cold') {
        if (branch.maturity === 'mature') {
          matureColdCount += 1;
        } else {
          provisionalCount += 1;
        }
      }
    }
    const coldCount = matureColdCount + provisionalCount;

    const summaryParts: string[] = [];
    if (matureColdCount > 0) {
      summaryParts.push(`${String(matureColdCount)} never ran`);
    }
    if (provisionalCount > 0) {
      summaryParts.push(`${String(provisionalCount)} provisional`);
    }
    const summaryText =
      summaryParts.length > 0
        ? `${summaryParts.join(', ')} in ${formatWindowLabel(state.window)}`
        : `All branches ran in ${formatWindowLabel(state.window)}`;

    const navControls =
      fileReport.source !== null && coldCount > 0
        ? `<div class="file-header-actions">` +
          `<button type="button" class="nav-btn${triageOpen ? ' is-active' : ''}" data-toggle-triage aria-expanded="${triageOpen ? 'true' : 'false'}" aria-controls="triage-drawer">` +
          `<span>Triage queue</span><span class="nav-count tabular-nums">${String(coldCount)}</span>` +
          `</button>` +
          `<button type="button" class="nav-btn" data-nav-cold="previous" title="Previous unused branch (p)"><span>Prev cold</span><kbd>p</kbd></button>` +
          `<button type="button" class="nav-btn" data-nav-cold="next" title="Next unused branch (n)"><span>Next cold</span><kbd>n</kbd></button>` +
          `</div>`
        : '';

    mainHeader.innerHTML =
      `<div class="file-header-left">` +
      `<h2 class="file-heading" translate="no">${escapeHtml(fileReport.filePath)}</h2>` +
      `<span class="file-summary-text tabular-nums">${escapeHtml(summaryText)}</span>` +
      `</div>` +
      navControls;
  }

  function renderTriagePanel(): void {
    if (currentGrouped === null || !triageOpen) {
      triageDrawer.hidden = true;
      triageDrawer.innerHTML = '';
      return;
    }
    const items = buildTriageQueue(currentGrouped, legendFilters);
    triageDrawer.hidden = false;
    triageDrawer.innerHTML =
      `<div class="triage-header">` +
      `<div class="triage-header-copy">` +
      `<h3 class="triage-title">Triage queue</h3>` +
      `<span class="triage-subtitle">Ranked by reliability and days observed</span>` +
      `</div>` +
      `<button type="button" class="btn-subtle" data-toggle-triage aria-label="Close triage queue">Close</button>` +
      `</div>` +
      renderTriageQueue(items, state.line);
  }

  function scrollToLine(lineNumber: number): void {
    const row = document.getElementById(`line-${String(lineNumber)}`);
    if (row === null) {
      return;
    }
    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    row.scrollIntoView({
      block: 'center',
      behavior: reducedMotion ? 'instant' : 'smooth',
    });
  }

  function renderCurrentFile(): void {
    hideHoverCard();
    updateLegendBar();

    if (currentFileReport === null) {
      mainHeader.innerHTML = '';
      triageDrawer.hidden = true;
      triageDrawer.innerHTML = '';
      if (currentReport !== null && currentReport.files.length === 0) {
        mainBody.innerHTML =
          '<div class="empty-state"><h2>No manifest ingested yet</h2><p>Send a manifest and runtime flushes to this collector to inspect unused branches.</p></div>';
      } else {
        mainBody.innerHTML =
          '<div class="empty-state"><h2>Select a file to inspect</h2><p>Choose a file from the sidebar or press <kbd>/</kbd> to filter files.</p></div>';
      }
      return;
    }

    let immatureColdCount = 0;
    for (const branch of currentFileReport.branches) {
      if (branch.status === 'cold' && branch.maturity === 'immature') {
        immatureColdCount += 1;
      }
    }
    bannerContainer.innerHTML = renderCoverageBanner(
      currentFileReport.coverage,
      immatureColdCount,
    );

    renderFileHeader(currentFileReport);

    if (currentFileReport.source === null) {
      currentGrouped = null;
      triageDrawer.hidden = true;
      triageDrawer.innerHTML = '';
      mainBody.innerHTML = renderFallbackTable(
        currentFileReport.filePath,
        currentFileReport.branches,
        tableSort,
      );
      return;
    }

    currentGrouped = groupBranchesByLine(
      currentFileReport.source,
      currentFileReport.branches,
    );
    renderTriagePanel();
    mainBody.innerHTML = renderSourceView(currentGrouped, {
      activeLine: state.line,
      expandedLines,
      filters: legendFilters,
    });
  }

  function applyTableSortInPlace(column: TableSortColumn): void {
    if (currentFileReport === null || currentFileReport.source !== null) {
      return;
    }

    const nextDirection =
      tableSort.column === column && tableSort.direction === 'asc'
        ? 'desc'
        : 'asc';
    tableSort = { column, direction: nextDirection };

    const tbody = mainBody.querySelector<HTMLTableSectionElement>(
      '[data-fallback-tbody]',
    );
    if (tbody === null) {
      renderCurrentFile();
      return;
    }

    const rowsByProbeId = new Map<number, HTMLTableRowElement>();
    for (const row of tbody.querySelectorAll<HTMLTableRowElement>(
      'tr[data-probe-id]',
    )) {
      const id = Number(row.dataset['probeId']);
      if (Number.isSafeInteger(id)) {
        rowsByProbeId.set(id, row);
      }
    }

    const sorted = sortBranchesForTable(currentFileReport.branches, tableSort);
    for (const branch of sorted) {
      const row = rowsByProbeId.get(branch.probeId);
      if (row !== undefined) {
        moveRowToEnd(tbody, row);
      }
    }

    for (const th of mainBody.querySelectorAll<HTMLTableCellElement>(
      'thead th',
    )) {
      const button = th.querySelector<HTMLButtonElement>(
        'button[data-sort-col]',
      );
      const indicator = th.querySelector<HTMLSpanElement>('.sort-indicator');
      if (button === null) {
        continue;
      }
      if (button.dataset['sortCol'] === column) {
        th.setAttribute(
          'aria-sort',
          nextDirection === 'asc' ? 'ascending' : 'descending',
        );
        if (indicator !== null) {
          indicator.textContent = nextDirection === 'asc' ? ' ↑' : ' ↓';
        }
      } else {
        th.removeAttribute('aria-sort');
        if (indicator !== null) {
          indicator.textContent = '';
        }
      }
    }

    announce(
      `Sorted branches by ${column}, ${nextDirection === 'asc' ? 'ascending' : 'descending'}.`,
    );
  }

  function focusLineAndExpand(lineNumber: number): void {
    expandedLines.add(lineNumber);
    syncHash({ ...state, line: lineNumber }, false);
    renderCurrentFile();
    scrollToLine(lineNumber);
  }

  function jumpToColdLine(direction: 'next' | 'previous'): void {
    if (currentGrouped === null) {
      return;
    }
    const targetLine = findAdjacentColdLine(
      currentGrouped.lines,
      state.line,
      direction,
      legendFilters,
    );
    if (targetLine === null) {
      announce('No matching unused branches in this file.');
      return;
    }

    focusLineAndExpand(targetLine);
    announce(`Jumped to unused branch on line ${String(targetLine)}.`);
  }

  async function loadFile(
    filePath: string,
    scrollLine: number | null,
  ): Promise<void> {
    if (fileAbortController !== null) {
      fileAbortController.abort();
    }
    const controller = new AbortController();
    fileAbortController = controller;

    hideHoverCard();
    mainBody.innerHTML = '<p class="empty-hint">Loading file…</p>';
    const params = new URLSearchParams({
      path: filePath,
      window: state.window,
    });
    if (state.buildId !== null) {
      params.set('buildId', state.buildId);
    }
    if (state.tenant !== null) {
      params.set('tenant', state.tenant);
    }

    try {
      const result = await fetchJson(
        `/api/files?${params.toString()}`,
        controller.signal,
      );
      if (controller.signal.aborted) {
        return;
      }
      if (!result.ok) {
        if (result.status === 401) {
          openAuthDialog('Enter your Collector API key to view branch data.');
          return;
        }
        currentFileReport = null;
        currentGrouped = null;
        mainHeader.innerHTML = '';
        triageDrawer.hidden = true;
        triageDrawer.innerHTML = '';
        mainBody.innerHTML = `<div class="empty-state"><h2>Unable to load file</h2><p>${escapeHtml(result.error)}</p></div>`;
        return;
      }

      currentFileReport = result.data as FileReport;
      expandedLines = new Set<number>();
      if (scrollLine !== null) {
        expandedLines.add(scrollLine);
      }
      renderCurrentFile();
      if (scrollLine !== null) {
        scrollToLine(scrollLine);
      }
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      mainBody.innerHTML =
        '<div class="empty-state"><h2>Network error</h2><p>Could not reach the Collector API.</p></div>';
    }
  }

  async function loadReport(): Promise<void> {
    if (reportAbortController !== null) {
      reportAbortController.abort();
    }
    const controller = new AbortController();
    reportAbortController = controller;

    const params = new URLSearchParams({ window: state.window });
    if (state.buildId !== null) {
      params.set('buildId', state.buildId);
    }
    if (state.tenant !== null) {
      params.set('tenant', state.tenant);
    }

    try {
      const result = await fetchJson(
        `/api/report?${params.toString()}`,
        controller.signal,
      );
      if (controller.signal.aborted) {
        return;
      }
      if (!result.ok) {
        if (result.status === 401) {
          openAuthDialog(
            apiKey !== null
              ? 'Invalid API key. Please check COLDPATH_API_KEY and try again.'
              : 'This Collector requires an API key.',
          );
          return;
        }
        mainBody.innerHTML = `<div class="empty-state"><h2>Error loading report</h2><p>${escapeHtml(result.error)}</p></div>`;
        return;
      }

      if (authDialog.open) {
        authDialog.close();
      }
      updateSignOutVisibility();

      currentReport = result.data as CollectorReport;
      renderTopBarControls(currentReport);
      renderOverviewBanner(currentReport);
      updateLegendBar();

      const visibleFiles = filterFiles(currentReport.files, {
        onlyCold,
        search: searchQuery,
      });

      const hasSelectedInReport =
        state.file !== null &&
        currentReport.files.some((f) => f.filePath === state.file);

      if (!hasSelectedInReport) {
        const defaultFile =
          visibleFiles[0]?.filePath ?? currentReport.files[0]?.filePath ?? null;
        if (defaultFile !== state.file) {
          syncHash({ ...state, file: defaultFile, line: null }, true);
        }
      }

      renderSidebar();

      if (state.file !== null) {
        await loadFile(state.file, state.line);
      } else {
        currentFileReport = null;
        currentGrouped = null;
        renderCurrentFile();
      }
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      mainBody.innerHTML =
        '<div class="empty-state"><h2>Network error</h2><p>Could not connect to the Collector API.</p></div>';
    }
  }

  // Event listeners
  windowSelect.addEventListener('change', () => {
    if (isObservationWindow(windowSelect.value)) {
      syncHash({ ...state, window: windowSelect.value }, false);
      runAsync(loadReport());
    }
  });

  tenantSelect.addEventListener('change', () => {
    const nextTenant =
      tenantSelect.value.length > 0 ? tenantSelect.value : null;
    syncHash({ ...state, tenant: nextTenant }, false);
    runAsync(loadReport());
  });

  buildSelect.addEventListener('change', () => {
    const nextBuild = buildSelect.value.length > 0 ? buildSelect.value : null;
    syncHash({ ...state, buildId: nextBuild }, false);
    runAsync(loadReport());
  });

  onlyColdInput.addEventListener('change', () => {
    onlyCold = onlyColdInput.checked;
    renderSidebar();
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderSidebar();
  });

  legendBar.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const chip = target.closest<HTMLButtonElement>(
      'button[data-legend-filter]',
    );
    const key = chip?.dataset['legendFilter'];
    if (key !== undefined && isLegendFilterKey(key)) {
      legendFilters = { ...legendFilters, [key]: !legendFilters[key] };
      renderCurrentFile();
      announce(`${key} filter ${legendFilters[key] ? 'enabled' : 'disabled'}.`);
    }
  });

  helpButton.addEventListener('click', () => {
    setHelpOpen(Boolean(helpPopover.hidden));
  });

  helpCloseButton.addEventListener('click', () => {
    setHelpOpen(false);
    helpButton.focus();
  });

  fileListContainer.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const button = target.closest<HTMLButtonElement>('button[data-file]');
    const filePath = button?.dataset['file'];
    if (filePath === undefined || filePath.length === 0) {
      return;
    }
    syncHash({ ...state, file: filePath, line: null }, false);
    renderSidebar();
    runAsync(loadFile(filePath, null));
  });

  mainHeader.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    if (target.closest('[data-toggle-triage]') !== null) {
      triageOpen = !triageOpen;
      if (currentFileReport !== null) {
        renderFileHeader(currentFileReport);
      }
      renderTriagePanel();
      return;
    }
    const navBtn = target.closest<HTMLButtonElement>('button[data-nav-cold]');
    const dir = navBtn?.dataset['navCold'];
    if (dir === 'next' || dir === 'previous') {
      jumpToColdLine(dir);
    }
  });

  triageDrawer.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    if (target.closest('[data-toggle-triage]') !== null) {
      triageOpen = false;
      if (currentFileReport !== null) {
        renderFileHeader(currentFileReport);
      }
      renderTriagePanel();
      return;
    }
    const jumpBtn = target.closest<HTMLButtonElement>('button[data-jump-line]');
    const lineNum = Number(jumpBtn?.dataset['jumpLine']);
    if (Number.isSafeInteger(lineNum) && lineNum >= 1) {
      focusLineAndExpand(lineNum);
      announce(`Opened line ${String(lineNum)} from triage queue.`);
    }
  });

  mainBody.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    if (target.closest('[data-reset-legend]') !== null) {
      legendFilters = { ...DEFAULT_LEGEND_FILTERS };
      renderCurrentFile();
      announce('All legend filters enabled.');
      return;
    }

    const toggleBtn = target.closest<HTMLButtonElement>(
      'button[data-toggle-line]',
    );
    if (toggleBtn !== null) {
      const lineNum = Number(toggleBtn.dataset['toggleLine']);
      if (Number.isSafeInteger(lineNum) && lineNum >= 1) {
        if (expandedLines.has(lineNum)) {
          expandedLines.delete(lineNum);
        } else {
          expandedLines.add(lineNum);
        }
        hideHoverCard();
        renderCurrentFile();
        const restored = mainBody.querySelector<HTMLButtonElement>(
          `button.gutter-trigger[data-toggle-line="${String(lineNum)}"]`,
        );
        restored?.focus();
      }
      return;
    }

    const sortBtn = target.closest<HTMLButtonElement>('button[data-sort-col]');
    const sortCol = sortBtn?.dataset['sortCol'];
    if (sortCol !== undefined && isTableSortColumn(sortCol)) {
      applyTableSortInPlace(sortCol);
    }
  });

  // Hover & keyboard focus preview for WCAG 1.4.13 floating card
  mainBody.addEventListener('mouseover', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const trigger = target.closest<HTMLElement>('[data-hover-line]');
    if (trigger === null) {
      return;
    }
    const lineNum = Number(trigger.dataset['hoverLine']);
    if (Number.isSafeInteger(lineNum) && lineNum >= 1) {
      showHoverCardForLine(lineNum);
    }
  });

  mainBody.addEventListener('mouseout', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const trigger = target.closest<HTMLElement>('[data-hover-line]');
    if (trigger === null) {
      return;
    }
    const related = event.relatedTarget;
    if (related instanceof Node && trigger.contains(related)) {
      return;
    }
    scheduleHideHoverCard();
  });

  mainBody.addEventListener('focusin', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const trigger = target.closest<HTMLElement>('[data-hover-line]');
    if (trigger === null) {
      return;
    }
    const lineNum = Number(trigger.dataset['hoverLine']);
    if (Number.isSafeInteger(lineNum) && lineNum >= 1) {
      showHoverCardForLine(lineNum);
    }
  });

  mainBody.addEventListener('focusout', (event) => {
    const related = event.relatedTarget;
    if (
      related instanceof Node &&
      (hoverCard.contains(related) ||
        (related instanceof Element &&
          related.closest('[data-hover-line]') !== null))
    ) {
      return;
    }
    scheduleHideHoverCard();
  });

  hoverCard.addEventListener('pointerenter', () => {
    pointerInsideCard = true;
    clearHoverCloseTimer();
  });

  hoverCard.addEventListener('pointerleave', () => {
    pointerInsideCard = false;
    scheduleHideHoverCard();
  });

  hoverExpandButton.addEventListener('click', () => {
    if (hoveredLineNumber !== null) {
      const targetLine = hoveredLineNumber;
      hideHoverCard();
      focusLineAndExpand(targetLine);
    }
  });

  hoverCloseButton.addEventListener('click', () => {
    hideHoverCard();
  });

  authForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const entered = authInput.value.trim();
    if (entered.length === 0) {
      authError.textContent = 'Please enter a non-empty API key.';
      authError.hidden = false;
      return;
    }
    apiKey = entered;
    safeSetApiKey(entered);
    authInput.value = '';
    updateSignOutVisibility();
    runAsync(loadReport());
  });

  signOutButton.addEventListener('click', () => {
    apiKey = null;
    safeClearApiKey();
    updateSignOutVisibility();
    runAsync(loadReport());
  });

  window.addEventListener('hashchange', () => {
    const next = parseViewerHash(window.location.hash);
    const reportParamsChanged =
      next.window !== state.window ||
      next.buildId !== state.buildId ||
      next.tenant !== state.tenant;
    const fileChanged = next.file !== state.file;
    const previousLine = state.line;
    state = next;
    if (reportParamsChanged) {
      runAsync(loadReport());
    } else if (fileChanged) {
      renderSidebar();
      if (state.file !== null) {
        runAsync(loadFile(state.file, state.line));
      } else {
        fileAbortController?.abort();
        currentFileReport = null;
        currentGrouped = null;
        expandedLines.clear();
        renderCurrentFile();
      }
    } else if (state.line !== previousLine) {
      if (state.line !== null) {
        expandedLines.add(state.line);
      }
      renderCurrentFile();
      if (state.line !== null) {
        scrollToLine(state.line);
      }
    }
  });

  document.addEventListener('keydown', (event) => {
    if (authDialog.open || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (event.key === 'Escape') {
      if (!helpPopover.hidden) {
        setHelpOpen(false);
        helpButton.focus();
        return;
      }
      if (hoveredLineNumber !== null) {
        hideHoverCard();
        return;
      }
      if (document.activeElement === searchInput) {
        searchInput.blur();
        return;
      }
      return;
    }
    if (event.key === '/' && !isEditableElement(event.target)) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (isEditableElement(event.target)) {
      return;
    }
    if (event.key === 'n') {
      event.preventDefault();
      jumpToColdLine('next');
    } else if (event.key === 'p') {
      event.preventDefault();
      jumpToColdLine('previous');
    }
  });

  onlyColdInput.checked = onlyCold;
  updateSignOutVisibility();
  updateLegendBar();
  runAsync(loadReport());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootViewer);
} else {
  bootViewer();
}
