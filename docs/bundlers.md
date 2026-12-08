# Bundler Recipes

`coldpath` ships a single `unplugin` engine behind six subpath exports: `coldpath/vite`, `coldpath/rollup`, `coldpath/rolldown`, `coldpath/webpack`, `coldpath/rspack`, and `coldpath/esbuild`. Every adapter accepts the same `ColdpathPluginOptions`, injects `__COLDPATH_BUILD_ID__` into your bundle (plus `__COLDPATH_PROBE_COUNT__` in production builds of Vite, Rollup, Rolldown, Webpack, and Rspack), and writes `.coldpath/manifest.json` outside your build output.

## Scoping Instrumentation

Start by targeting the specific directories you want to audit (such as legacy adapters or checkout logic) rather than instrumenting your entire codebase on day one:

```ts
coldpath({
  include: ['src/adapters/**/*.ts', 'src/checkout/**/*.ts'],
  exclude: ['src/generated/**'], // appended to node_modules, *.test.*, *.spec.*
});
```

Passing `include: []` instruments nothing (distinct from the default `include: true`). Asset query imports (`?raw`, `?url`, `?inline`, `?worker`, `?sharedworker`) are always skipped. See the [full plugin option table](./reference.md#coldpathbundler) for `buildId`, `manifestPath`, and `root`.

> After adding the bundler plugin, call `initColdpath()` once in your application entry to send flushes (see [Quick Start](../README.md#quick-start-vite) or [Production Deployment](./deployment.md)).

## Vite

```ts
// vite.config.ts
import { coldpath } from 'coldpath/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [coldpath({ include: ['src/checkout/**/*.ts'] })],
});
```

In `vite dev`, the plugin uses `buildId: 'dev'`, updates `.coldpath/manifest.json` as files transform, leaves bitset length dynamic, and also serves the live Manifest at `/__coldpath/manifest.json`. In `vite build`, it derives a deterministic `buildId` (or uses `options.buildId`) and writes `.coldpath/manifest.json` at `buildEnd`.

## Rollup

```ts
// rollup.config.mjs
import { coldpath } from 'coldpath/rollup';

export default {
  input: 'src/index.ts',
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [coldpath({ include: ['src/**/*.ts'] })],
};
```

## Rolldown

```ts
// rolldown.config.mjs
import { coldpath } from 'coldpath/rolldown';

export default {
  input: 'src/index.ts',
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [coldpath({ include: ['src/**/*.ts'] })],
};
```

## Webpack

```ts
// webpack.config.mjs
import { coldpath } from 'coldpath/webpack';

export default {
  entry: './src/index.ts',
  output: { filename: 'bundle.js', clean: true },
  plugins: [coldpath({ include: ['src/**/*.ts'] })],
};
```

Webpack and Rspack both use `compiler.context` as the default `root` when `options.root` is omitted.

## Rspack

```ts
// rspack.config.mjs
import { coldpath } from 'coldpath/rspack';

export default {
  entry: './src/index.ts',
  output: { filename: 'bundle.js', clean: true },
  plugins: [coldpath({ include: ['src/**/*.ts'] })],
};
```

## esbuild

```ts
// build.mjs
import { coldpath } from 'coldpath/esbuild';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'esm',
  sourcemap: true,
  outfile: 'dist/bundle.js',
  plugins: [coldpath({ include: ['src/**/*.ts'] })],
});
```

Because esbuild evaluates `define` before transforms finish, the esbuild adapter assigns a random 16-character hex `buildId` up front (unless you pass `options.buildId`), uses `absWorkingDir` as the default `root`, and leaves bitset length dynamic; the Collector zero-pads shorter bitsets automatically.

## Next Steps

- Wire runtime flushing and self-host the Collector in [Production Deployment](./deployment.md).
- Inspect every option and return type in [API, CLI & Schema Reference](./reference.md).
