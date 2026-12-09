import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { build } from 'esbuild';
import { describe, expect, test } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DIST_RUNTIME_PATH = resolve(REPO_ROOT, 'dist/runtime.js');

const MAX_CORE_RUNTIME_GZIP_BYTES = 1536;
const MAX_PROBE_HOT_PATH_GZIP_BYTES = 512;

async function bundleRuntimeEntry(
  entrySource: string,
): Promise<{ readonly code: string; readonly gzipBytes: number }> {
  const result = await build({
    stdin: {
      contents: entrySource,
      resolveDir: REPO_ROOT,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    minify: true,
    treeShaking: true,
    write: false,
  });

  const output = result.outputFiles[0];
  if (!output) {
    throw new Error('esbuild produced no output file for runtime budget test');
  }

  return {
    code: output.text,
    gzipBytes: gzipSync(output.contents, { level: 9 }).byteLength,
  };
}

describe('untrod/runtime bundle footprint', () => {
  describe('when built to dist/runtime.js', () => {
    test('should preserve build metadata placeholders and remain self-contained with zero imports', async () => {
      const builtCode = await readFile(DIST_RUNTIME_PATH, 'utf8');

      expect(builtCode).toContain('__UNTROD_BUILD_ID__');
      expect(builtCode).toContain('__UNTROD_PROBE_COUNT__');
      expect(builtCode).not.toMatch(/^\s*import\b/m);
    });
  });

  describe('when bundled and tree-shaken for core __utd and initUntrod', () => {
    test('should drop createHttpTransport and stay within the 1,536 B gzip budget', async () => {
      const { code, gzipBytes } = await bundleRuntimeEntry(
        `import { __utd, initUntrod } from './dist/runtime.js';
export { __utd, initUntrod };`,
      );

      expect(code).toContain('__UNTROD_BUILD_ID__');
      expect(code).not.toContain('sendBeacon');
      expect(code).not.toContain('keepalive');
      expect(gzipBytes).toBeLessThanOrEqual(MAX_CORE_RUNTIME_GZIP_BYTES);
    });
  });

  describe('when bundled and tree-shaken for the __utd probe hot path alone', () => {
    test('should stay within the 512 B gzip budget', async () => {
      const { code, gzipBytes } = await bundleRuntimeEntry(
        `import { __utd } from './dist/runtime.js';
export { __utd };`,
      );

      expect(code).toContain('Uint8Array');
      expect(gzipBytes).toBeLessThanOrEqual(MAX_PROBE_HOT_PATH_GZIP_BYTES);
    });
  });
});
