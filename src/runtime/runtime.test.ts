import { afterEach, describe, expect, test, vi } from 'vitest';

import { decodeBitset, hasHit } from '../core/bitset.ts';
import type { ColdpathHandle, FlushPayload } from './index.ts';

const BUILD_ID_FIXTURE = 'a1b2c3d4e5f60718';

function warmProbeIds(encodedBitset: string, probeCount: number): number[] {
  const decoded = decodeBitset(encodedBitset, probeCount);
  if (!decoded.ok) {
    throw new Error(`Expected valid bitset, received "${encodedBitset}"`);
  }
  const warm: number[] = [];
  for (let id = 0; id < probeCount; id += 1) {
    if (hasHit(decoded.value, id)) {
      warm.push(id);
    }
  }
  return warm;
}

async function loadRuntime() {
  vi.resetModules();
  return import('./index.ts');
}

describe('coldpath/runtime', () => {
  let activeHandle: ColdpathHandle | undefined;

  afterEach(() => {
    activeHandle?.dispose();
    activeHandle = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('when probes execute before and after initColdpath', () => {
    test('should record hits in a dynamically growing bitset and emit a padded Flush payload', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      __cp(0);
      __cp(9);

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        probeCount: 16,
      });

      __cp(14);
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(1);
      const [firstFlush] = recordedFlushes;
      expect(firstFlush).toBeDefined();
      expect(firstFlush?.buildId).toBe(BUILD_ID_FIXTURE);
      expect('tenant' in (firstFlush ?? {})).toBe(false);
      expect(warmProbeIds(firstFlush?.bitset ?? '', 16)).toEqual([0, 9, 14]);
    });

    test('should ignore invalid probe IDs without throwing or marking the session dirty', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
      });

      __cp(-1);
      __cp(Number.NaN);
      __cp(Number.POSITIVE_INFINITY);
      __cp(1.5);
      __cp(0x1_0000_0000);
      activeHandle.flush();

      expect(recordedFlushes).toEqual([]);
    });

    test('should skip duplicate hits and emit cumulative bitsets on new hits in dynamic mode', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
      });

      __cp(2);
      activeHandle.flush();
      __cp(2);
      activeHandle.flush();
      __cp(11);
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(2);
      const firstDecoded = decodeBitset(recordedFlushes[0]?.bitset ?? '', 16, {
        allowShorter: true,
      });
      const secondDecoded = decodeBitset(recordedFlushes[1]?.bitset ?? '', 16, {
        allowShorter: true,
      });
      expect(firstDecoded.ok).toBe(true);
      expect(secondDecoded.ok).toBe(true);
      if (firstDecoded.ok && secondDecoded.ok) {
        expect(hasHit(firstDecoded.value, 2)).toBe(true);
        expect(hasHit(firstDecoded.value, 11)).toBe(false);
        expect(hasHit(secondDecoded.value, 2)).toBe(true);
        expect(hasHit(secondDecoded.value, 11)).toBe(true);
      }
    });
  });

  describe('when resolving build metadata and validating init options', () => {
    test('should use injected build metadata when options omit buildId and probeCount', async () => {
      vi.stubGlobal('__COLDPATH_BUILD_ID__', 'f0e1d2c3b4a59687');
      vi.stubGlobal('__COLDPATH_PROBE_COUNT__', 12);

      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
      });

      __cp(3);
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(1);
      expect(recordedFlushes[0]?.buildId).toBe('f0e1d2c3b4a59687');
      expect(warmProbeIds(recordedFlushes[0]?.bitset ?? '', 12)).toEqual([3]);
    });

    test('should stay a silent no-op when buildId is absent from both bundler and options', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
      });

      __cp(1);
      activeHandle.flush();

      expect(recordedFlushes).toEqual([]);
    });

    test.each([
      ['blank buildId', { buildId: '   ' }],
      ['padded buildId', { buildId: ' abc ' }],
      ['negative probeCount', { buildId: BUILD_ID_FIXTURE, probeCount: -1 }],
      ['fractional probeCount', { buildId: BUILD_ID_FIXTURE, probeCount: 2.5 }],
      ['NaN probeCount', { buildId: BUILD_ID_FIXTURE, probeCount: Number.NaN }],
      ['negative sampleRate', { buildId: BUILD_ID_FIXTURE, sampleRate: -0.1 }],
      ['sampleRate above 1', { buildId: BUILD_ID_FIXTURE, sampleRate: 1.1 }],
      ['NaN sampleRate', { buildId: BUILD_ID_FIXTURE, sampleRate: Number.NaN }],
      [
        'zero flushIntervalMs',
        { buildId: BUILD_ID_FIXTURE, flushIntervalMs: 0 },
      ],
      [
        'NaN flushIntervalMs',
        { buildId: BUILD_ID_FIXTURE, flushIntervalMs: Number.NaN },
      ],
    ])('should throw RangeError for %s', async (_label, invalidOptions) => {
      const { initColdpath } = await loadRuntime();

      expect(() =>
        initColdpath({
          transport: () => undefined,
          ...invalidOptions,
        }),
      ).toThrow(RangeError);
    });

    test('should throw RangeError when injected __COLDPATH_PROBE_COUNT__ is NaN', async () => {
      vi.stubGlobal('__COLDPATH_BUILD_ID__', BUILD_ID_FIXTURE);
      vi.stubGlobal('__COLDPATH_PROBE_COUNT__', Number.NaN);

      const { initColdpath } = await loadRuntime();

      expect(() => initColdpath({ transport: () => undefined })).toThrow(
        RangeError,
      );
    });
  });

  describe('when tenant attribution is configured', () => {
    test('should trim static tenant and omit blank tenant values', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        tenant: '  acme-corp  ',
      });

      __cp(0);
      activeHandle.flush();

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        tenant: '   ',
      });

      __cp(1);
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(2);
      expect(recordedFlushes[0]?.tenant).toBe('acme-corp');
      expect('tenant' in (recordedFlushes[1] ?? {})).toBe(false);
    });

    test('should evaluate tenant getter live on each Flush and omit undefined or blank values', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];
      let currentTenant: string | undefined;

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        tenant: () => currentTenant,
      });

      __cp(0);
      activeHandle.flush();

      currentTenant = '   ';
      __cp(1);
      activeHandle.flush();

      currentTenant = '  client_42 ';
      __cp(2);
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(3);
      expect('tenant' in (recordedFlushes[0] ?? {})).toBe(false);
      expect('tenant' in (recordedFlushes[1] ?? {})).toBe(false);
      expect(recordedFlushes[2]?.tenant).toBe('client_42');
    });
  });

  describe('when sampleRate filters sessions', () => {
    test('should disable recording and flushing when sampleRate is 0', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      __cp(0);
      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        sampleRate: 0,
      });

      __cp(4);
      activeHandle.flush();

      expect(recordedFlushes).toEqual([]);
    });

    test('should disable recording when Math.random() meets or exceeds sampleRate', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        sampleRate: 0.5,
      });

      __cp(2);
      activeHandle.flush();

      expect(recordedFlushes).toEqual([]);
    });
  });

  describe('when transport fails', () => {
    test('should mark the session dirty again after a synchronous throw or rejected Promise', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];
      let attempt = 0;

      activeHandle = initColdpath({
        transport: (payload) => {
          attempt += 1;
          if (attempt === 1) {
            throw new Error('sync transport failure');
          }
          if (attempt === 2) {
            return Promise.reject(new Error('async transport failure'));
          }
          recordedFlushes.push(payload);
          return undefined;
        },
        buildId: BUILD_ID_FIXTURE,
        probeCount: 8,
      });

      __cp(3);
      expect(() => {
        activeHandle?.flush();
      }).not.toThrow();

      activeHandle.flush();
      await Promise.resolve();
      await Promise.resolve();

      activeHandle.flush();

      expect(attempt).toBe(3);
      expect(recordedFlushes).toHaveLength(1);
      expect(warmProbeIds(recordedFlushes[0]?.bitset ?? '', 8)).toEqual([3]);
    });

    test('should keep the session dirty when a tenant getter throws before dispatch', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];
      let shouldThrow = true;

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        probeCount: 8,
        tenant: () => {
          if (shouldThrow) {
            throw new Error('tenant store unavailable');
          }
          return 'acme-corp';
        },
      });

      __cp(4);
      expect(() => {
        activeHandle?.flush();
      }).toThrow('tenant store unavailable');
      expect(recordedFlushes).toEqual([]);

      shouldThrow = false;
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(1);
      expect(recordedFlushes[0]?.tenant).toBe('acme-corp');
      expect(warmProbeIds(recordedFlushes[0]?.bitset ?? '', 8)).toEqual([4]);
    });

    test('should not retry when a JavaScript transport returns null', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: ((payload: FlushPayload) => {
          recordedFlushes.push(payload);
          return null;
        }) as unknown as (payload: FlushPayload) => void,
        buildId: BUILD_ID_FIXTURE,
      });

      __cp(1);
      activeHandle.flush();
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(1);
    });

    test('should ignore a late rejection from a disposed session', async () => {
      const { __cp, initColdpath } = await loadRuntime();
      const secondFlushes: FlushPayload[] = [];
      let rejectFirstFlush: ((reason?: unknown) => void) | undefined;

      const firstHandle = initColdpath({
        transport: () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirstFlush = reject;
          }),
        buildId: BUILD_ID_FIXTURE,
      });

      __cp(0);
      firstHandle.flush();

      initColdpath({
        transport: () => undefined,
        buildId: BUILD_ID_FIXTURE,
        sampleRate: 0,
      });

      rejectFirstFlush?.(new Error('stale network failure'));
      await Promise.resolve();
      await Promise.resolve();

      activeHandle = initColdpath({
        transport: (payload) => {
          secondFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
      });
      activeHandle.flush();

      expect(secondFlushes).toEqual([]);
    });
  });

  describe('when lifecycle signals fire', () => {
    test('should flush on browser visibilitychange (hidden) and pagehide, and detach on dispose', async () => {
      const documentTarget = Object.assign(new EventTarget(), {
        visibilityState: 'visible',
      });
      const windowTarget = new EventTarget();
      const removeDocListenerMock = vi.spyOn(
        documentTarget,
        'removeEventListener',
      );
      const removeWinListenerMock = vi.spyOn(
        windowTarget,
        'removeEventListener',
      );
      vi.stubGlobal('document', documentTarget);
      vi.stubGlobal('window', windowTarget);

      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
      });

      __cp(0);
      documentTarget.dispatchEvent(new Event('visibilitychange'));
      expect(recordedFlushes).toHaveLength(0);

      documentTarget.visibilityState = 'hidden';
      documentTarget.dispatchEvent(new Event('visibilitychange'));
      expect(recordedFlushes).toHaveLength(1);

      __cp(1);
      windowTarget.dispatchEvent(new Event('pagehide'));
      expect(recordedFlushes).toHaveLength(2);

      activeHandle.dispose();
      expect(removeDocListenerMock).toHaveBeenCalledWith(
        'visibilitychange',
        expect.any(Function),
      );
      expect(removeWinListenerMock).toHaveBeenCalledWith(
        'pagehide',
        expect.any(Function),
      );
      __cp(2);
      documentTarget.dispatchEvent(new Event('visibilitychange'));
      windowTarget.dispatchEvent(new Event('pagehide'));
      activeHandle.flush();

      expect(recordedFlushes).toHaveLength(2);
    });

    test('should flush on Node beforeExit and detach the listener on dispose', async () => {
      const beforeCount = process.listenerCount('beforeExit');
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
      });

      expect(process.listenerCount('beforeExit')).toBe(beforeCount + 1);

      __cp(5);
      process.emit('beforeExit', 0);
      expect(recordedFlushes).toHaveLength(1);

      activeHandle.dispose();
      expect(process.listenerCount('beforeExit')).toBe(beforeCount);

      __cp(6);
      process.emit('beforeExit', 0);
      expect(recordedFlushes).toHaveLength(1);
    });

    test('should flush periodically on flushIntervalMs only when dirty and clear the timer on dispose', async () => {
      vi.useFakeTimers();
      const { __cp, initColdpath } = await loadRuntime();
      const recordedFlushes: FlushPayload[] = [];

      activeHandle = initColdpath({
        transport: (payload) => {
          recordedFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        flushIntervalMs: 5_000,
      });

      __cp(0);
      vi.advanceTimersByTime(5_000);
      expect(recordedFlushes).toHaveLength(1);

      vi.advanceTimersByTime(5_000);
      expect(recordedFlushes).toHaveLength(1);

      __cp(1);
      expect(vi.getTimerCount()).toBe(1);
      activeHandle.dispose();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(10_000);
      expect(recordedFlushes).toHaveLength(1);
    });

    test('should dispose prior listeners and timers when re-initialized', async () => {
      vi.useFakeTimers();
      const windowTarget = new EventTarget();
      vi.stubGlobal('window', windowTarget);
      const beforeCount = process.listenerCount('beforeExit');

      const { __cp, initColdpath } = await loadRuntime();
      const firstFlushes: FlushPayload[] = [];
      const secondFlushes: FlushPayload[] = [];

      const firstHandle = initColdpath({
        transport: (payload) => {
          firstFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        flushIntervalMs: 1_000,
      });

      activeHandle = initColdpath({
        transport: (payload) => {
          secondFlushes.push(payload);
        },
        buildId: BUILD_ID_FIXTURE,
        flushIntervalMs: 1_000,
      });

      expect(process.listenerCount('beforeExit')).toBe(beforeCount + 1);
      expect(vi.getTimerCount()).toBe(1);

      __cp(0);
      firstHandle.flush();
      windowTarget.dispatchEvent(new Event('pagehide'));
      vi.advanceTimersByTime(2_000);

      expect(firstFlushes).toEqual([]);
      expect(secondFlushes).toHaveLength(1);
    });
  });
});
