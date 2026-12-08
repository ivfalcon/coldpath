# API, CLI & Schema Reference

Exact public surface of `coldpath` (`ESM`, Node `>=22.5.0`).

## Subpath Exports

| Import               | Environment    | Purpose                                                                                          |
| :------------------- | :------------- | :----------------------------------------------------------------------------------------------- |
| `coldpath`           | Node           | Core AST instrumentation (`instrument`) and Manifest helpers (`buildManifest`, `parseManifest`). |
| `coldpath/bitset`    | Universal      | Pure `Uint8Array` bitset primitives and unpadded Base64url encoding/decoding.                    |
| `coldpath/runtime`   | Browser / Node | Zero-dependency runtime (`__cp`, `initColdpath`) and tree-shakeable `createHttpTransport`.       |
| `coldpath/vite`      | Node           | Vite plugin (`coldpath`).                                                                        |
| `coldpath/rollup`    | Node           | Rollup plugin (`coldpath`).                                                                      |
| `coldpath/rolldown`  | Node           | Rolldown plugin (`coldpath`).                                                                    |
| `coldpath/webpack`   | Node           | Webpack plugin (`coldpath`).                                                                     |
| `coldpath/rspack`    | Node           | Rspack plugin (`coldpath`).                                                                      |
| `coldpath/esbuild`   | Node           | esbuild plugin (`coldpath`).                                                                     |
| `coldpath/collector` | Node           | Embedded `node:sqlite` HTTP Collector (`createCollector`, `OBSERVATION_WINDOWS`).                |

---

## `coldpath/runtime`

### `initColdpath(options: ColdpathInitOptions): ColdpathHandle`

Configures Flush delivery and lifecycle listeners. Calling `initColdpath` again disposes any previously active session first. Throws `RangeError` on invalid options.

| Option            | Type                                               | Default                             | Description                                                                                      |
| :---------------- | :------------------------------------------------- | :---------------------------------- | :----------------------------------------------------------------------------------------------- |
| `transport`       | `(payload: FlushPayload) => void \| Promise<void>` | _required_                          | Delivery function for Flush payloads.                                                            |
| `tenant`          | `string \| (() => string \| undefined)`            | `undefined`                         | Static Tenant label or live getter evaluated on each Flush. Blank values are omitted.            |
| `sampleRate`      | `number`                                           | `1`                                 | Session sampling ratio in `[0, 1]`. Unsampled sessions drop hits and return a no-op handle.      |
| `flushIntervalMs` | `number`                                           | `undefined`                         | Optional periodic Flush interval in milliseconds (finite, `> 0`). Timer is `unref()`-ed in Node. |
| `buildId`         | `string`                                           | injected `__COLDPATH_BUILD_ID__`    | Overrides build-time Build ID. If missing, returns a no-op handle.                               |
| `probeCount`      | `number`                                           | injected `__COLDPATH_PROBE_COUNT__` | Overrides total Probe count for exact bitset byte padding.                                       |

Returns `{ flush(): void, dispose(): void }`.

### `createHttpTransport(endpoint: string, options?: HttpTransportOptions): Transport`

Tree-shakeable HTTP/Beacon Transport. Uses `navigator.sendBeacon` when no custom headers are provided, falling back to `fetch(endpoint, { method: 'POST', keepalive: true })`. Throws `RangeError` if `endpoint` is blank.

| Option    | Type                               | Default     | Description                                                                 |
| :-------- | :--------------------------------- | :---------- | :-------------------------------------------------------------------------- |
| `headers` | `Readonly<Record<string, string>>` | `undefined` | Extra HTTP headers. When non-empty, bypasses `sendBeacon` and uses `fetch`. |

### `__cp(probeId: number): void`

Called by instrumented code to record a hit in the cumulative bitset. Never throws on invalid or out-of-range IDs.

---

## `coldpath/<bundler>`

All six bundler subpaths export `coldpath(options?: ColdpathPluginOptions)`.

| Option         | Type                    | Default                                                               | Description                                                                           |
| :------------- | :---------------------- | :-------------------------------------------------------------------- | :------------------------------------------------------------------------------------ |
| `include`      | `true \| FilterPattern` | `true`                                                                | Files to instrument (`string`, `RegExp`, or array). `[]` matches nothing.             |
| `exclude`      | `FilterPattern`         | `undefined`                                                           | Additional exclusions appended to `**/node_modules/**`, `**/*.test.*`, `**/*.spec.*`. |
| `buildId`      | `string`                | content hash (`'dev'` in `vite dev`, random 16-char hex in `esbuild`) | Explicit non-empty Build ID without surrounding whitespace.                           |
| `manifestPath` | `string`                | `'.coldpath/manifest.json'`                                           | Output path for the Manifest JSON, relative to `root`.                                |
| `root`         | `string`                | bundler root / `process.cwd()`                                        | Project root for relative `filePath` values and `manifestPath` resolution.            |

