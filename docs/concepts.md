# Core Concepts

`coldpath` uses a small set of domain terms consistently across the bundler plugin, runtime, Collector, and Web Viewer. For one-line definitions and terms to avoid, see [`GLOSSARY.md`](../GLOSSARY.md).

## Branches and Probes

A **Branch** is a distinct control-flow path that can diverge at runtime. `coldpath` instruments 11 branch kinds:

- `if-consequent`, `if-alternate`, and `if-implicit-else` (an `if` with no `else` still gets a probe so you know whether the false path ever runs)
- `switch-case` and `switch-default`
- `catch`
- `ternary-consequent` and `ternary-alternate` (`a ? b : c`)
- `logical-and`, `logical-or`, and `logical-nullish` (right-hand arms of `&&`, `||`, `??`)

At build time, `coldpath` inserts a **Probe** (`__cp(probeId)`) into each Branch. Each `probeId` is a dense integer (`0..N-1`) that sets a single bit in an in-memory `Uint8Array` bitset. `coldpath` records boolean presence (`0` or `1`), never hit counts, so hot loops stay `O(1)` with constant memory.

## Manifest and Build ID

A **Manifest** (`.coldpath/manifest.json`) maps every `probeId` in a build to its `branchHash`, `kind`, `filePath`, 1-based `line`, and 0-based `column`. Keeping the Manifest outside your bundle means file paths and source coordinates are never shipped to users.

A **Build ID** ties a runtime **Flush** to the exact **Manifest** that assigned those `probeId` integers. By default, `coldpath` derives a deterministic 16-character hex hash from the Manifest's canonical probe list (or uses `buildId: 'dev'` in Vite dev mode).

## Branch Hash (Cross-Build Identity)

If coverage history were tied only to a **Build ID**, every deploy would reset the clock to day zero.

Each **Probe** therefore carries a **Branch Hash**: a deterministic 16-character hex SHA-256 prefix computed from:

1. Normalized relative file path
2. Enclosing scope path (functions, classes, methods)
3. Branch kind (`if-consequent`, `catch`, etc.)
4. Normalized condition AST
5. Sibling index within the same scope

Because line numbers are excluded, reformatting or adding lines above a branch preserves its **Branch Hash**. When you deploy a new build, the **Collector** projects the report onto the latest Manifest while inheriting `firstObservedAt` and `lastSeenAt` history from previous builds by **Branch Hash**.

## Observation Window and 7-Day Maturity

An **Observation Window** (`all`, `7d`, `30d`, `90d`) is the trailing time span over which the **Collector** evaluates hits:

- **Warm Branch** (`Ran` in the Viewer): recorded at least one hit inside the selected Observation Window.
- **Cold Branch** (`Never ran` / `Provisional` in the Viewer): recorded zero hits inside the selected Observation Window.

Deleting a branch on day two of observation is risky — rare billing or error paths may not have fired yet. To prevent premature deletion, the Collector tracks `firstObservedAt` for every **Branch Hash** and computes maturity on the server:

- **Provisional (`immature`)**: a Cold Branch observed for fewer than **7 days**. Highlighted softly in the Viewer with a 7-day confidence meter.
- **Never ran (`mature`)**: a Cold Branch observed for at least **7 days** with zero hits. Prioritized at the top of the file list and Triage Queue.

When a selected window (such as `30d`) exceeds how long the Collector has actually observed the build, the report includes `coverage.isComplete: false` and the Viewer displays a window-coverage notice.

## Flush, Transport, and Tenant

A **Flush** is a compact JSON snapshot (`{ buildId, bitset, tenant? }`) emitted by `coldpath/runtime` only when new hits have been recorded since the last Flush and a lifecycle signal fires (browser `visibilitychange` / `pagehide`, Node `beforeExit`, an optional periodic timer, or a manual trigger).

A **Transport** is the function that delivers each Flush — either the built-in HTTP/Beacon adapter or your own callback into an existing telemetry pipeline. If delivery throws or rejects, the runtime retains the unsent bitset so the next signal retries.

An optional **Tenant** label tags each Flush so the Collector can filter Warm and Cold Branches per customer — letting you see whether a legacy branch is used by everyone or kept alive by a single account. See [API, CLI & Schema Reference](./reference.md#coldpathruntime) for runtime configuration options.

## Collector

The **Collector** (`coldpath/collector`, run via `coldpath dev` or `coldpath serve`) is a single-process Node HTTP server backed by built-in `node:sqlite`. It ingests Manifests and Flushes, evaluates Observation Windows with one authoritative server clock, and serves the zero-dependency Web Viewer.

## Next Steps

- Set up your bundler in [Bundler Recipes](./bundlers.md).
- Self-host the Collector securely in [Production Deployment](./deployment.md).
