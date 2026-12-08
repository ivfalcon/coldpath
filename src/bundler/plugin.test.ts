import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { build as esbuildBuild } from 'esbuild';
import { rollup, type Plugin as RollupPlugin } from 'rollup';
import { build as viteBuild, createServer as createViteServer } from 'vite';
import { afterEach, describe, expect, test } from 'vitest';

import { decodeBitset, hasHit } from '../core/bitset.ts';
import { parseManifest, type Manifest } from '../core/manifest.ts';
import { type FlushPayload } from '../runtime/index.ts';
import { coldpath as coldpathEsbuild } from './esbuild.ts';
import { coldpath as coldpathRollup } from './rollup.ts';
import { coldpath as coldpathVite } from './vite.ts';

const RUNTIME_ENTRY_PATH = path.resolve(
  import.meta.dirname,
  '../runtime/index.ts',
);

const PRICING_FIXTURE = [
  'export function calculateTotal(isVip: boolean, subtotal: number): number {',
  '  if (isVip) {',
  '    return subtotal * 0.8;',
  '  }',
  '  return subtotal;',
  '}',
  '',
].join('\n');

const SHIPPING_FIXTURE = [
  'export function shippingCost(express: boolean): number {',
  '  return express ? 15 : 5;',
  '}',
  '',
].join('\n');

const ENTRY_FIXTURE = [
  "import { initColdpath } from 'coldpath/runtime';",
  "import { calculateTotal } from './pricing.ts';",
  "import { shippingCost } from './shipping.ts';",
  '',
  'export function runScenario(isVip: boolean, express: boolean) {',
  '  const flushes = [];',
  '  const handle = initColdpath({',
  '    transport(payload) {',
  '      flushes.push(payload);',
  '    },',
  '  });',
  '  const total = calculateTotal(isVip, 100) + shippingCost(express);',
  '  handle.flush();',
  '  handle.dispose();',
  '  return { total, flushes };',
  '}',
  '',
].join('\n');

interface RunScenarioModule {
  readonly runScenario: (
    isVip: boolean,
    express: boolean,
  ) => { readonly total: number; readonly flushes: readonly FlushPayload[] };
}

const tempDirs: string[] = [];

async function createProjectFixture(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'coldpath-bundler-'));
  tempDirs.push(dir);
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await Promise.all([
    writeFile(path.join(dir, 'src', 'pricing.ts'), PRICING_FIXTURE, 'utf8'),
    writeFile(path.join(dir, 'src', 'shipping.ts'), SHIPPING_FIXTURE, 'utf8'),
    writeFile(path.join(dir, 'src', 'entry.ts'), ENTRY_FIXTURE, 'utf8'),
  ]);
  return dir;
}

