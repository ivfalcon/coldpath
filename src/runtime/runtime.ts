import { encodeBitset } from '../core/bitset.ts';

declare const __COLDPATH_BUILD_ID__: unknown;
declare const __COLDPATH_PROBE_COUNT__: unknown;

export interface FlushPayload {
  readonly buildId: string;
  /** Unpadded Base64url bitset (padded to `ceil(probeCount / 8)` when `probeCount` is known). */
  readonly bitset: string;
  readonly tenant?: string;
}

export type Transport = (payload: FlushPayload) => void | Promise<void>;

export type TenantSource = string | (() => string | undefined);

export interface ColdpathInitOptions {
  readonly transport: Transport;
  /** Static Tenant label or live getter evaluated on each Flush; omitted when undefined/blank. */
  readonly tenant?: TenantSource;
  /** Session-level sampling ratio in `[0, 1]`. Defaults to `1`. */
  readonly sampleRate?: number;
  /** Optional periodic Flush interval in milliseconds (must be finite and `> 0`). */
  readonly flushIntervalMs?: number;
  /** Overrides build-time injected Build ID. */
  readonly buildId?: string;
  /** Overrides build-time injected total Probe count for exact bitset padding. */
  readonly probeCount?: number;
}

export interface ColdpathHandle {
  readonly flush: () => void;
  readonly dispose: () => void;
}

let bitset = new Uint8Array(0);
let usedBytes = 0;
let dirty = false;
let sampled = true;
let activeDispose: (() => void) | undefined;

interface EventListenerHost {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

interface DocumentHost extends EventListenerHost {
  readonly visibilityState?: string;
}

interface ProcessHost {
  on: (event: string, listener: () => void) => unknown;
  off: (event: string, listener: () => void) => unknown;
}

interface RuntimeGlobals {
  readonly document?: DocumentHost;
  readonly window?: EventListenerHost;
  readonly process?: ProcessHost;
}

function isValidBuildId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.trim() === value
  );
}

function ensureCapacity(byteIndex: number): void {
  const required = byteIndex + 1;
  if (required > bitset.length) {
    const next = new Uint8Array(Math.max(bitset.length * 2, required));
    next.set(bitset);
    bitset = next;
  }
  if (required > usedBytes) {
    usedBytes = required;
  }
}

/**
 * Records a Probe hit for `probeId` in the cumulative in-memory bitset.
 * Never throws on out-of-range or invalid IDs.
 */
export function __cp(probeId: number): void {
  if (
    !sampled ||
    !Number.isInteger(probeId) ||
    probeId < 0 ||
    probeId > 0x7fffffff
  ) {
    return;
  }
  const byteIndex = probeId >>> 3;
  ensureCapacity(byteIndex);
  const mask = 1 << (probeId & 7);
  const current = bitset[byteIndex] ?? 0;
  if ((current & mask) === 0) {
    bitset[byteIndex] = current | mask;
    dirty = true;
  }
}

function serializeBitset(expectedBytes: number): string {
  const targetBytes = Math.max(usedBytes, expectedBytes);
  if (targetBytes <= bitset.length) {
    return encodeBitset(bitset.subarray(0, targetBytes));
  }
  const padded = new Uint8Array(targetBytes);
  padded.set(bitset.subarray(0, usedBytes));
  return encodeBitset(padded);
}

function resolveBuildMetadata(options: ColdpathInitOptions): {
  readonly buildId: string | undefined;
  readonly expectedBytes: number;
} {
  if (options.buildId !== undefined && !isValidBuildId(options.buildId)) {
    throw new RangeError(
      'buildId must be a non-empty string without leading or trailing whitespace',
    );
  }
  const injectedBuildId =
    typeof __COLDPATH_BUILD_ID__ !== 'undefined'
      ? __COLDPATH_BUILD_ID__
      : undefined;
  const buildId =
    options.buildId ??
    (isValidBuildId(injectedBuildId) ? injectedBuildId : undefined);

  const rawProbeCount =
    options.probeCount ??
    (typeof __COLDPATH_PROBE_COUNT__ !== 'undefined'
      ? __COLDPATH_PROBE_COUNT__
      : undefined);
  if (
    rawProbeCount !== undefined &&
    (typeof rawProbeCount !== 'number' ||
      !Number.isSafeInteger(rawProbeCount) ||
      rawProbeCount < 0)
  ) {
    throw new RangeError('probeCount must be a non-negative safe integer');
  }

  return {
    buildId,
    expectedBytes:
      rawProbeCount !== undefined ? Math.ceil(rawProbeCount / 8) : 0,
  };
}

