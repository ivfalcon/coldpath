# AGENTS.md

`coldpath` is a lightweight production branch-coverage and dead-code radar for TypeScript and JavaScript.

## Engineering Stance

Practice **strategic programming**: invest in clean design, **deep modules** (high leverage behind small interfaces at real seams), and long-term locality rather than tactical patches. Optimize in strict order: **simple, correct, and fast**.

## Workflow & Git

- Deliver in small vertical slices tracked by GitHub Issues (`<type>/slice-N-...` branches matching the Conventional Commit type, PRs with `Closes #N`).
- Keep a linear history: rebase branches onto `main` and use rebase-and-merge (no merge commits).
- Before implementing any core module or non-trivial vertical slice, run the **program-design** gate (Design It Twice, bodyless types/signatures, call-stack tree, and least-confident decisions) and wait for approval.
- Use **Conventional Commits** (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`, with optional scope like `feat(core):`).
- Keep `AGENTS.md` and `docs/` strictly accurate to the current repository state in the code's exact terms; update them in the same change as code evolves.

## Dependencies

- Add tooling with `pnpm add -D -E <pkg>` (exact pin); keep caret ranges for published `dependencies` and `peerDependencies`.

## Required Reading (Context Pointers)

Read these before acting on the matching task:

- **Understanding product scope, differentiators, planned module architecture, or roadmap:** read `docs/vision.md`.
- **Designing modules, writing or reviewing TypeScript, interfaces, AST/runtime code, or async flows:** read `docs/standards.md` and apply every rule.
- **Writing or reviewing tests:** read `docs/testing.md` and follow TDD (`red-green-refactor`).
- **Using domain vocabulary or checking architectural decisions:** read `GLOSSARY.md` and `docs/adr/` (update them inline when new terms or hard-to-reverse trade-offs crystallize).
