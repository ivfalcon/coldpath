import type { Manifest, Probe } from 'coldpath';
import {
  createHttpTransport,
  initColdpath,
  type FlushPayload,
} from 'coldpath/runtime';

import {
  evaluateCheckout,
  PRICING_TIERS,
  type CheckoutInput,
  type CheckoutQuote,
  type PricingTier,
} from './checkout.ts';
import checkoutSource from './checkout.ts?raw';
import { decodeCoverage, type BranchStatus } from './coverage.ts';
import './styles.css';

const MANIFEST_ENDPOINT = '/__coldpath/manifest.json';
const CHECKOUT_SOURCE_LINES = checkoutSource.split(/\r?\n/);

type ManifestLoadErrorReason =
  'not-found' | 'invalid-manifest' | 'request-failed';

type ManifestState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly manifest: Manifest }
  | { readonly status: 'error'; readonly reason: ManifestLoadErrorReason };

type FetchManifestResult =
  | { readonly ok: true; readonly value: Manifest }
  | { readonly ok: false; readonly reason: ManifestLoadErrorReason };

const MANIFEST_ERROR_MESSAGES: Record<ManifestLoadErrorReason, string> = {
  'not-found':
    'Manifest endpoint returned 404. Flushes are still recorded below, but Branch decoding requires a matching Manifest.',
  'invalid-manifest':
    'Manifest endpoint returned an invalid Manifest payload. Flushes are still recorded below, but Branch decoding requires a valid Manifest.',
  'request-failed':
    'Failed to load Manifest from endpoint. Flushes are still recorded below, but Branch decoding requires a matching Manifest.',
};

interface RecordedFlush {
  readonly index: number;
  readonly receivedAt: string;
  readonly payload: FlushPayload;
}

function getRequiredElement<T extends HTMLElement>(
  id: string,
  ctor: abstract new (...args: never[]) => T,
): T {
  const element = document.getElementById(id);
  if (!(element instanceof ctor)) {
    throw new Error(`Missing required playground element #${id}`);
  }
  return element;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isProbeShape(value: unknown): value is Probe {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.probeId === 'number' &&
    typeof value.branchHash === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.filePath === 'string' &&
    typeof value.line === 'number' &&
    typeof value.column === 'number'
  );
}

function isManifestShape(value: unknown): value is Manifest {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.version === 1 &&
    typeof value.buildId === 'string' &&
    Array.isArray(value.probes) &&
    value.probes.every(isProbeShape)
  );
}

async function fetchManifest(): Promise<FetchManifestResult> {
  let response: Response;
  try {
    response = await fetch(MANIFEST_ENDPOINT, { cache: 'no-store' });
  } catch {
    return { ok: false, reason: 'request-failed' };
  }

  if (response.status === 404) {
    return { ok: false, reason: 'not-found' };
  }
  if (!response.ok) {
    return { ok: false, reason: 'request-failed' };
  }

  try {
    const parsed: unknown = await response.json();
    return isManifestShape(parsed)
      ? { ok: true, value: parsed }
      : { ok: false, reason: 'invalid-manifest' };
  } catch {
    return { ok: false, reason: 'invalid-manifest' };
  }
}

function parseTier(raw: string): PricingTier {
  return PRICING_TIERS.find((tier) => tier === raw) ?? 'standard';
}

function readOptionalValue(raw: string): string | undefined {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readSourceSnippet(line: number): string {
  const rawLine = CHECKOUT_SOURCE_LINES[line - 1];
  return rawLine !== undefined ? rawLine.trim() : '';
}

function formatEndpointHost(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return 'no endpoint';
  }
  try {
    return new URL(trimmed).host;
  } catch {
    return trimmed;
  }
}

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function formatTimestamp(date: Date): string {
  return timeFormatter.format(date);
}

function createCodeCell(
  text: string,
  className: string,
  title?: string,
): HTMLTableCellElement {
  const cell = document.createElement('td');
  cell.className = className;
  const code = document.createElement('code');
  code.translate = false;
  code.textContent = text;
  if (title !== undefined) {
    code.title = title;
  }
  cell.append(code);
  return cell;
}

function renderBranchTable(
  tbody: HTMLTableSectionElement,
  branches: readonly BranchStatus[],
  warmBadge: HTMLElement,
  coldBadge: HTMLElement,
  emptyMessage: string,
): void {
  const warmCount = branches.filter((entry) => entry.state === 'warm').length;
  const coldCount = branches.length - warmCount;
  warmBadge.textContent = `Warm: ${String(warmCount)}`;
  coldBadge.textContent = `Cold: ${String(coldCount)}`;

  tbody.replaceChildren();
  if (branches.length === 0) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.className = 'empty-state';
    cell.textContent = emptyMessage;
    row.append(cell);
    tbody.append(row);
    return;
  }

  for (const { probe, state } of branches) {
    const row = document.createElement('tr');
    row.dataset.state = state;
    row.title = `Branch Hash: ${probe.branchHash}`;

    const idCell = document.createElement('th');
    idCell.scope = 'row';
    idCell.textContent = String(probe.probeId);

    const stateCell = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `state-badge state-${state}`;
    badge.textContent = state;
    stateCell.append(badge);

    const kindCell = createCodeCell(probe.kind, 'cell-kind');

    const lineCell = document.createElement('td');
    lineCell.className = 'cell-line';
    lineCell.textContent = `:${String(probe.line)}`;
    lineCell.title = `${probe.filePath}:${String(probe.line)}:${String(probe.column)}`;

    const snippet = readSourceSnippet(probe.line);
    const sourceCell = createCodeCell(
      snippet.length > 0 ? snippet : probe.filePath,
      'cell-source',
      snippet.length > 0
        ? `${snippet} (Branch Hash: ${probe.branchHash})`
        : probe.branchHash,
    );

    row.append(idCell, stateCell, kindCell, lineCell, sourceCell);
    tbody.append(row);
  }
}

