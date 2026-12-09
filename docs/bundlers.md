# Bundler Recipes

`ramal` ships a single `unplugin` engine behind six subpath exports: `ramal/vite`, `ramal/rollup`, `ramal/rolldown`, `ramal/webpack`, `ramal/rspack`, and `ramal/esbuild`. Every adapter accepts the same `RamalPluginOptions`, injects `__RAMAL_BUILD_ID__` into your bundle (plus `__RAMAL_PROBE_COUNT__` in production builds of Vite, Rollup, Rolldown, Webpack, and Rspack), and writes `.ramal/manifest.json` outside your build output.

## Scoping Instrumentation

Start by targeting the specific directories you want to audit (such as legacy adapters or checkout logic) rather than instrumenting your entire codebase on day one:

```ts
ramal({
  include: ['src/adapters/**/*.ts', 'src/checkout/**/*.ts'],
  exclude: ['src/generated/**'], // appended to node_modules, *.test.*, *.spec.*
});
```

Passing `include: []` instruments nothing (distinct from the default `include: true`). Asset query imports (`?raw`, `?url`, `?inline`, `?worker`, `?sharedworker`) are always skipped. See the [full plugin option table](./reference.md#ramalbundler) for `buildId`, `manifestPath`, and `root`.

> After adding the bundler plugin, call `initRamal()` once in your application entry to send flushes (see [Quick Start](../README.md#quick-start-vite) or [Production Deployment](./deployment.md)).

## Vite

```ts
// vite.config.ts
import { ramal } from 'ramal/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [ramal({ include: ['src/checkout/**/*.ts'] })],
});
```

In `vite dev`, the plugin uses `buildId: 'dev'`, updates `.ramal/manifest.json` as files transform, leaves bitset length dynamic, and also serves the live Manifest at `/__ramal/manifest.json`. In `vite build`, it derives a deterministic `buildId` (or uses `options.buildId`) and writes `.ramal/manifest.json` at `buildEnd`.

## Rollup

```ts
// rollup.config.mjs
import { ramal } from 'ramal/rollup';

export default {
  input: 'src/index.ts',
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [ramal({ include: ['src/**/*.ts'] })],
};
```

## Rolldown

```ts
// rolldown.config.mjs
import { ramal } from 'ramal/rolldown';

export default {
  input: 'src/index.ts',
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [ramal({ include: ['src/**/*.ts'] })],
};
```

## Webpack

```ts
// webpack.config.mjs
import { ramal } from 'ramal/webpack';

export default {
  entry: './src/index.ts',
  output: { filename: 'bundle.js', clean: true },
  plugins: [ramal({ include: ['src/**/*.ts'] })],
};
```

Webpack and Rspack both use `compiler.context` as the default `root` when `options.root` is omitted.

## Rspack

```ts
// rspack.config.mjs
import { ramal } from 'ramal/rspack';

export default {
  entry: './src/index.ts',
  output: { filename: 'bundle.js', clean: true },
  plugins: [ramal({ include: ['src/**/*.ts'] })],
};
```

## esbuild

```ts
// build.mjs
import { ramal } from 'ramal/esbuild';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'esm',
  sourcemap: true,
  outfile: 'dist/bundle.js',
  plugins: [ramal({ include: ['src/**/*.ts'] })],
});
```

Because esbuild evaluates `define` before transforms finish, the esbuild adapter assigns a random 16-character hex `buildId` up front (unless you pass `options.buildId`), uses `absWorkingDir` as the default `root`, and leaves bitset length dynamic; the Collector zero-pads shorter bitsets automatically.

## Next Steps

- Wire runtime flushing and self-host the Collector in [Production Deployment](./deployment.md).
- Inspect every option and return type in [API, CLI & Schema Reference](./reference.md).
