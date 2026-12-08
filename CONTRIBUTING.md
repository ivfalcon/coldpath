# Contributing to `coldpath`

Thanks for your interest in contributing. `coldpath` optimizes in strict order for **simple, correct, and fast** code built around small interfaces and deep modules.

## Prerequisites

- **Node.js `>=22.5.0`** (required for built-in `node:sqlite`)
- **pnpm `10.33.0`** (managed via `packageManager` / Corepack)

## Local Setup

```bash
git clone https://github.com/ivfalcon/coldpath.git
cd coldpath
pnpm install
pnpm check
```

`pnpm check` runs the full verification pipeline:

```bash
pnpm build && pnpm typecheck && pnpm lint && pnpm format:check && vitest run
```

### Interactive Playground

To test instrumentation, runtime flushes, and the Web Viewer together:

```bash
# Terminal 1 — build coldpath and start the local Collector watching playground/.coldpath/manifest.json
pnpm build && pnpm playground:collector

# Terminal 2 — start the instrumented Vite playground app
pnpm playground:dev
```

Open the Vite URL printed in terminal 2 to trigger checkout flows, then open `http://127.0.0.1:4100` to inspect the live branch report in the Web Viewer.

## Making Changes

Before writing code, review the project conventions:

- **[Engineering Standards](./docs/standards.md)** — module boundaries, TypeScript rules, runtime size budgets, and documentation style.
- **[Testing Standards](./docs/testing.md)** — Vitest conventions, co-located tests, and `red-green-refactor` TDD.
- **[Glossary](./GLOSSARY.md)** — canonical domain terms (`Branch`, `Probe`, `Cold Branch`, `Manifest`, `Flush`, `Collector`, etc.).

### Dependency Policy

- Pin dev tooling to exact versions: `pnpm add -D -E <pkg>`.
- Keep caret (`^`) ranges for published runtime `dependencies` and `peerDependencies`.
- Keep `src/runtime/` zero-dependency and within its gzipped size budgets (`<=1.5 KB` core, `<=512 B` `__cp` hot path, enforced by `src/runtime/size-budget.test.ts`).

## Pull Requests

- **Discuss larger changes first**: open an issue before starting big features or architectural changes.
- **Keep PRs focused**: one logical change per PR, with tests covering new or fixed behavior.
- **Conventional Commits**: use `feat:`, `fix:`, `refactor:`, `test:`, `docs:`, or `chore:` prefixes (optional scope like `feat(collector):`) in commits and PR titles.
- **Keep docs in sync**: update `README.md`, `docs/`, or `GLOSSARY.md` in the same PR when public behavior or domain terms change.
- **Verify locally**: confirm `pnpm check` passes and link any related issue (for example, `Closes #N`) in the PR description.