function renderFlushLog(
  list: HTMLOListElement,
  summaryMeta: HTMLElement,
  flushes: readonly RecordedFlush[],
): void {
  summaryMeta.textContent = `${String(flushes.length)} emitted · Base64url bitset`;
  list.replaceChildren();
  if (flushes.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent =
      'No Flushes emitted yet. Evaluate checkout to emit a Flush.';
    list.append(empty);
    return;
  }

  for (const entry of flushes) {
    const item = document.createElement('li');
    item.className = 'flush-entry';
    item.textContent = `#${String(entry.index)} [${entry.receivedAt}]\n${JSON.stringify(entry.payload, null, 2)}`;
    list.append(item);
  }
}

function renderQuote(container: HTMLElement, quote: CheckoutQuote): void {
  container.textContent = `total=$${String(quote.total)} | shipping=$${String(quote.shipping)} | rule=${quote.appliedRule} | coupon=${quote.effectiveCoupon}`;
}

function setStatusBanner(banner: HTMLElement, message: string | null): void {
  if (message === null) {
    banner.textContent = '';
    banner.classList.add('hidden');
    return;
  }
  banner.textContent = message;
  banner.classList.remove('hidden');
}

function startPlayground(): void {
  const form = getRequiredElement('checkout-form', HTMLFormElement);
  const subtotalInput = getRequiredElement('subtotal-input', HTMLInputElement);
  const tierSelect = getRequiredElement('tier-select', HTMLSelectElement);
  const tenantSelect = getRequiredElement('tenant-select', HTMLSelectElement);
  const couponSelect = getRequiredElement('coupon-select', HTMLSelectElement);
  const legacyCheckbox = getRequiredElement(
    'legacy-checkout-checkbox',
    HTMLInputElement,
  );
  const expressCheckbox = getRequiredElement(
    'express-shipping-checkbox',
    HTMLInputElement,
  );
  const autoFlushCheckbox = getRequiredElement(
    'auto-flush-checkbox',
    HTMLInputElement,
  );
  const flushButton = getRequiredElement('flush-btn', HTMLButtonElement);
  const flushHint = getRequiredElement('flush-hint', HTMLElement);
  const collectorEnabledCheckbox = getRequiredElement(
    'collector-enabled-checkbox',
    HTMLInputElement,
  );
  const collectorUrlInput = getRequiredElement(
    'collector-url-input',
    HTMLInputElement,
  );
  const collectorStatus = getRequiredElement('collector-status', HTMLElement);
  const collectorSummaryMeta = getRequiredElement(
    'collector-summary-meta',
    HTMLElement,
  );
  const flushesSummaryMeta = getRequiredElement(
    'flushes-summary-meta',
    HTMLElement,
  );
  const quoteOutput = getRequiredElement('quote-output', HTMLElement);
  const statusBanner = getRequiredElement('status-banner', HTMLElement);
  const flushLog = getRequiredElement('flush-log', HTMLOListElement);
  const branchTableBody = getRequiredElement(
    'branch-table-body',
    HTMLTableSectionElement,
  );
  const buildIdBadge = getRequiredElement('build-id-badge', HTMLElement);
  const warmCountBadge = getRequiredElement('warm-count-badge', HTMLElement);
  const coldCountBadge = getRequiredElement('cold-count-badge', HTMLElement);

  let manifestState: ManifestState = { status: 'loading' };
  let lastPayload: FlushPayload | null = null;
  let hasBufferedHits = false;
  const flushes: RecordedFlush[] = [];

  const readSelectedTenant = (): string | undefined =>
    readOptionalValue(tenantSelect.value);

  const readFormState = (): CheckoutInput => {
    const parsedSubtotal = Number(subtotalInput.value);
    return {
      subtotal:
        Number.isFinite(parsedSubtotal) && parsedSubtotal >= 0
          ? parsedSubtotal
          : 0,
      tier: parseTier(tierSelect.value),
      tenant: readSelectedTenant(),
      legacyCheckout: legacyCheckbox.checked,
      expressShipping: expressCheckbox.checked,
      couponCode: readOptionalValue(couponSelect.value),
    };
  };

  const syncPendingFlushUi = (): void => {
    flushButton.classList.toggle('btn-pending', hasBufferedHits);
    flushHint.classList.toggle('hidden', !hasBufferedHits);
  };

  const syncCollectorSummary = (): void => {
    const stateLabel = collectorEnabledCheckbox.checked ? 'on' : 'off';
    collectorSummaryMeta.textContent = `${stateLabel} · ${formatEndpointHost(collectorUrlInput.value)}`;
  };

  const refreshCoverageView = (): void => {
    if (manifestState.status === 'loading') {
      buildIdBadge.textContent = 'Build ID: loading…';
      setStatusBanner(statusBanner, null);
      renderBranchTable(
        branchTableBody,
        [],
        warmCountBadge,
        coldCountBadge,
        'Loading Manifest…',
      );
      return;
    }

    if (manifestState.status === 'error') {
      buildIdBadge.textContent = 'Build ID: unavailable';
      setStatusBanner(
        statusBanner,
        MANIFEST_ERROR_MESSAGES[manifestState.reason],
      );
      renderBranchTable(
        branchTableBody,
        [],
        warmCountBadge,
        coldCountBadge,
        'Manifest unavailable. Run vite dev or vite build before preview to inspect decoded Branches.',
      );
      return;
    }

    const { manifest } = manifestState;

    buildIdBadge.textContent = `Build ID: ${manifest.buildId}`;

    if (!lastPayload) {
      setStatusBanner(statusBanner, null);
      const initialBranches: readonly BranchStatus[] = manifest.probes.map(
        (probe) => ({
          probe,
          state: 'cold',
        }),
      );
      renderBranchTable(
        branchTableBody,
        initialBranches,
        warmCountBadge,
        coldCountBadge,
        'No instrumented branches found in Manifest.',
      );
      return;
    }

    const decoded = decodeCoverage(manifest, lastPayload);
    if (!decoded.ok) {
      const reasonMessage =
        decoded.reason === 'build-id-mismatch'
          ? `Manifest Build ID (${manifest.buildId}) does not match Flush Build ID (${lastPayload.buildId}). Rebuild playground before running preview.`
          : 'Received malformed bitset payload from runtime Flush.';
      setStatusBanner(statusBanner, reasonMessage);
      return;
    }

    setStatusBanner(statusBanner, null);
    renderBranchTable(
      branchTableBody,
      decoded.value,
      warmCountBadge,
      coldCountBadge,
      'No instrumented branches found in Manifest.',
    );
  };

  const forwardToCollector = async (payload: FlushPayload): Promise<void> => {
    const endpoint = collectorUrlInput.value.trim();
    if (endpoint.length === 0) {
      collectorStatus.textContent =
        'Collector delivery skipped: endpoint URL is empty.';
      return;
    }

    collectorStatus.textContent = `Sending Flush to ${endpoint}…`;
    try {
      // Explicit content-type uses fetch(..., { keepalive: true }) so delivery
      // errors (such as Collector offline or 404 Unknown buildId) are reported honestly.
      const httpTransport = createHttpTransport(endpoint, {
        headers: { 'content-type': 'application/json' },
      });
      await httpTransport(payload);
      collectorStatus.textContent = `Delivered Flush (buildId=${payload.buildId}) to ${endpoint} at ${formatTimestamp(new Date())}.`;
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : 'Network request failed';
      collectorStatus.textContent = `Collector delivery failed (${endpoint}): ${detail}`;
    }
  };

  collectorEnabledCheckbox.addEventListener('change', () => {
    syncCollectorSummary();
    collectorStatus.textContent = collectorEnabledCheckbox.checked
      ? `Forwarding enabled for ${collectorUrlInput.value.trim() || '(no endpoint)'}. Next Flush will be delivered.`
      : 'Local Collector forwarding is off.';
  });

  collectorUrlInput.addEventListener('input', () => {
    syncCollectorSummary();
  });

  const handle = initColdpath({
    tenant: readSelectedTenant,
    transport(payload) {
      lastPayload = payload;
      hasBufferedHits = false;
      syncPendingFlushUi();
      flushes.unshift({
        index: flushes.length + 1,
        receivedAt: formatTimestamp(new Date()),
        payload,
      });
      renderFlushLog(flushLog, flushesSummaryMeta, flushes);
      refreshCoverageView();
      if (collectorEnabledCheckbox.checked) {
        return forwardToCollector(payload);
      }
      return undefined;
    },
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const quote = evaluateCheckout(readFormState());
    renderQuote(quoteOutput, quote);
    if (autoFlushCheckbox.checked) {
      handle.flush();
    } else {
      hasBufferedHits = true;
      syncPendingFlushUi();
    }
  });

  flushButton.addEventListener('click', () => {
    handle.flush();
  });

  // Only tear down on Vite HMR module replacement; coldpath/runtime owns
  // pagehide/visibilitychange exit flushing and should not be cancelled early.
  import.meta.hot?.dispose(() => {
    handle.dispose();
  });

  syncCollectorSummary();

  fetchManifest()
    .then((result) => {
      manifestState = result.ok
        ? { status: 'ready', manifest: result.value }
        : { status: 'error', reason: result.reason };
      refreshCoverageView();
    })
    .catch(() => {
      manifestState = { status: 'error', reason: 'request-failed' };
      refreshCoverageView();
    });
}

startPlayground();
