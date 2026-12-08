# coldpath

Find TypeScript and JavaScript branches that never run in production — without shipping source metadata, hit counters, or an APM.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22.5.0](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](./package.json)
[![Runtime <= 1.5 KB gzip](https://img.shields.io/badge/runtime-%E2%89%A41.5%20KB%20gzip-informational.svg)](./src/runtime/size-budget.test.ts)
[![ESM only](https://img.shields.io/badge/module-ESM-yellow.svg)](./package.json)

Static dead-code tools catch unused files and exports, not reachable branches kept alive by stale feature flags, churned B2B tenants, or old fallback chains:

```ts
export function calculateTotal(order: Order, flags: Flags): number {
  if (flags.legacyVipPricing) {
    // Cold Branch — 0 hits in 30 days
    return order.total * 0.85;
  }
  return order.couponCode
    ? applyCoupon(order) // Warm Branch — hit daily
    : order.total; // Warm Branch — hit daily
}
```

`coldpath` injects boolean probes into selected files at build time, records hits in a compact `Uint8Array` bitset at runtime, and reports **Cold Branches** across real **Observation Windows** (`7d`, `30d`, `90d`, `all`) in a self-hosted `node:sqlite` **Collector** and Web Viewer.

![coldpath Web Viewer showing Cold Branches and 30-day observation details inline](./docs/assets/viewer.png)

## Quick Start (Vite)

Requires Node.js `>=22.5.0` (for built-in `node:sqlite`).

### 1. Install and add the plugin

```bash
pnpm add -D coldpath
```

```ts
// vite.config.ts
import { coldpath } from 'coldpath/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [coldpath({ include: ['src/checkout/**/*.ts'] })],
});
```

### 2. Initialize the runtime in your app entry

```ts
// src/main.ts
import { createHttpTransport, initColdpath } from 'coldpath/runtime';

initColdpath({
  transport: createHttpTransport('http://127.0.0.1:4100/api/flushes'),
});
```

### 3. Run the Collector alongside your Vite dev server

```bash
# Terminal 1 — start the local Collector watching .coldpath/manifest.json
npx coldpath dev

# Terminal 2 — start your Vite app
pnpm dev
```

Exercise a few flows in your app, switch tabs to trigger a **Flush**, and open `http://127.0.0.1:4100` to see **Warm Branches** and **Cold Branches** inline.

Using Rollup, Rolldown, Webpack, Rspack, or esbuild? See [Bundler Recipes](./docs/bundlers.md).

## Bring Your Own Transport

Route **Flush** payloads through your existing telemetry endpoint instead of exposing a Collector — `createHttpTransport` is tree-shaken out completely ([deployment details](./docs/deployment.md#option-b-custom-transport-callback)):

```ts
import { initColdpath } from 'coldpath/runtime';

initColdpath({
  tenant: () => currentOrg.id,
  transport: (payload) => {
    analytics.track('coldpath_flush', payload); // { buildId, bitset, tenant? }
  },
});
```

## How It Compares

| Tool                  | What it measures                            | Production fit                                                                                                                                                 |
| :-------------------- | :------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`knip` / ESLint**   | Static import and reference graphs          | Zero runtime cost, but blind to runtime-dead `if`/`switch`/fallback branches.                                                                                  |
| **`istanbul` / `c8`** | Per-line hit counters for CI test runs      | Embeds source coordinates and counters in bundles; resets every commit.                                                                                        |
| **`coldpath`**        | Boolean branch presence across time windows | `<=1.5 KB` gzip core runtime (`<=512 B` probe hot path); source metadata stays in a private **Manifest**; branch history survives deploys via **Branch Hash**. |

## Architecture

Source paths, line numbers, and branch kinds never enter your bundle. They stay in `.coldpath/manifest.json` at build time; the runtime only flips bits in a `Uint8Array` and flushes a Base64url string.

```mermaid
flowchart LR
    subgraph Build["Build Time (Node / CI)"]
        Plugin["coldpath/&lt;bundler&gt;"] -->|"instrumented JS + source maps"| Bundle["App Bundle"]
        Plugin -->|".coldpath/manifest.json (private)"| Collector["Collector (node:sqlite + Web Viewer)"]
    end

    subgraph Runtime["Runtime (Browser / Node)"]
        Bundle --> Bitset["coldpath/runtime (Uint8Array bitset)"]
        Bitset -->|"Flush: { buildId, bitset, tenant? }"| Collector
    end
```

## Scope and `0.1.0` Non-Goals

`coldpath@0.1.0` focuses on boolean branch presence, cross-build persistence, and zero-dependency self-hosting. It intentionally does **not** include:

- **Productive-outcome classification** (detecting branches that execute but only ever return `null`/fallbacks) — planned for `0.2.0`.
- **External database adapters** (PostgreSQL, ClickHouse, S3) — the embedded `node:sqlite` store is the only storage backend in `0.1.0`.
- **CommonJS builds** — `coldpath` is ESM-only, targeting Node `>=22.5.0` and modern bundlers.
- **Hosted cloud service** — run `coldpath serve` on your own infrastructure or forward flushes to your existing pipeline.

## Documentation

- [Core Concepts](./docs/concepts.md) — **Cold Branch**, **Warm Branch**, **Observation Window**, 7-day maturity, **Branch Hash**, **Manifest**, **Flush**, and **Tenant**.
- [Bundler Recipes](./docs/bundlers.md) — Vite, Rollup, Rolldown, Webpack, Rspack, and esbuild setup.
- [Production Deployment](./docs/deployment.md) — `coldpath serve`, `COLDPATH_API_KEY`, CORS, CI manifest uploads, and custom transports.
- [API, CLI & Schema Reference](./docs/reference.md) — Every subpath export, CLI flag, HTTP endpoint, and payload schema.
- [Glossary](./GLOSSARY.md) · [Architecture Decisions](./docs/adr/0002-embedded-sqlite-collector-and-zero-dep-viewer.md) · [Contributing](./CONTRIBUTING.md)

## License

[MIT](./LICENSE) © Iván Flores Alcón