---

## `coldpath` (Core) & `coldpath/bitset`

### `instrument(code: string, filePath: string, options?: InstrumentOptions): InstrumentResult`

Parses JS/TS/JSX/TSX via `oxc-parser` and injects `__cp(...)` probes with `magic-string`. Returns `{ ok: true, value: { code, map, probes } }` or `{ ok: false, reason: 'parse-error', errors }`.

| Option          | Type              | Default              | Description                                                            |
| :-------------- | :---------------- | :------------------- | :--------------------------------------------------------------------- |
| `startProbeId`  | `number`          | `0`                  | First `probeId` to assign (non-negative safe integer).                 |
| `runtimeImport` | `string \| false` | `'coldpath/runtime'` | Module specifier for injected `import { __cp }`. Pass `false` to omit. |

### `buildManifest(probes: readonly Probe[], options?: BuildManifestOptions): Manifest`

Sorts probes by contiguous `probeId` (`0..N-1`) and computes a 16-character hex `buildId` unless `options.buildId` is provided. Throws `RangeError` on invalid input.

### `parseManifest(input: unknown): ParseManifestResult`

Strictly validates an untrusted Manifest JSON string or object without throwing. Returns `{ ok: true, value: Manifest }` or `{ ok: false, reason: 'invalid-manifest', message }`.

Also exports constants `BRANCH_KINDS` (the 11 supported `BranchKind` literals) and `MANIFEST_VERSION` (`1`).

### `coldpath/bitset`

| Function       | Signature                                                                                           | Notes                                                                |
| :------------- | :-------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------- |
| `createBitset` | `(probeCount: number) => Uint8Array`                                                                | Allocates `Math.ceil(probeCount / 8)` zeroed bytes.                  |
| `recordHit`    | `(bitset: Uint8Array, probeId: number) => void`                                                     | Sets bit for `probeId`; ignores invalid/out-of-range IDs.            |
| `hasHit`       | `(bitset: Uint8Array, probeId: number) => boolean`                                                  | Returns `true` if `probeId` bit is set.                              |
| `encodeBitset` | `(bitset: Uint8Array) => string`                                                                    | Encodes as unpadded Base64url (`-`, `_`, no `=`).                    |
| `decodeBitset` | `(encoded: string, probeCount: number, options?: { allowShorter?: boolean }) => DecodeBitsetResult` | Validates alphabet, canonical bits, and spare bits without throwing. |

---

## `coldpath/collector`

### `createCollector(options?: CollectorOptions): Promise<Collector>`

Starts the HTTP Collector and opens its `node:sqlite` store. Returns `{ url, port, ingestManifest(manifest), close() }`.

| Option             | Type                                     | Default                       | Description                                                                 |
| :----------------- | :--------------------------------------- | :---------------------------- | :-------------------------------------------------------------------------- |
| `port`             | `number`                                 | `4100`                        | TCP port (`0` selects an ephemeral port).                                   |
| `host`             | `string`                                 | `'127.0.0.1'`                 | Interface host to bind.                                                     |
| `dbPath`           | `string`                                 | `'.coldpath/coldpath.sqlite'` | SQLite file path or `':memory:'`.                                           |
| `rootDir`          | `string`                                 | `process.cwd()`               | Root directory for `realpath`-contained source file reads.                  |
| `apiKey`           | `string`                                 | `undefined`                   | Shared Bearer secret for `/api/manifests`, `/api/report`, and `/api/files`. |
| `requireFlushAuth` | `boolean`                                | `false`                       | Also require Bearer `apiKey` on `POST /api/flushes`. Requires `apiKey`.     |
| `corsOrigin`       | `boolean \| string \| readonly string[]` | `false`                       | `false`, `true` (reflect origin), `'*'`, single origin, or allowlist.       |
| `maxFlushBytes`    | `number`                                 | `262144` (256 KiB)            | Streaming byte ceiling for `POST /api/flushes` (`413` on exceed).           |
| `maxManifestBytes` | `number`                                 | `10485760` (10 MiB)           | Streaming byte ceiling for `POST /api/manifests` (`413` on exceed).         |
| `now`              | `() => number`                           | `Date.now`                    | Injectable epoch-millisecond clock.                                         |

Also exports `OBSERVATION_WINDOWS = ['all', '7d', '30d', '90d'] as const`.

---

## CLI (`coldpath`)

