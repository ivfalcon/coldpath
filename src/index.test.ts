import {
  access,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build as viteBuild } from 'vite';
import { describe, expect, test } from 'vitest';

import { parseManifest } from './core/manifest.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLAYGROUND_ROOT = resolve(REPO_ROOT, 'playground');
const PLAYGROUND_MANIFEST_PATH = resolve(
  PLAYGROUND_ROOT,
  '.coldpath/manifest.json',
);

interface SubpathExportTarget {
  readonly types: string;
  readonly import: string;
}

interface PackageManifest {
  readonly private?: boolean;
  readonly license?: string;
  readonly repository?: { readonly type?: string; readonly url?: string };
  readonly bin?: Readonly<Record<string, string>>;
  readonly sideEffects?: boolean;
  readonly files?: readonly string[];
  readonly exports?: Readonly<Record<string, SubpathExportTarget>>;
}

const EXPECTED_SUBPATH_EXPORTS: Readonly<Record<string, readonly string[]>> = {
  '.': [
    'BRANCH_KINDS',
    'MANIFEST_VERSION',
    'buildManifest',
    'instrument',
    'parseManifest',
  ],
  './bitset': [
    'createBitset',
    'decodeBitset',
    'encodeBitset',
    'hasHit',
    'recordHit',
  ],
  './runtime': ['__cp', 'createHttpTransport', 'initColdpath'],
  './vite': ['coldpath'],
  './rollup': ['coldpath'],
  './rolldown': ['coldpath'],
  './webpack': ['coldpath'],
  './rspack': ['coldpath'],
  './esbuild': ['coldpath'],
  './collector': ['OBSERVATION_WINDOWS', 'createCollector'],
};

async function readPackageManifest(): Promise<PackageManifest> {
  const raw = await readFile(resolve(REPO_ROOT, 'package.json'), 'utf8');
  return JSON.parse(raw) as PackageManifest;
}

async function listFilesRecursively(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursively(fullPath)));
    } else {
      files.push(fullPath);
    }
  }
  return files;
}

async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

describe('package exports', () => {
  describe('when built with tsdown', () => {
    test('should declare sideEffects-free dist exports for all 10 subpaths with matching ESM and d.ts artifacts', async () => {
      const pkg = await readPackageManifest();

      expect(pkg.private).toBeUndefined();
      expect(pkg.license).toBe('MIT');
      expect(pkg.repository?.url).toBe(
        'git+https://github.com/ivfalcon/coldpath.git',
      );
      expect(pkg.bin?.['coldpath']).toBe('./dist/cli.js');
      expect(pkg.sideEffects).toBe(false);
      expect(pkg.files).toEqual(['dist', 'README.md', 'LICENSE']);
      expect(Object.keys(pkg.exports ?? {}).sort()).toEqual(
        Object.keys(EXPECTED_SUBPATH_EXPORTS).sort(),
      );

      for (const [subpath, expectedSymbols] of Object.entries(
        EXPECTED_SUBPATH_EXPORTS,
      )) {
        const target = pkg.exports?.[subpath];
        expect(target, `missing exports entry for ${subpath}`).toBeDefined();
        if (!target) {
          continue;
        }

        const jsPath = resolve(REPO_ROOT, target.import);
        const dtsPath = resolve(REPO_ROOT, target.types);

        await expect(access(jsPath)).resolves.toBeUndefined();
        await expect(access(dtsPath)).resolves.toBeUndefined();

        const dtsContent = await readFile(dtsPath, 'utf8');
        if (subpath === './webpack' || subpath === './rspack') {
          expect(dtsContent).toMatch(/from ['"]unplugin['"]/);
          expect(dtsContent).not.toMatch(
            /\b(WebpackPluginInstance|RspackPluginInstance)\b/,
          );
        }

        const loaded = (await import(pathToFileURL(jsPath).href)) as Record<
          string,
          unknown
        >;
        expect(Object.keys(loaded).sort()).toEqual([...expectedSymbols].sort());
      }
    });
  });

  describe('when building the interactive playground with coldpath/vite', () => {
    test('should emit a fresh Manifest outside public build output and inject Build ID into the bundle', async () => {
      const previousManifest = await readOptionalFile(PLAYGROUND_MANIFEST_PATH);
      const tempOutDir = await mkdtemp(join(tmpdir(), 'coldpath-playground-'));

      try {
        await rm(PLAYGROUND_MANIFEST_PATH, { force: true });

        await viteBuild({
          configFile: resolve(PLAYGROUND_ROOT, 'vite.config.ts'),
          root: PLAYGROUND_ROOT,
          logLevel: 'silent',
          build: {
            outDir: tempOutDir,
            emptyOutDir: true,
          },
        });

        const rawManifest = await readFile(PLAYGROUND_MANIFEST_PATH, 'utf8');
        const parsed = parseManifest(JSON.parse(rawManifest));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) {
          return;
        }

        expect(parsed.value.probes.length).toBeGreaterThan(0);
        expect(
          new Set(parsed.value.probes.map((probe) => probe.filePath)),
        ).toEqual(new Set(['src/checkout.ts']));

        const emittedFiles = await listFilesRecursively(tempOutDir);
        expect(
          emittedFiles.some(
            (file) =>
              file.endsWith('manifest.json') || file.includes('.coldpath'),
          ),
        ).toBe(false);

        const jsBundles = emittedFiles.filter((file) => file.endsWith('.js'));
        expect(jsBundles.length).toBeGreaterThan(0);

        const bundleContents = await Promise.all(
          jsBundles.map((file) => readFile(file, 'utf8')),
        );
        const combinedJs = bundleContents.join('\n');
        expect(combinedJs).toContain(parsed.value.buildId);
        expect(combinedJs).not.toContain('__COLDPATH_BUILD_ID__');
        expect(combinedJs).not.toContain('__COLDPATH_PROBE_COUNT__');
      } finally {
        await rm(tempOutDir, { recursive: true, force: true });
        if (previousManifest !== undefined) {
          await writeFile(PLAYGROUND_MANIFEST_PATH, previousManifest, 'utf8');
        } else {
          await rm(PLAYGROUND_MANIFEST_PATH, { force: true });
        }
      }
    });
  });
});
