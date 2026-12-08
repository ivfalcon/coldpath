# Vision & Architecture

`coldpath` is an open-source **production branch-coverage and dead-code radar** for TypeScript and JavaScript. It instruments selected source files at build time with tiny boolean probes, collects compact execution bitsets at runtime, and reveals over real time windows which control-flow branches are dead, unproductive, or kept alive by a single tenant.

---

## 1. The Problem

Static dead-code analyzers (`knip`, TypeScript's compiler, ESLint) excel at finding unreferenced files, unused exports, and orphaned dependencies. They are blind whenever legacy code remains **statically reachable** inside an active module:

1. **Stale feature flags and experiments** (`if (flags.legacyCheckout)`) left behind after rollouts.
2. **Multi-tenant B2B branches** (`if (tenantId === 'acme')`) where a customer churned, redesigned their integration, or remains the sole consumer of hundreds of lines of custom workarounds.
3. **Adapter, parser, and SDK fallback chains** (`parseV1() ?? parseV2()`, `selectorA || selectorB`, `try / catch` fallbacks) accumulated over years of third-party changes.
4. **Migration shims** (`if ('legacyField' in payload)`) kept indefinitely out of fear of breaking unknown callers.

Because static analysis sees every branch referenced, teams keep maintaining, testing, and shipping dead paths for years.

---

## 2. Existing Landscape & Gap

| Category                      | Representative Tools             | Why It Leaves This Gap Open                                                                                                                                                    |
| :---------------------------- | :------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Static dead-code analysis** | `knip`, ESLint                   | Only sees import/reference graphs; cannot tell whether a runtime condition ever holds.                                                                                         |
| **Test coverage**             | `istanbul` / `nyc`, `c8`, Vitest | Built for short, single-commit CI runs. Embeds per-line hit counters and full source coordinate maps inside bundles, making it too heavy and ephemeral for production traffic. |
| **Manual tombstones**         | Custom `markUsed('id')` calls    | Low overhead, but requires hand-editing every suspect branch ahead of time and cleaning markers up manually.                                                                   |
| **Enterprise APMs**           | SeaLights, Datadog, Dynatrace    | High license cost, backend-centric (Java/.NET), and incompatible with strict third-party browser CSPs or surgical folder-level opt-in.                                         |

`coldpath` fills the missing middle: **zero-ceremony, surgical build-time instrumentation paired with a lightweight runtime (`<=1.5 KB` gzipped core, `<=512 B` probe hot path) and time-windowed branch aggregation**.

---

## 3. Core Differentiators

### 3.1 Production-Safe Footprint

- Probes **control-flow branches and outcomes** (`if`/`else`, `switch` cases, logical short-circuits, ternaries, `catch`, function outcomes) rather than every statement inside hot loops.
- Tracks **boolean presence** (`0` or `1` in a `Uint8Array` bitset) instead of unbounded execution counters.
- Keeps file paths, source snippets, and line mappings strictly **out of the bundle** inside a private build-time `manifest.json`.
- Supports surgical file scoping (`include: ['src/adapters/**/*.ts']` or `true` for all project files).

### 3.2 Execution vs. Productive Outcome ("Executed ≠ Useful")

In parser, scraper, and fallback architectures (`v1 -> v2 -> v3`), legacy code frequently **executes on every run** only to fail its checks, return `null` / `undefined`, and fall through to a newer path. Traditional line or function-entry coverage marks `v1` as 100% live even when it never produces a usable result.

`coldpath` distinguishes:

- **Cold branches**: `0` executions across the observation window.
- **Unproductive paths**: executed, yet `0` hits on any productive outcome branch (e.g. only ever reaching `return null` / empty fallback).
- **Warm paths**: executed and reaching productive outcomes.

### 3.3 Commit-Resilient Branch Identity

Tying runtime hits exclusively to a `buildId` (`git commit SHA`) resets the "days since last hit" clock on every deployment, making 30–90 day observation windows impossible in continuous-delivery teams.

Each probe in `manifest.json` carries both:

- **`probeId`**: compact dense integer (`0..N-1`) indexing into that build's `Uint8Array` bitset.
- **`branchHash`**: deterministic structural fingerprint derived from `(normalizedFilePath, enclosingScopePath, branchKind, normalizedConditionAst)`. Unmodified branches preserve their historical `lastSeenAt` and hit history across commits and line-number shifts.

### 3.4 Pluggable Transport ("Bring Your Own Pipeline")

Forcing adopters to deploy a new public collector service blocks adoption in organizations that already run telemetry pipelines or operate under strict third-party Content Security Policies (`connect-src`).

`coldpath` places a clean seam at runtime flushing via `initColdpath({ transport })` (returning `{ flush, dispose }`):

- **Built-in HTTP/Beacon adapter (`createHttpTransport`)**: uses `navigator.sendBeacon` / `fetch({ keepalive: true })` out of the box against the included self-hosted collector (local dev, synthetic Playwright crawls, or Docker).
- **Custom `Transport` callback adapter**: lets teams route compact bitset payloads through their existing analytics/beacon pipeline in a few lines of configuration (and tree-shakes `createHttpTransport` out completely).

### 3.5 Optional Tenant Attribution

Attaching an optional `tenant` tag (`{ tenant: 'client_42' }`) lets teams query not only _"which branches have 0 hits in 60 days?"_, but also _"which branches are **zombie code** triggered by only 1 customer?"_ — giving engineering and product concrete evidence to retire or renegotiate legacy customizations.

---

## 4. Architecture

`coldpath` ships as a **single published npm `devDependency`** built with `tsdown` (ESM + `.d.ts`) exposing 10 clean subpath exports (`coldpath`, `coldpath/bitset`, `coldpath/runtime`, `coldpath/vite`, `coldpath/rollup`, `coldpath/rolldown`, `coldpath/webpack`, `coldpath/rspack`, `coldpath/esbuild`, `coldpath/collector`), while keeping a private `playground/` workspace example for interactive testing and enforcing strict unidirectional dependencies across four deep modules under `src/`:

```mermaid
flowchart LR
    subgraph BuildTime["Build Time (Node / CI)"]
        B["src/bundler (unplugin)"] --> C["src/core (AST + Manifest)"]
        C -->|"manifest.json"| S["src/collector (Store & Viewer)"]
    end

    subgraph RuntimeEnv["Runtime (Browser / Node / Playwright)"]
        R["src/runtime (Uint8Array Bitset)"]
    end

    B -->|"Instrumented JS + Source Maps"| R
    R -->|"Transport / createHttpTransport"| S
```

### Module Responsibilities & Seams

1. **`src/core/` (Pure TypeScript — implemented)**
   - AST parsing, branch/outcome probe injection, source-map preservation (`magic-string`), structural `branchHash` generation, `manifest.json` schema (`coldpath`), and pure universal bitset primitives (`coldpath/bitset`).
   - Zero Node filesystem, bundler, DOM, or HTTP dependencies.
2. **`src/bundler/` (`unplugin` Adapters — implemented)**
   - Universal build integration exposing `coldpath/vite`, `coldpath/rollup`, `coldpath/rolldown`, `coldpath/webpack`, `coldpath/rspack`, and `coldpath/esbuild`.
   - Resolves `include`/`exclude` filters, injects build metadata (`__COLDPATH_BUILD_ID__` and `__COLDPATH_PROBE_COUNT__`) into emitted bundles, and emits `.coldpath/manifest.json` outside build output (plus a live `/__coldpath/manifest.json` endpoint in Vite dev mode).
3. **`src/runtime/` (Zero-Dependency Runtime — implemented)**
   - Lightweight runtime (`coldpath/runtime`, `<=1.5 KB` gzipped for `{ __cp, initColdpath }`; `<=512 B` gzipped for `__cp` alone) maintaining a `Uint8Array` bitset in memory, deduplicating hits in $O(1)$, sampling when configured, and flushing on lifecycle signals (`visibilitychange`, `pagehide`, process exit, or interval) through a pluggable `Transport` adapter or optional tree-shakeable `createHttpTransport`.
4. **`src/collector/` & `src/cli/` (Embedded `node:sqlite` Store, HTTP API, CLI & Web Viewer: implemented via `coldpath/collector`)**
   - Exposes `createCollector(options)` and `OBSERVATION_WINDOWS` backed by Node's built-in `node:sqlite` (`builds`, `probes`, `branches`, `branch_hits`).
   - Ingests manifests and flushes over a hardened HTTP API (`/api/health`, `/api/manifests`, `/api/flushes`, `/api/report`, `/api/files`), aggregates hit history across builds by `branchHash` and optional `tenant`, and enforces timing-safe Bearer auth, CORS, streaming body limits, and `realpath`-contained source reads.
   - Serves a zero-dependency Web Viewer (`GET /`, `/viewer.css`, `/viewer.js`) under strict CSP (`script-src 'self'; style-src 'self'`) with Okabe-Ito colorblind-safe 3-state overlays (`Never ran`, `Provisional`, `Ran`), interactive legend filters, IDE gutter indicators, end-of-line markers, hover/focus preview card, inline pinned detail panels with 7-day confidence meters, a collapsible ranked Triage Queue drawer, keyboard triage (`n`/`p`/`/`/`Esc`), URL-hash deep links, `COLDPATH_API_KEY` modal unlock, and an automatic sortable tabular fallback when source files are unavailable on disk.
   - Exposes `npx coldpath dev` and `npx coldpath serve` via `src/cli/`.

---

## 5. Delivery Roadmap (Vertical Slices)

1. **Slice 1 — Pure Core Engine**: `instrument(code, filePath, options)` producing transformed JS, accurate source maps, and a typed manifest with structural `branchHash` IDs; verified end-to-end in Vitest by executing transformed code against an in-memory bitset.
2. **Slice 2 — Runtime, Universal Bundler Plugin & Packaging**: lightweight `Uint8Array` runtime (`<=1.5 KB` gzipped core, `<=512 B` `__cp` hot path) with pluggable `Transport` / `createHttpTransport` + `unplugin` adapters (`vite` / `rollup` / `rolldown` / `webpack` / `rspack` / `esbuild`) + `tsdown` ESM/`.d.ts` packaging + interactive `playground/` app.
3. **Slice 3 — Local Collector, `node:sqlite` Persistence & Web Viewer**: CLI server ingesting manifests and flushes, persisting cross-build history by `branchHash`, and rendering source files with cold/warm branch overlays.
4. **Slice 4 — Productive-Outcome Classification, Tenant Slicing & Release**: surfacing "executed but unproductive (`null`-only)" paths, per-tenant zombie detection, package export hardening, and public documentation.

---

## 6. Settled Slice 1 Design Decisions

Resolved prior to implementing `src/core` (see [`GLOSSARY.md`](../GLOSSARY.md) and [`docs/adr/0001-oxc-parser-and-magic-string.md`](./adr/0001-oxc-parser-and-magic-string.md)):

1. **AST Parser & Transformation Strategy**: Parse TypeScript/JavaScript/JSX into standard ESTree via `oxc-parser` and inject probes directly into the original source string via `magic-string`, returning discriminated `{ ok: true, value } | { ok: false, reason: 'parse-error', errors }` results instead of throwing on invalid syntax.
2. **Slice 1 Probe Scope & Outcome Boundary**: Instrument all control-flow branches (`if`/`else` including synthetic fallthroughs for omitted `else`, `switch` `case`/`default`, `catch`, ternary `?:`, and logical short-circuit right-hand arms `&&`, `||`, `??`) for boolean presence (`0` or `1`). _Productive Outcome_ classification (`null`/empty fallbacks) is deferred to Slice 4.
3. **Cross-File `probeId` & Structural `branchHash`**: Keep `instrument()` stateless with narrow inputs `(code, filePath, options?)`, accepting an optional `startProbeId = 0` and returning `{ code, map, probes }` without echoed counters or duplicate flags. Compute each branch's 16-character hex `branchHash` (`node:crypto`) from `(normalizedFilePath, enclosingScopePath, branchKind, normalizedCondition, siblingIndex)` so line shifts preserve identity while sibling clones do not collide.
4. **Runtime Binding & Pure Bitset Primitives**: Prepend `import { __cp } from 'coldpath/runtime'` only when a file emits at least one probe (configurable/disableable via `options.runtimeImport` for tests). Keep bitset operations (`createBitset`, `recordHit`, `hasHit`, `encodeBitset`, `decodeBitset`) in a zero-dependency module decoupled from AST/`Probe` metadata so build tests, runtime, and collector share one canonical Base64url implementation.
