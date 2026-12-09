# Bundler Recipes

`untrod` ships a single `unplugin` engine behind six subpath exports: `untrod/vite`, `untrod/rollup`, `untrod/rolldown`, `untrod/webpack`, `untrod/rspack`, and `untrod/esbuild`. Every adapter accepts the same `UntrodPluginOptions`, injects `__UNTROD_BUILD_ID__` into your bundle (plus `__UNTROD_PROBE_COUNT__` in production builds of Vite, Rollup, Rolldown, Webpack, and Rspack), and writes `.untrod/manifest.json` outside your build output.

## Scoping Instrumentation

Start by targeting the specific directories you want to audit (such as legacy adapters or checkout logic) rather than instrumenting your entire codebase on day one:

```ts
untrod({
  include: ['src/adapters/**/*.ts', 'src/checkout/**/*.ts'],
  exclude: ['src/generated/**'], // appended to node_modules, *.test.*, *.spec.*
});
```

Passing `include: []` instruments nothing (distinct from the default `include: true`). Asset query imports (`?raw`, `?url`, `?inline`, `?worker`, `?sharedworker`) are always skipped. See the [full plugin option table](./reference.md#untrodbundler) for `buildId`, `manifestPath`, and `root`.

> After adding the bundler plugin, call `initUntrod()` once in your application entry to send flushes (see [Quick Start](../README.md#quick-start-vite) or [Production Deployment](./deployment.md)).

## Vite

```ts
// vite.config.ts
import { untrod } from 'untrod/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [untrod({ include: ['src/checkout/**/*.ts'] })],
});
```

In `vite dev`, the plugin uses `buildId: 'dev'`, updates `.untrod/manifest.json` as files transform, leaves bitset length dynamic, and also serves the live Manifest at `/__untrod/manifest.json`. In `vite build`, it derives a deterministic `buildId` (or uses `options.buildId`) and writes `.untrod/manifest.json` at `buildEnd`.

## Rollup

```ts
// rollup.config.mjs
import { untrod } from 'untrod/rollup';

export default {
  input: 'src/index.ts',
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [untrod({ include: ['src/**/*.ts'] })],
};
```

## Rolldown

```ts
// rolldown.config.mjs
import { untrod } from 'untrod/rolldown';

export default {
  input: 'src/index.ts',
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [untrod({ include: ['src/**/*.ts'] })],
};
```

## Webpack

```ts
// webpack.config.mjs
import { untrod } from 'untrod/webpack';

export default {
  entry: './src/index.ts',
  output: { filename: 'bundle.js', clean: true },
  plugins: [untrod({ include: ['src/**/*.ts'] })],
};
```

Webpack and Rspack both use `compiler.context` as the default `root` when `options.root` is omitted.

## Rspack

```ts
// rspack.config.mjs
import { untrod } from 'untrod/rspack';

export default {
  entry: './src/index.ts',
  output: { filename: 'bundle.js', clean: true },
  plugins: [untrod({ include: ['src/**/*.ts'] })],
};
```

## esbuild

```ts
// build.mjs
import { untrod } from 'untrod/esbuild';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'esm',
  sourcemap: true,
  outfile: 'dist/bundle.js',
  plugins: [untrod({ include: ['src/**/*.ts'] })],
});
```

Because esbuild evaluates `define` before transforms finish, the esbuild adapter assigns a random 16-character hex `buildId` up front (unless you pass `options.buildId`), uses `absWorkingDir` as the default `root`, and leaves bitset length dynamic; the Collector zero-pads shorter bitsets automatically.

## Next Steps

- Wire runtime flushing and self-host the Collector in [Production Deployment](./deployment.md).
- Inspect every option and return type in [API, CLI & Schema Reference](./reference.md).
