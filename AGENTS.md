# AGENTS.md

`coldpath` is a lightweight production branch-coverage and dead-code radar for TypeScript and JavaScript.

Repository status: foundational design stage (`docs/`). Update this file in the same change whenever modules, scripts, or conventions land.

## Engineering Stance

Practice **strategic programming**: invest in clean design, **deep modules** (high leverage behind small interfaces at real seams), and long-term locality rather than tactical patches. Optimize in strict order: **simple, correct, and fast**.

## Workflow & Git

- Deliver in small vertical slices tracked by GitHub Issues (`feat/slice-N-...` branches, PRs with `Closes #N`).
- Before implementing any core module or non-trivial interface, run **Design It Twice**: compare at least two distinct interface designs on depth, locality, and seam placement, and state the trade-off.
- Use **Conventional Commits** (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`, with optional scope like `feat(core):`).
- Keep `AGENTS.md` and `docs/` strictly accurate to the current repository state in the code's exact terms; update them in the same change as code evolves.

## Required Reading (Context Pointers)

Read these before acting on the matching task:

- **Understanding product scope, differentiators, planned module architecture, or roadmap:** read `docs/vision.md`.
- **Designing modules, writing or reviewing TypeScript, interfaces, AST/runtime code, or async flows:** read `docs/standards.md` and apply every rule.
- **Writing or reviewing tests:** read `docs/testing.md` and follow TDD (`red-green-refactor`).
- **Defining core domain terms or recording hard-to-reverse architectural trade-offs:** maintain `GLOSSARY.md` and `docs/adr/` (created lazily when the first term or ADR crystallizes).
