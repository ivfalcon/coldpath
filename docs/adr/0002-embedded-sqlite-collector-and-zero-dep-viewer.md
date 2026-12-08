# Embed `node:sqlite` for the Collector and Ship a Zero-Dependency Web Viewer

`coldpath` needs a self-hosted **Collector** that persists **Manifest** catalogs and **Flush** hits across deployments and renders an interactive source-code viewer without forcing adopters to provision external databases or ship heavy UI frameworks inside a `devDependency`.

We built `coldpath/collector` directly on Node's built-in `node:sqlite` (`DatabaseSync` with WAL mode, foreign keys, and a `5000 ms` busy timeout) and `node:http`, and serve a zero-dependency vanilla HTML/CSS/TypeScript Web Viewer compiled by `tsdown` as an isolated browser bundle (`/viewer.js`) under a strict Content Security Policy (`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'`).

## Considered Options

- **Native SQLite addon (`better-sqlite3`)**: Mature and fast, but requires node-gyp/prebuilt native binaries per OS and Node ABI, creating install friction for a lightweight `devDependency`. Built-in `node:sqlite` removes all native compilation while requiring only Node `>=22.5.0`.
- **External database (PostgreSQL / ClickHouse)**: Scales horizontally for multi-terabyte telemetry, but blocks zero-config local `coldpath dev` and forces teams to provision infrastructure before seeing their first Cold Branch. Adopters with existing pipelines can already forward flushes via a custom `Transport`.
- **SPA framework (React / Svelte / Vite app) for the Web Viewer**: Speeds up complex interactive widgets, but adds a second frontend build chain, inflates the published npm tarball, and introduces recurring dependency maintenance for a focused single-screen triage tool. Vanilla TypeScript with strict DOM APIs keeps the viewer fast, auditable, and CSP-safe with zero third-party runtime dependencies.

## Trade-offs

- **Single-node storage**: embedded `node:sqlite` keeps deployments zero-config, but limits the built-in Collector to a single process and fixes the runtime floor at Node `>=22.5.0`.
- **Manual DOM maintenance**: avoiding a UI framework keeps the viewer bundle tiny and CSP-strict, at the cost of explicit DOM rendering discipline if future UI workflows grow significantly more complex.
