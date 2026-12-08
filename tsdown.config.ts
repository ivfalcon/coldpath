import { defineConfig } from 'tsdown';

const sharedOptions = {
  format: 'esm' as const,
  dts: true,
  fixedExtension: false,
  outDir: 'dist',
};

export default defineConfig([
  {
    ...sharedOptions,
    clean: true,
    platform: 'node',
    deps: { neverBundle: true },
    entry: {
      index: 'src/index.ts',
      vite: 'src/bundler/vite.ts',
      rollup: 'src/bundler/rollup.ts',
      rolldown: 'src/bundler/rolldown.ts',
      webpack: 'src/bundler/webpack.ts',
      rspack: 'src/bundler/rspack.ts',
      esbuild: 'src/bundler/esbuild.ts',
      collector: 'src/collector/index.ts',
      cli: 'src/cli/bin.ts',
    },
  },
  {
    ...sharedOptions,
    clean: false,
    platform: 'neutral',
    entry: {
      bitset: 'src/core/bitset.ts',
    },
  },
  {
    // Isolated neutral bundle so dist/runtime.js stays self-contained with
    // zero shared chunks pointing to bitset or Node build-time modules.
    ...sharedOptions,
    clean: false,
    platform: 'neutral',
    entry: {
      runtime: 'src/runtime/index.ts',
    },
  },
  {
    // Isolated browser bundle served by the Collector at GET /viewer.js.
    ...sharedOptions,
    dts: false,
    clean: false,
    platform: 'browser',
    tsconfig: 'tsconfig.viewer.json',
    entry: {
      viewer: 'src/collector/viewer/client.ts',
    },
  },
]);
