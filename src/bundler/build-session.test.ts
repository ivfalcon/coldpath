import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { createBuildSession, injectBuildMetadata } from './build-session.ts';

const PROJECT_ROOT_FIXTURE = path.resolve('/tmp/coldpath-project');

describe('createBuildSession()', () => {
  describe('when given invalid options', () => {
    test('should throw RangeError for blank or whitespace-padded buildId, manifestPath, or root', () => {
      expect(() => createBuildSession({ buildId: '' })).toThrow(RangeError);
      expect(() => createBuildSession({ buildId: '  abc  ' })).toThrow(
        RangeError,
      );
      expect(() => createBuildSession({ manifestPath: '   ' })).toThrow(
        RangeError,
      );
      expect(() => createBuildSession({ root: '' })).toThrow(RangeError);
    });
  });

  describe('when resolving manifestPath and root', () => {
    test('should default manifestPath to .coldpath/manifest.json under root and respect explicit manifestPath', () => {
      const defaultSession = createBuildSession({ root: PROJECT_ROOT_FIXTURE });
      expect(defaultSession.getManifestPath()).toBe(
        path.join(PROJECT_ROOT_FIXTURE, '.coldpath', 'manifest.json'),
      );

      const relativeManifestSession = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
        manifestPath: 'artifacts/coldpath.json',
      });
      expect(relativeManifestSession.getManifestPath()).toBe(
        path.join(PROJECT_ROOT_FIXTURE, 'artifacts', 'coldpath.json'),
      );

      const absoluteManifestPath = path.resolve(
        '/var/tmp/custom-manifest.json',
      );
      const absoluteManifestSession = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
        manifestPath: absoluteManifestPath,
      });
      expect(absoluteManifestSession.getManifestPath()).toBe(
        absoluteManifestPath,
      );
    });

    test('should allow setDefaultRoot when options.root is omitted, ignore it when explicit, and preserve it across reset()', () => {
      const bundlerRootFixture = path.resolve('/tmp/bundler-detected-root');

      const implicitRootSession = createBuildSession();
      implicitRootSession.setDefaultRoot(bundlerRootFixture);
      expect(implicitRootSession.getManifestPath()).toBe(
        path.join(bundlerRootFixture, '.coldpath', 'manifest.json'),
      );

      implicitRootSession.reset();
      expect(implicitRootSession.getManifestPath()).toBe(
        path.join(bundlerRootFixture, '.coldpath', 'manifest.json'),
      );

      const explicitRootSession = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
      });
      explicitRootSession.setDefaultRoot(bundlerRootFixture);
      expect(explicitRootSession.getManifestPath()).toBe(
        path.join(PROJECT_ROOT_FIXTURE, '.coldpath', 'manifest.json'),
      );
    });
  });

  describe('when filtering files with shouldInstrument()', () => {
    const projectFile = (relPath: string): string =>
      path.join(PROJECT_ROOT_FIXTURE, relPath);

    test('should include project JS/TS modules under root and exclude defaults, virtual IDs, and asset queries', () => {
      const session = createBuildSession({ root: PROJECT_ROOT_FIXTURE });

      const includedCandidates = [
        projectFile('src/checkout/pricing.ts'),
        projectFile('src/ui/button.tsx'),
        projectFile('src/legacy/util.js'),
        projectFile('src/legacy/widget.jsx'),
        projectFile('src/esm/entry.mjs'),
        projectFile('src/esm/helper.mts'),
        projectFile('..config.ts'),
        `${projectFile('src/checkout/pricing.ts')}?t=1700000000`,
        `${projectFile('src/checkout/pricing.ts')}#fragment`,
      ];

      const excludedCandidates = [
        projectFile('node_modules/pkg/index.js'),
        projectFile('src/checkout/pricing.test.ts'),
        projectFile('src/checkout/pricing.spec.tsx'),
        projectFile('src/styles/app.css'),
        projectFile('package.json'),
        path.resolve('/tmp/other-workspace/src/outside.ts'),
        '\0virtual:coldpath-helper.ts',
        `${projectFile('src/checkout/pricing.ts')}?raw`,
        `${projectFile('src/checkout/pricing.ts')}?url`,
        `${projectFile('src/checkout/pricing.ts')}?inline`,
        `${projectFile('src/checkout/pricing.ts')}?worker`,
        `${projectFile('src/checkout/pricing.ts')}?worker&inline`,
      ];

      expect(
        includedCandidates.map((id) => [id, session.shouldInstrument(id)]),
      ).toEqual(includedCandidates.map((id) => [id, true]));

      expect(
        excludedCandidates.map((id) => [id, session.shouldInstrument(id)]),
      ).toEqual(excludedCandidates.map((id) => [id, false]));
    });

    test('should match nothing when include is an empty array', () => {
      const session = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
        include: [],
      });

      expect(
        session.shouldInstrument(projectFile('src/checkout/pricing.ts')),
      ).toBe(false);
    });

    test('should scope instrumentation with glob or RegExp include patterns (resetting /g lastIndex)', () => {
      const globSession = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
        include: 'src/checkout/**/*.ts',
      });
      expect(
        globSession.shouldInstrument(projectFile('src/checkout/pricing.ts')),
      ).toBe(true);
      expect(
        globSession.shouldInstrument(projectFile('src/billing/invoice.ts')),
      ).toBe(false);

      const globalRegex = /src\/billing\/.*\.ts$/g;
      const regexSession = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
        include: globalRegex,
      });
      // Repeated calls prove stateful /g RegExp lastIndex is reset every check.
      expect(
        regexSession.shouldInstrument(projectFile('src/billing/invoice.ts')),
      ).toBe(true);
      expect(
        regexSession.shouldInstrument(projectFile('src/billing/invoice.ts')),
      ).toBe(true);
      expect(
        regexSession.shouldInstrument(projectFile('src/checkout/pricing.ts')),
      ).toBe(false);
    });

    test('should concatenate custom exclude patterns onto default excludes', () => {
      const session = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
        exclude: ['src/generated/**', /\/stories\//],
      });

      expect(
        session.shouldInstrument(projectFile('src/checkout/pricing.ts')),
      ).toBe(true);
      expect(
        session.shouldInstrument(projectFile('src/generated/client.ts')),
      ).toBe(false);
      expect(
        session.shouldInstrument(projectFile('src/ui/stories/button.tsx')),
      ).toBe(false);
      // Default excludes remain active even when custom exclude is provided.
      expect(
        session.shouldInstrument(projectFile('node_modules/pkg/index.js')),
      ).toBe(false);
      expect(
        session.shouldInstrument(projectFile('src/checkout/pricing.test.ts')),
      ).toBe(false);
    });
  });

  describe('when transforming files and building the manifest', () => {
    const projectFile = (relPath: string): string =>
      path.join(PROJECT_ROOT_FIXTURE, relPath);

    test('should assign contiguous probeIds across multiple files with POSIX relative filePaths', () => {
      const session = createBuildSession({ root: PROJECT_ROOT_FIXTURE });

      const pricingResult = session.transformFile(
        `export function price(isVip: boolean) {\n  if (isVip) {\n    return 80;\n  }\n  return 100;\n}\n`,
        `${projectFile('src/checkout/pricing.ts')}?t=12345`,
      );
      const shippingResult = session.transformFile(
        `export function ship(express: boolean) {\n  return express ? 15 : 5;\n}\n`,
        projectFile('src/shipping/rates.ts'),
      );

      expect(pricingResult.action).toBe('transform');
      expect(shippingResult.action).toBe('transform');

      const manifest = session.getManifest();
      expect(manifest.buildId).toMatch(/^[0-9a-f]{16}$/);
      expect(manifest.probes.map((probe) => probe.probeId)).toEqual([
        0, 1, 2, 3,
      ]);
      expect(manifest.probes.map((probe) => probe.filePath)).toEqual([
        'src/checkout/pricing.ts',
        'src/checkout/pricing.ts',
        'src/shipping/rates.ts',
        'src/shipping/rates.ts',
      ]);
      expect(manifest.probes.map((probe) => probe.kind)).toEqual([
        'if-consequent',
        'if-implicit-else',
        'ternary-consequent',
        'ternary-alternate',
      ]);
    });

    test('should skip branchless files and warn without advancing probeIds on parse errors', () => {
      const session = createBuildSession({ root: PROJECT_ROOT_FIXTURE });

      const branchlessResult = session.transformFile(
        'export const TAX_RATE = 0.21;\n',
        projectFile('src/constants.ts'),
      );
      expect(branchlessResult).toEqual({ action: 'skip' });

      const brokenResult = session.transformFile(
        'export function broken( { return 1; }\n',
        projectFile('src/broken.ts'),
      );
      expect(brokenResult.action).toBe('warn');
      if (brokenResult.action === 'warn') {
        expect(brokenResult.message).toContain('src/broken.ts');
      }

      const validResult = session.transformFile(
        'export const pick = (flag: boolean) => (flag ? 1 : 2);\n',
        projectFile('src/pick.ts'),
      );
      expect(validResult.action).toBe('transform');

      const manifest = session.getManifest();
      expect(manifest.probes.map((probe) => probe.probeId)).toEqual([0, 1]);
      expect(manifest.probes.map((probe) => probe.filePath)).toEqual([
        'src/pick.ts',
        'src/pick.ts',
      ]);
    });

    test('should honor setDefaultBuildId precedence, update getManifest() cache, and preserve defaults across reset()', () => {
      const implicitSession = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
      });
      implicitSession.transformFile(
        'export const a = (x: boolean) => (x ? 1 : 2);\n',
        projectFile('src/a.ts'),
      );
      const derivedBefore = implicitSession.getManifest().buildId;
      expect(derivedBefore).toMatch(/^[0-9a-f]{16}$/);

      implicitSession.setDefaultBuildId('dev');
      expect(implicitSession.getManifest().buildId).toBe('dev');

      implicitSession.reset();
      expect(implicitSession.getManifest().probes).toEqual([]);
      expect(implicitSession.getManifest().buildId).toBe('dev');

      implicitSession.transformFile(
        'export const b = (x: boolean) => (x ? 3 : 4);\n',
        projectFile('src/b.ts'),
      );
      expect(
        implicitSession.getManifest().probes.map((p) => p.probeId),
      ).toEqual([0, 1]);

      const explicitSession = createBuildSession({
        root: PROJECT_ROOT_FIXTURE,
        buildId: 'release-2026-12',
      });
      explicitSession.setDefaultBuildId('dev');
      expect(explicitSession.getManifest().buildId).toBe('release-2026-12');
    });
  });
});

