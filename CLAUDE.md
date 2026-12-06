@AGENTS.md

# Claude Code Adapter

`AGENTS.md` is the canonical repository contract. Follow it in full, including
the exact-head `external-claim`/PaulBot handoff, the CI trust boundaries, and
the on-demand skills listed in `AGENTS.md`.

- Shared repository skills live canonically in `.agents/skills/` and are exposed
  to Claude Code via per-skill relative symlinks in `.claude/skills/`. Keep all
  shared skills strictly compliant with the open `agentskills.io` format (no
  Claude-only frontmatter keys or inline shell preprocessing).
- When working under `apps/app/`, `functions/`, or `services/chatgpt-mcp/`,
  also read and follow the nested `AGENTS.md` in that directory.
- Use the evidence-backed references under `docs/codebase/` for architecture,
  integrations, tests, CI, and known risks instead of inferring from filenames.
- Treat Claude auto-memory as personal convenience only. Do not store shared
  repository policy there; update `AGENTS.md`, `.agents/skills/`, or
  `docs/codebase/` instead.
- Do not mark a PR ready, remove `external-claim`, push after handoff, or merge
  unless the user explicitly assigns that ownership and the canonical handoff
  steps have been satisfied.
- Before reporting completion, state the exact validation run and distinguish
  local producer completion from PaulBot landing completion.
