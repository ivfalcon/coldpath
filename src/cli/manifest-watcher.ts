import { watch, type FSWatcher } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { IngestManifestResult } from '../collector/report.ts';
import { parseManifest, type Manifest } from '../core/manifest.ts';

const DEFAULT_DEBOUNCE_MS = 100;

export interface ManifestWatcherOptions {
  /** Delay in milliseconds to coalesce rapid filesystem events. Defaults to `100`. */
  readonly debounceMs?: number;
  readonly onIngest?: (result: IngestManifestResult) => void;
  readonly onError?: (message: string) => void;
}

export interface ManifestWatcher {
  close(): Promise<void>;
}

interface WatcherState {
  closed: boolean;
  watcher: FSWatcher | null;
  watchedDir: string | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  pendingLoad: Promise<void> | null;
  reloadQueued: boolean;
  closePromise: Promise<void> | undefined;
}

function isErrnoCode(error: unknown, codes: readonly string[]): boolean {
  if (error === null || typeof error !== 'object' || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch (error) {
    if (isErrnoCode(error, ['ENOENT', 'ENOTDIR'])) {
      return false;
    }
    throw error;
  }
}

async function findNearestExistingDir(targetDir: string): Promise<string> {
  let current = path.resolve(targetDir);
  while (!(await isExistingDirectory(current))) {
    const parent = path.dirname(current);
    if (parent === current) {
      return current;
    }
    current = parent;
  }
  return current;
}

/**
 * Loads a local Manifest file (tolerating cold-start `ENOENT`) and watches it
 * for debounced reloads. Watches the nearest existing ancestor directory until
 * the Manifest's parent directory is created.
 */
export async function startManifestWatcher(
  manifestPath: string,
  ingest: (manifest: Manifest) => IngestManifestResult,
  options?: ManifestWatcherOptions,
): Promise<ManifestWatcher> {
  const resolvedManifestPath = path.resolve(manifestPath);
  const manifestDir = path.dirname(resolvedManifestPath);
  const manifestFilename = path.basename(resolvedManifestPath);
  const debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS;

  const state: WatcherState = {
    closed: false,
    watcher: null,
    watchedDir: null,
    debounceTimer: null,
    pendingLoad: null,
    reloadQueued: false,
    closePromise: undefined,
  };

  const isClosed = (): boolean => state.closed;

  const tryLoadManifest = async (): Promise<void> => {
    if (isClosed()) {
      return;
    }

    let rawText: string;
    try {
      rawText = await readFile(resolvedManifestPath, 'utf8');
    } catch (error) {
      if (isErrnoCode(error, ['ENOENT', 'ENOTDIR'])) {
        return;
      }
      if (!isClosed()) {
        const message =
          error instanceof Error ? error.message : 'Failed to read manifest';
        options?.onError?.(
          `Failed to read ${resolvedManifestPath}: ${message}`,
        );
      }
      return;
    }

    if (isClosed()) {
      return;
    }

    const parsed = parseManifest(rawText);
    if (!parsed.ok) {
      options?.onError?.(
        `Skipping invalid manifest at ${resolvedManifestPath}: ${parsed.message}`,
      );
      return;
    }

    let result: IngestManifestResult;
    try {
      result = ingest(parsed.value);
    } catch (error) {
      if (!isClosed()) {
        const message =
          error instanceof Error ? error.message : 'Failed to ingest manifest';
        options?.onError?.(
          `Failed to ingest ${resolvedManifestPath}: ${message}`,
        );
      }
      return;
    }
    options?.onIngest?.(result);
  };

  const runLoadSerialized = (): void => {
    if (state.closed) {
      return;
    }
    if (state.pendingLoad !== null) {
      state.reloadQueued = true;
      return;
    }
    state.pendingLoad = tryLoadManifest().finally(() => {
      state.pendingLoad = null;
      if (state.reloadQueued && !state.closed) {
        state.reloadQueued = false;
        runLoadSerialized();
      }
    });
  };

  const scheduleReload = (): void => {
    if (state.closed) {
      return;
    }
    if (state.debounceTimer !== null) {
      clearTimeout(state.debounceTimer);
    }
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      runLoadSerialized();
    }, debounceMs);
  };

  const closeCurrentWatcher = (): void => {
    if (state.watcher !== null) {
      state.watcher.close();
      state.watcher = null;
      state.watchedDir = null;
    }
  };

  const reportWatchError = (error: unknown): void => {
    if (isClosed()) {
      return;
    }
    const message =
      error instanceof Error ? error.message : 'Failed to watch manifest';
    options?.onError?.(`Failed to watch ${resolvedManifestPath}: ${message}`);
  };

  const attachWatcher = async (): Promise<void> => {
    if (isClosed()) {
      return;
    }
    const targetDir = await findNearestExistingDir(manifestDir);
    if (isClosed() || state.watchedDir === targetDir) {
      return;
    }

    closeCurrentWatcher();
    const watchingManifestDir = targetDir === manifestDir;
    const nextWatcher = watch(targetDir, (_eventType, filename) => {
      if (state.closed) {
        return;
      }
      if (watchingManifestDir) {
        if (filename === null || filename === manifestFilename) {
          scheduleReload();
        }
        return;
      }
      // Ancestor directory changed: upgrade to manifestDir if it now exists,
      // and schedule a reload so a manifest written right after mkdir is never missed.
      attachWatcher()
        .then(() => {
          if (!state.closed && state.watchedDir === manifestDir) {
            scheduleReload();
          }
        })
        .catch(reportWatchError);
    });

    nextWatcher.on('error', () => {
      if (state.closed) {
        return;
      }
      closeCurrentWatcher();
      attachWatcher().catch(reportWatchError);
    });

    state.watcher = nextWatcher;
    state.watchedDir = targetDir;
  };

  await tryLoadManifest();
  await attachWatcher();

  return {
    close(): Promise<void> {
      if (state.closePromise !== undefined) {
        return state.closePromise;
      }
      state.closed = true;
      state.reloadQueued = false;
      if (state.debounceTimer !== null) {
        clearTimeout(state.debounceTimer);
        state.debounceTimer = null;
      }
      closeCurrentWatcher();
      state.closePromise = (state.pendingLoad ?? Promise.resolve()).then(
        () => undefined,
      );
      return state.closePromise;
    },
  };
}