describe('injectBuildMetadata()', () => {
  describe('when chunk code contains no coldpath metadata placeholders', () => {
    test('should return null without modifying the chunk', () => {
      const result = injectBuildMetadata('export const answer = 42;\n', {
        buildId: 'a1b2c3d4e5f60708',
        probeCount: 12,
      });
      expect(result).toBeNull();
    });
  });

  describe('when chunk code contains __COLDPATH_BUILD_ID__ or __COLDPATH_PROBE_COUNT__', () => {
    test('should replace exact identifier occurrences and return updated code with a source map', () => {
      const chunkFixture = [
        'const id = typeof __COLDPATH_BUILD_ID__ !== "undefined" ? __COLDPATH_BUILD_ID__ : "";',
        'const count = typeof __COLDPATH_PROBE_COUNT__ !== "undefined" ? __COLDPATH_PROBE_COUNT__ : 0;',
        'const untouched = MY__COLDPATH_BUILD_ID__ + __COLDPATH_PROBE_COUNT___EXTRA;',
      ].join('\n');

      const result = injectBuildMetadata(chunkFixture, {
        buildId: 'a1b2c3d4e5f60708',
        probeCount: 12,
      });

      expect(result).not.toBeNull();
      expect(result?.code).toBe(
        [
          'const id = typeof "a1b2c3d4e5f60708" !== "undefined" ? "a1b2c3d4e5f60708" : "";',
          'const count = typeof 12 !== "undefined" ? 12 : 0;',
          'const untouched = MY__COLDPATH_BUILD_ID__ + __COLDPATH_PROBE_COUNT___EXTRA;',
        ].join('\n'),
      );
      expect(result?.map.version).toBe(3);
      expect(typeof result?.map.mappings).toBe('string');
    });
  });
});