```text
coldpath dev [options]     Local Collector (127.0.0.1:4100), permissive CORS, watches local Manifest
coldpath serve [options]   Self-hosted Collector (127.0.0.1:4100), COLDPATH_API_KEY auth, explicit CORS
```

| Flag                   | Commands       | Default                     | Description                                               |
| :--------------------- | :------------- | :-------------------------- | :-------------------------------------------------------- |
| `--port <number>`      | `dev`, `serve` | `4100`                      | TCP port (`0`–`65535`).                                   |
| `--host <address>`     | `dev`, `serve` | `127.0.0.1`                 | Bind address. Warns on non-loopback without auth.         |
| `--db <path>`          | `dev`, `serve` | `.coldpath/coldpath.sqlite` | SQLite path (resolved under `--root`) or `:memory:`.      |
| `--root <dir>`         | `dev`, `serve` | current directory           | Project root for source reads and relative defaults.      |
| `--manifest <path>`    | `dev`          | `.coldpath/manifest.json`   | Local Manifest JSON path to auto-load and watch.          |
| `--cors-origin <url>`  | `serve`        | disabled                    | Allowed CORS origin (repeatable, or `"*"` alone).         |
| `--require-flush-auth` | `serve`        | `false`                     | Require Bearer `COLDPATH_API_KEY` on `POST /api/flushes`. |
| `-h, --help`           | all            | —                           | Print CLI usage.                                          |

Environment variable (`serve`): `COLDPATH_API_KEY` — Bearer secret protecting `/api/manifests`, `/api/report`, and `/api/files`.

---

## Collector HTTP API

All responses include `x-content-type-options: nosniff` and a strict Content Security Policy (`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'`).

| Method & Path                       | Auth (`serve` with `COLDPATH_API_KEY`) | Description                                                                                                  |
| :---------------------------------- | :------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| `GET /`                             | Public                                 | Serves the Web Viewer HTML (prompts for API key if protected).                                               |
| `GET /viewer.css`, `GET /viewer.js` | Public                                 | Serves static Web Viewer stylesheet and script.                                                              |
| `GET /api/health`                   | Public                                 | Returns `200 {"ok":true}`.                                                                                   |
| `POST /api/manifests`               | Bearer required                        | Ingests a Manifest JSON (`200 { ok, buildId, probeCount }`).                                                 |
| `POST /api/flushes`                 | Public unless `--require-flush-auth`   | Ingests `{ buildId, bitset, tenant? }` (`200 { ok, recordedHits }`, `404` on unknown `buildId`).             |
| `GET /api/report`                   | Bearer required                        | Summary report. Query params: `window` (`all`\|`7d`\|`30d`\|`90d`), `buildId`, `tenant`.                     |
| `GET /api/files`                    | Bearer required                        | Per-file branches and optional source text. Required param: `path`; optional: `window`, `buildId`, `tenant`. |

---

## Payloads & Schemas

### Manifest JSON (`version: 1`)

```json
{
  "version": 1,
  "buildId": "a1b2c3d4e5f60718",
  "probes": [
    {
      "probeId": 0,
      "branchHash": "9f86d081884c7d65",
      "kind": "if-consequent",
      "filePath": "src/checkout.ts",
      "line": 12,
      "column": 2
    }
  ]
}
```

### Flush Payload (`POST /api/flushes`)

```json
{
  "buildId": "a1b2c3d4e5f60718",
  "bitset": "AQ",
  "tenant": "acme"
}
```

`tenant` is optional; `bitset` is an unpadded Base64url string.

### Report Response (`GET /api/report`)

```json
{
  "buildId": "a1b2c3d4e5f60718",
  "generatedAt": 1765233600000,
  "window": "30d",
  "tenant": null,
  "coverage": { "windowDays": 30, "observedDays": 12, "isComplete": false },
  "builds": [
    {
      "buildId": "a1b2c3d4e5f60718",
      "ingestedAt": 1765233600000,
      "probeCount": 4
    }
  ],
  "tenants": ["acme"],
  "files": [
    {
      "filePath": "src/checkout.ts",
      "totalBranches": 4,
      "coldBranches": 2,
      "matureColdBranches": 1,
      "warmBranches": 2
    }
  ]
}
```

### Storage (`node:sqlite`)

The Collector manages its own embedded SQLite database (WAL mode, `5000 ms` busy timeout) storing ingested builds, per-build probe coordinates, first-observed timestamps per **Branch Hash**, and latest hit timestamps per `(branchHash, tenant)`. The internal SQLite schema is managed by the Collector and may evolve across releases; query data through the HTTP API (`/api/report`, `/api/files`) rather than reading tables directly.