function classifyBranches(
  manifest: Manifest,
  encodedBitset: string,
  options?: { readonly allowShorter?: boolean },
): { readonly warm: string[]; readonly cold: string[] } {
  const decoded = decodeBitset(encodedBitset, manifest.probes.length, options);
  if (!decoded.ok) {
    throw new Error(`Expected valid bitset, got ${decoded.reason}`);
  }

  const warm: string[] = [];
  const cold: string[] = [];
  for (const probe of manifest.probes) {
    const label = `${probe.filePath}:${probe.kind}`;
    if (hasHit(decoded.value, probe.probeId)) {
      warm.push(label);
    } else {
      cold.push(label);
    }
  }
  return { warm: warm.sort(), cold: cold.sort() };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('coldpath bundler plugins', () => {
  describe('when building a multi-file project with Vite production build', () => {
    test('should emit .coldpath/manifest.json outside dist and record exact warm and cold branches with injected build metadata', async () => {
      const root = await createProjectFixture();
      const outDir = path.join(root, 'dist');

      await viteBuild({
        root,
        logLevel: 'silent',
        resolve: {
          alias: {
            'coldpath/runtime': RUNTIME_ENTRY_PATH,
          },
        },
        plugins: [coldpathVite()],
        build: {
          outDir,
          minify: false,
          lib: {
            entry: path.join(root, 'src', 'entry.ts'),
            formats: ['es'],
            fileName: () => 'bundle.mjs',
          },
        },
      });

      const manifestRaw = await readFile(
        path.join(root, '.coldpath', 'manifest.json'),
        'utf8',
      );
      const parsed = parseManifest(manifestRaw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) {
        return;
      }

      const distEntries = await readdir(outDir);
      expect(distEntries).toEqual(['bundle.mjs']);

      const bundleUrl = `${pathToFileURL(path.join(outDir, 'bundle.mjs')).href}?run=1`;
      const mod = (await import(bundleUrl)) as RunScenarioModule;
      const { total, flushes } = mod.runScenario(true, false);

      expect(total).toBe(85);
      expect(flushes).toHaveLength(1);
      expect(flushes[0]?.buildId).toBe(parsed.value.buildId);

      const { warm, cold } = classifyBranches(
        parsed.value,
        flushes[0]?.bitset ?? '',
      );
      expect(warm).toEqual([
        'src/pricing.ts:if-consequent',
        'src/shipping.ts:ternary-alternate',
      ]);
      expect(cold).toEqual([
        'src/pricing.ts:if-implicit-else',
        'src/shipping.ts:ternary-consequent',
      ]);
    });
  });

  describe('when serving modules with Vite dev server', () => {
    test('should inject dev buildId, write .coldpath/manifest.json on demand, and serve live manifest at /__coldpath/manifest.json', async () => {
      const root = await createProjectFixture();

      const server = await createViteServer({
        root,
        logLevel: 'silent',
        appType: 'custom',
        server: { middlewareMode: true },
        resolve: {
          alias: {
            'coldpath/runtime': RUNTIME_ENTRY_PATH,
          },
        },
        plugins: [coldpathVite()],
      });

      try {
        const mod = (await server.ssrLoadModule(
          '/src/entry.ts',
        )) as RunScenarioModule;
        const { total, flushes } = mod.runScenario(false, true);

        expect(total).toBe(115);
        expect(flushes).toHaveLength(1);
        expect(flushes[0]?.buildId).toBe('dev');

        const diskManifestRaw = await readFile(
          path.join(root, '.coldpath', 'manifest.json'),
          'utf8',
        );
        const parsedDisk = parseManifest(diskManifestRaw);
        expect(parsedDisk.ok).toBe(true);
        if (!parsedDisk.ok) {
          return;
        }
        expect(parsedDisk.value.buildId).toBe('dev');

        // Exercise the live /__coldpath/manifest.json middleware without opening a socket.
        const endpointResponse = await new Promise<{
          readonly contentType: string | undefined;
          readonly body: string;
        }>((resolve, reject) => {
          const headers = new Map<string, string>();
          const req = {
            url: '/__coldpath/manifest.json',
            method: 'GET',
            headers: { host: 'localhost' },
          };
          const res = {
            getHeader(name: string) {
              return headers.get(name.toLowerCase());
            },
            setHeader(name: string, value: string) {
              headers.set(name.toLowerCase(), value);
            },
            end(chunk?: string) {
              resolve({
                contentType: headers.get('content-type'),
                body: chunk ?? '',
              });
            },
          };
          server.middlewares(req as never, res as never, (err?: unknown) => {
            reject(
              err instanceof Error ? err : new Error('Middleware fell through'),
            );
          });
        });

        expect(endpointResponse.contentType).toContain('application/json');
        const parsedHttp = parseManifest(endpointResponse.body);
        expect(parsedHttp).toEqual(parsedDisk);

        const { warm, cold } = classifyBranches(
          parsedDisk.value,
          flushes[0]?.bitset ?? '',
          { allowShorter: true },
        );
        expect(warm).toEqual([
          'src/pricing.ts:if-implicit-else',
          'src/shipping.ts:ternary-consequent',
        ]);
        expect(cold).toEqual([
          'src/pricing.ts:if-consequent',
          'src/shipping.ts:ternary-alternate',
        ]);
      } finally {
        await server.close();
      }
    });
  });

  describe('when bundling with Rollup', () => {
    function createRollupTsSupportPlugin(): RollupPlugin {
      return {
        name: 'test-rollup-ts-support',
        resolveId(source, importer) {
          if (source === 'coldpath/runtime') {
            return RUNTIME_ENTRY_PATH;
          }
          if (importer !== undefined && source.startsWith('.')) {
            return path.resolve(path.dirname(importer), source);
          }
          return null;
        },
        transform(code, id) {
          if (id.endsWith('.ts') || id.endsWith('.tsx')) {
            return {
              code: stripTypeScriptTypes(code, { mode: 'strip' }),
              map: null,
            };
          }
          return null;
        },
      };
    }

    test('should emit custom manifestPath, inject build metadata, and record exact warm and cold branches', async () => {
      const root = await createProjectFixture();
      const outFile = path.join(root, 'dist', 'rollup-bundle.mjs');

      const bundle = await rollup({
        input: path.join(root, 'src', 'entry.ts'),
        plugins: [
          coldpathRollup({
            root,
            manifestPath: 'artifacts/coldpath-manifest.json',
          }),
          createRollupTsSupportPlugin(),
        ],
      });

      try {
        await bundle.write({ file: outFile, format: 'es' });
      } finally {
        await bundle.close();
      }

      const manifestRaw = await readFile(
        path.join(root, 'artifacts', 'coldpath-manifest.json'),
        'utf8',
      );
      const parsed = parseManifest(manifestRaw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) {
        return;
      }

      const mod = (await import(
        `${pathToFileURL(outFile).href}?run=rollup`
      )) as RunScenarioModule;
      const { total, flushes } = mod.runScenario(true, true);

      expect(total).toBe(95);
      expect(flushes).toHaveLength(1);
      expect(flushes[0]?.buildId).toBe(parsed.value.buildId);

      const { warm, cold } = classifyBranches(
        parsed.value,
        flushes[0]?.bitset ?? '',
      );
      expect(warm).toEqual([
        'src/pricing.ts:if-consequent',
        'src/shipping.ts:ternary-consequent',
      ]);
      expect(cold).toEqual([
        'src/pricing.ts:if-implicit-else',
        'src/shipping.ts:ternary-alternate',
      ]);
    });

    test('should respect include/exclude filters and emit a bundler warning without crashing on parse errors', async () => {
      const root = await createProjectFixture();
      await writeFile(
        path.join(root, 'src', 'broken.ts'),
        'export function broken( { return 1; }\n',
        'utf8',
      );
      const warnings: string[] = [];

      const bundle = await rollup({
        input: path.join(root, 'src', 'entry.ts'),
        onwarn(warning) {
          warnings.push(warning.message);
        },
        plugins: [
          coldpathRollup({
            root,
            include: 'src/**/*.ts',
            exclude: 'src/shipping.ts',
          }),
          createRollupTsSupportPlugin(),
        ],
      });

      try {
        await bundle.generate({ format: 'es' });
      } finally {
        await bundle.close();
      }

      const manifestRaw = await readFile(
        path.join(root, '.coldpath', 'manifest.json'),
        'utf8',
      );
      const parsed = parseManifest(manifestRaw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) {
        return;
      }
      expect(parsed.value.probes.map((p) => p.filePath)).toEqual([
        'src/pricing.ts',
        'src/pricing.ts',
      ]);

      // Verify parse-error warning pass-through in Rollup transform hook.
      const brokenWarnings: string[] = [];
      const brokenBundle = await rollup({
        input: path.join(root, 'src', 'broken.ts'),
        onwarn(warning) {
          brokenWarnings.push(warning.message);
        },
        plugins: [
          coldpathRollup({ root }),
          {
            name: 'test-recover-broken-syntax',
            transform(code, id) {
              if (id.endsWith('broken.ts')) {
                // Confirm coldpath passed the broken source through unmodified.
                expect(code).toContain('export function broken(');
                return { code: 'export const recovered = true;\n', map: null };
              }
              return null;
            },
          },
        ],
      });

      try {
        await brokenBundle.generate({ format: 'es' });
      } finally {
        await brokenBundle.close();
      }

      expect(brokenWarnings.some((msg) => msg.includes('src/broken.ts'))).toBe(
        true,
      );
      expect(warnings).toEqual([]);
    });
  });

  describe('when bundling with esbuild', () => {
    test('should inject matching buildId via define, emit manifest, and record exact warm and cold branches', async () => {
      const root = await createProjectFixture();
      const outFile = path.join(root, 'dist', 'esbuild-bundle.mjs');

      await esbuildBuild({
        entryPoints: [path.join(root, 'src', 'entry.ts')],
        bundle: true,
        format: 'esm',
        outfile: outFile,
        absWorkingDir: root,
        alias: {
          'coldpath/runtime': RUNTIME_ENTRY_PATH,
        },
        plugins: [coldpathEsbuild()],
      });

      const manifestRaw = await readFile(
        path.join(root, '.coldpath', 'manifest.json'),
        'utf8',
      );
      const parsed = parseManifest(manifestRaw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) {
        return;
      }
      expect(parsed.value.buildId).toMatch(/^[0-9a-f]{16}$/);

      const mod = (await import(
        `${pathToFileURL(outFile).href}?run=esbuild`
      )) as RunScenarioModule;
      const { total, flushes } = mod.runScenario(false, false);

      expect(total).toBe(105);
      expect(flushes).toHaveLength(1);
      expect(flushes[0]?.buildId).toBe(parsed.value.buildId);

      const { warm, cold } = classifyBranches(
        parsed.value,
        flushes[0]?.bitset ?? '',
        { allowShorter: true },
      );
      expect(warm).toEqual([
        'src/pricing.ts:if-implicit-else',
        'src/shipping.ts:ternary-alternate',
      ]);
      expect(cold).toEqual([
        'src/pricing.ts:if-consequent',
        'src/shipping.ts:ternary-consequent',
      ]);
    });
  });
});
