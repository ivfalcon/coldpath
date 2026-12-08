import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { instrument } from '../core/instrument.ts';
import { buildManifest, type Manifest } from '../core/manifest.ts';
import {
  startManifestWatcher,
  type ManifestWatcher,
} from './manifest-watcher.ts';

const tempDirs: string[] = [];
const lockedDirs: string[] = [];
const activeWatchers: ManifestWatcher[] = [];

async function createTempDirFixture(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'coldpath-watcher-test-'));
  tempDirs.push(dir);
  return dir;
}

function createManifestFixture(source: string, buildId: string): Manifest {
  const result = instrument(source, 'src/demo.ts');
  if (!result.ok) {
    throw new Error('Failed to instrument fixture source');
  }
  return buildManifest(result.value.probes, { buildId });
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Condition not met within ${String(timeoutMs)}ms`);
}

afterEach(async () => {
  while (activeWatchers.length > 0) {
    const watcher = activeWatchers.pop();
    if (watcher !== undefined) {
      await watcher.close();
    }
  }
  while (lockedDirs.length > 0) {
    const dir = lockedDirs.pop();
    if (dir !== undefined) {
      await chmod(dir, 0o755).catch(() => undefined);
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('startManifestWatcher', () => {
  test('should report synchronous ingest errors via onError during live reload without unhandled rejections', async () => {
    const rootDir = await createTempDirFixture();
    const manifestDir = path.join(rootDir, '.coldpath');
    const manifestPath = path.join(manifestDir, 'manifest.json');
    await mkdir(manifestDir, { recursive: true });

    const errors: string[] = [];
    const ingestedBuildIds: string[] = [];
    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    let shouldFailIngest = true;
    try {
      const watcher = await startManifestWatcher(
        manifestPath,
        (manifest) => {
          if (shouldFailIngest) {
            throw new Error('SQLITE_BUSY: database is locked');
          }
          ingestedBuildIds.push(manifest.buildId);
          return {
            buildId: manifest.buildId,
            probeCount: manifest.probes.length,
          };
        },
        {
          debounceMs: 30,
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      activeWatchers.push(watcher);

      const firstManifest = createManifestFixture(
        'export function f(a: boolean) { return a ? 1 : 0; }\n',
        'build-fail',
      );
      await writeFile(manifestPath, JSON.stringify(firstManifest), 'utf8');

      await waitForCondition(() => errors.length > 0);
      expect(errors[0]).toContain('SQLITE_BUSY: database is locked');

      shouldFailIngest = false;
      const secondManifest = createManifestFixture(
        'export function f(a: boolean) { return a ? 2 : 0; }\n',
        'build-recovered',
      );
      await writeFile(manifestPath, JSON.stringify(secondManifest), 'utf8');

      await waitForCondition(() =>
        ingestedBuildIds.includes('build-recovered'),
      );
      await watcher.close();

      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('should report re-attach errors via onError instead of causing unhandled rejections', async () => {
    const rootDir = await createTempDirFixture();
    const lockedParent = path.join(rootDir, 'restricted');
    const manifestPath = path.join(lockedParent, '.coldpath', 'manifest.json');

    const errors: string[] = [];
    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const watcher = await startManifestWatcher(
        manifestPath,
        (manifest) => ({
          buildId: manifest.buildId,
          probeCount: manifest.probes.length,
        }),
        {
          debounceMs: 30,
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      activeWatchers.push(watcher);

      // Create the parent directory and remove all permissions so re-attaching
      // triggers an EACCES error during stat/watch from the ancestor event.
      await mkdir(lockedParent, { recursive: true });
      lockedDirs.push(lockedParent);
      await chmod(lockedParent, 0o000);
      // Trigger an event in rootDir so the ancestor watcher attempts to re-attach.
      await writeFile(path.join(rootDir, 'trigger.tmp'), 'x', 'utf8');

      await waitForCondition(() => errors.length > 0);
      expect(errors[0]).toContain('Failed to watch');
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
