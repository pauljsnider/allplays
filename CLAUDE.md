@AGENTS.md

# Claude Code Adapter

`AGENTS.md` is the canonical repository contract. Follow it in full, including
the exact-head `external-claim`/maintainer handoff and the CI trust boundaries.

- Subdirectory contracts live in `apps/app/AGENTS.md`, `functions/AGENTS.md`,
  and `services/chatgpt-mcp/AGENTS.md` (each paired with a `@AGENTS.md`
  `CLAUDE.md` shim).
- Load task-specific skills from `.claude/skills/` (symlinked to canonical
  `.agents/skills/`); see `docs/agent-skills-architecture.md`.
  Keep shared skills portable across agents. Avoid Claude-only frontmatter
  and inline shell preprocessing.
- Use the evidence-backed references under `docs/codebase/` for architecture,
  integrations, tests, CI, and known risks instead of inferring from filenames.
- Treat Claude auto-memory as personal convenience only. Do not store shared
  repository policy there; update `AGENTS.md`, `.agents/skills/`, or
  `docs/codebase/` instead.
- Do not mark a PR ready, remove `external-claim`, push after handoff, or merge
  unless the user explicitly assigns that ownership and the canonical handoff
  steps have been satisfied.
- Before reporting completion, state the exact validation run and distinguish
  local producer completion from maintainer landing completion.