function validateTimingAndSampling(options: ColdpathInitOptions): number {
  const sampleRate = options.sampleRate ?? 1;
  if (!Number.isFinite(sampleRate) || sampleRate < 0 || sampleRate > 1) {
    throw new RangeError(
      `sampleRate must be a finite number between 0 and 1, received ${String(sampleRate)}`,
    );
  }
  if (
    options.flushIntervalMs !== undefined &&
    (!Number.isFinite(options.flushIntervalMs) || options.flushIntervalMs <= 0)
  ) {
    throw new RangeError(
      `flushIntervalMs must be a finite positive number, received ${String(options.flushIntervalMs)}`,
    );
  }
  return sampleRate;
}

function resolveTenant(source?: TenantSource): string | undefined {
  const raw = typeof source === 'function' ? source() : source;
  const trimmed = raw?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

function dispatchFlush(
  transport: Transport,
  payload: FlushPayload,
  onError: () => void,
): void {
  try {
    const result = transport(payload);
    if (result && typeof result.catch === 'function') {
      void result.catch(onError);
    }
  } catch {
    onError();
  }
}

function attachLifecycleSignals(
  flush: () => void,
  flushIntervalMs?: number,
): () => void {
  const cleanups: (() => void)[] = [];
  const env = globalThis as RuntimeGlobals;

  const doc = env.document;
  if (doc !== undefined && typeof doc.addEventListener === 'function') {
    const onVisibilityChange = (): void => {
      if (doc.visibilityState === 'hidden') {
        flush();
      }
    };
    doc.addEventListener('visibilitychange', onVisibilityChange);
    cleanups.push(() => {
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    });
  }

  const win = env.window;
  if (win !== undefined && typeof win.addEventListener === 'function') {
    win.addEventListener('pagehide', flush);
    cleanups.push(() => {
      win.removeEventListener('pagehide', flush);
    });
  }

  const proc = env.process;
  if (
    proc !== undefined &&
    typeof proc.on === 'function' &&
    typeof proc.off === 'function'
  ) {
    proc.on('beforeExit', flush);
    cleanups.push(() => {
      proc.off('beforeExit', flush);
    });
  }

  if (flushIntervalMs !== undefined) {
    const timer = setInterval(flush, flushIntervalMs);
    if (typeof timer === 'object' && typeof timer.unref === 'function') {
      timer.unref();
    }
    cleanups.push(() => {
      clearInterval(timer);
    });
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}

const NOOP = (): void => undefined;
const NOOP_HANDLE: ColdpathHandle = { flush: NOOP, dispose: NOOP };

/**
 * Configures Flush delivery and lifecycle triggers for the current session.
 * Disposes any previously active session's listeners and timers before wiring new ones.
 * Returns a `{ flush, dispose }` handle with symmetric teardown.
 * Throws `RangeError` if configuration options are invalid.
 */
export function initColdpath(options: ColdpathInitOptions): ColdpathHandle {
  const sampleRate = validateTimingAndSampling(options);
  const { buildId, expectedBytes } = resolveBuildMetadata(options);

  activeDispose?.();

  sampled = sampleRate === 1 || (sampleRate > 0 && Math.random() < sampleRate);
  if (!sampled) {
    bitset = new Uint8Array(0);
    usedBytes = 0;
    dirty = false;
    return NOOP_HANDLE;
  }
  if (buildId === undefined) {
    return NOOP_HANDLE;
  }

  const flush = (): void => {
    if (activeDispose !== dispose || !sampled || !dirty) {
      return;
    }
    const tenant = resolveTenant(options.tenant);
    const payload: FlushPayload =
      tenant !== undefined
        ? { buildId, bitset: serializeBitset(expectedBytes), tenant }
        : { buildId, bitset: serializeBitset(expectedBytes) };
    dirty = false;
    dispatchFlush(options.transport, payload, () => {
      if (activeDispose === dispose) {
        dirty = true;
      }
    });
  };

  const detach = attachLifecycleSignals(flush, options.flushIntervalMs);
  const dispose = (): void => {
    if (activeDispose !== dispose) {
      return;
    }
    activeDispose = undefined;
    detach();
  };
  activeDispose = dispose;

  return { flush, dispose };
}
