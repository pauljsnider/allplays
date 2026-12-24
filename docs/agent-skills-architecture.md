# ALL PLAYS Agent Instructions & Skills Architecture

This document is the end-to-end specification for how coding agents — **OpenAI Codex**, **Claude Code**, **Meta Muse Code**, and **Google Antigravity** (plus existing Amazon Q review rules) — receive always-on repository rules, on-demand task skills, and deep architecture references in `pauljsnider/allplays`.

## 1. Four-Layer Architecture

ALL PLAYS separates agent context into four layers so always-on instructions stay compact while specialized, high-risk workflows load only when relevant:

| Layer | Location | Loading Mode | Purpose | Size Budget |
| --- | --- | --- | --- | --- |
| **1. Always-On Rules** | `AGENTS.md`, nested `*/AGENTS.md`, `CLAUDE.md` shims, `.agents/rules/*.md` | Loaded automatically at session start or directory entry | Universal facts, commands, source boundaries, maintainer handoff, skill index | Root `AGENTS.md` ≤ 14 KiB; root + deepest nested ≤ 20 KiB (Codex hard cap is 32 KiB) |
| **2. On-Demand Skills** | `.agents/skills/<name>/SKILL.md` (canonical) + `.claude/skills/<name>` (symlink bridge) | Progressive disclosure: `name` + `description` at startup; full `SKILL.md` body only on match/invocation | Repeatable multi-step procedures, high-risk safety checklists, domain workflows | Each `SKILL.md` ≤ 500 lines; combined startup metadata < 5,000 chars |
| **3. Deep References** | `docs/codebase/*.md`, `docs/*-runbook.md`, `docs/landing-process.md`, optional skill `references/` | Read on demand when linked from a skill or task | Architecture evidence, CI topology, runbooks, threat models | Unbounded; never copy-pasted into `AGENTS.md` |
| **4. Automated Enforcement** | `tests/unit/agent-guidance.test.js`, `tests/unit/agent-skills.test.js`, `tests/unit/agent-skills-contract.test.js`, domain contract tests | Runs in `pr-fast.yml` (`unit-tests`) on every code/agent PR | Verifies frontmatter spec, symlinks, byte budgets, link integrity, and safety invariants | Fast deterministic Node/Vitest checks |

### Decision Tree: Where Does New Guidance Belong?

1. **Must never be violated, even if an agent forgets?** Add a deterministic Vitest contract, Firebase Emulator rule test, or CI guard. Markdown guides behavior; tests enforce it.
2. **Universal repository fact true for >70% of tasks** (runtime, package manager, core commands, maintainer handoff)? Put a concise rule in root `AGENTS.md`.
3. **Sub-package convention** (`apps/app/`, `functions/`, `services/chatgpt-mcp/`)? Put it in that directory's `AGENTS.md` (with a thin `CLAUDE.md` `@AGENTS.md` shim and an Antigravity `.agents/rules/*.md` glob pointer).
4. **Specialized workflow, migration checklist, or post-mortem regression playbook** (rules rollouts, image uploads, Stripe mutations, sensitive-state backfills, CI/deploy edits)? Put it in the owning `.agents/skills/<name>/SKILL.md` (never append another wall of prose to root `AGENTS.md`).
5. **Long factual inventory or runbook?** Put it in `docs/` (or `references/` inside a skill) and link to it from the skill.

## 2. Cross-Agent Compatibility Matrix

| Capability | OpenAI Codex | Claude Code | Meta Muse Code | Google Antigravity |
| --- | --- | --- | --- | --- |
| **Root instructions** | `AGENTS.md` (`AGENTS.override.md`) | `CLAUDE.md` (`@AGENTS.md`) | `AGENTS.md` (falls back to `CLAUDE.md`) | `AGENTS.md` (also `GEMINI.md`) |
| **Subdirectory instructions** | Walks root → CWD (32 KiB combined cap) | Lazy-loads nested `CLAUDE.md` when touching files | Walks directory tree once trusted | Does **not** walk below workspace root; uses `.agents/rules/*.md` (`trigger: glob`) |
| **Skill discovery path** | `.agents/skills/<name>/SKILL.md` | `.claude/skills/<name>/SKILL.md` (does not scan `.agents/skills/`) | `.agents/skills/`, `.claude/skills/`, `.codex/skills/` | `.agents/skills/<name>/SKILL.md` (1 level deep) |
| **Symlink handling** | Follows symlinked skill folders | Follows symlinked skill folders & deduplicates | Scans both `.agents/skills/` and `.claude/skills/` | **Real directories required inside `.agents/skills/`** (symlinked folders under `.agents/skills/` can be skipped on macOS) |
| **Explicit invocation** | `$skill-name` or `/skills` | `/skill-name` | `/skill-name` | Skill lookup / mention |
| **Startup catalog budget** | 2% context or 8,000 chars | ~1% context window | Progressive disclosure | Progressive disclosure |

### Canonical Bridge Rule (`.agents/skills/` ↔ `.claude/skills/`)

- **Canonical source of truth:** `.agents/skills/<skill-name>/SKILL.md` MUST contain real directories and files (never symlinks) so Codex, Antigravity, and Muse Code read them directly without symlink issues.
- **Claude Code bridge:** Every skill has a matching relative git symlink at `.claude/skills/<skill-name>` pointing to `../../.agents/skills/<skill-name>`.
- **Single-source guarantee:** `tests/unit/agent-skills.test.js` fails CI if any skill in `.agents/skills/` is missing its `.claude/skills/` symlink, if `.agents/skills/` contains symlinks, or if `.claude/skills/` contains orphaned or non-symlinked copies.
- **Muse Code note:** Because Muse Code scans both `.agents/skills/` and `.claude/skills/`, symlinks ensure both paths resolve to the exact same canonical file without content drift. If a local Muse Code setup lists duplicate entries, disable `.claude/skills` auto-discovery in your local Muse config rather than modifying repository files.
- **Amazon Q legacy note:** `.amazonq/rules/allplays.md` remains intact for historical/CI compatibility, while `allplays-code-review` makes the same exact-head `[ACTIONABLE:P0-P3]` / `[NO-ACTION]` review rubric available to all four active coding agents.

### Public and private boundaries

Keep the shared workflow independent of any installed operator or service.
Store private account mappings, delivery procedures, schedules, device access
and provisioning details outside the application repository. A project skill
can describe checks for an authorized maintainer. It cannot grant that role.

For each supported client, start at the same revision in a clean worktree.
Resolve a review request to `allplays-code-review` and a release investigation
to `allplays-ci-and-deploy`. Compare the selected files with the canonical
files, including when a client shows two paths. Check that a nested Functions
task selects the Functions rules. Outside this repository, confirm these
engineering workflows are absent from the personal skill catalog.

## 3. Canonical Skill Catalog

Every skill listed here MUST exist under `.agents/skills/<name>/SKILL.md`, be symlinked under `.claude/skills/<name>`, and remain listed in root `AGENTS.md`.

| Skill Name | Group | Owns / Scope | Primary Evidence & Contract Tests |
| --- | --- | --- | --- |
| `allplays-rules-rollout` | Safety & Migrations | `firestore.rules`, `storage.rules`, indexes, compatibility rollouts for Capacitor clients, isolated baseline-SHA provenance, run-ID markers | `tests/unit/certificate-defaults-rules.test.js`, `npm run test:storage-rules:ci`, `npm run ci:firebase-rules` |
| `allplays-image-uploads` | Safety & Migrations | Cross-surface image/file upload contract (legacy, React, iOS, Android, certificates), `{ url, path }` pair, CSPRNG tokens, optional `game-flow-img` fallback, tombstone retirement | `tests/unit/agent-regression-guidance.test.js`, `tests/unit/storage-rules-team-boundary.test.js`, `tests/unit/upload-path-uniqueness-contract.test.js` |
| `allplays-provider-mutations` | Safety & Migrations | Stripe, Resend, and external provider-backed mutations: durable reservation, server-private attempt state, cross-principal isolation, non-bearer family deep links, secret-rotation replay | `tests/unit/stripe-checkout-durability-contract.test.js`, `npm run test:functions:security-boundaries` |
| `allplays-sensitive-state-migration` | Safety & Migrations | Schema scrubbing & `_migration/` backfills, complete reader sanitizer alias inventory (flat/nested/array), producer-first deploy ordering, dry-run discipline | `tests/unit/agent-regression-guidance.test.js`, `scripts/rsvp-pii-migration-core.mjs` |
| `allplays-cross-surface-change` | Runtime Surfaces | Shared contracts across legacy (`js/db.js`, root `*.html`), React (`apps/app/src/lib/adapters/*`, `scheduleService.ts`), `@legacy` Vite alias, cache-bust query strings, XSS escaping | `scripts/check-critical-cache-bust.mjs`, `tests/unit/xss-no-unescaped-interpolation-guard.test.js` |
| `allplays-functions-backend` | Runtime Surfaces | `functions/index.js` CommonJS conventions, extracting testable `*-core.cjs` modules, verified-email/entitlement/App Check enforcement, Diamond scorebook engine sync | `npm run test:functions:security-boundaries`, `npm run test:diamond:ci` |
| `allplays-mobile-capacitor` | Runtime Surfaces | `ios/`, `android/`, `capacitor.config.json`, thin native adapters, `mobile-build.yml` triggers, native App Check/privacy/store assets | `npm run mobile:sync`, `scripts/verify-ios-release-privacy.mjs`, `docs/mobile-store-release-runbook.md` |
| `allplays-mcp-tools` | Runtime Surfaces | `services/chatgpt-mcp/` read tools and 46 app-confirmed write-review-request tools, `writeCatalog.json` dual-copy parity, user-credentialed Firestore REST, isolated OAuth grant store | `tests/unit/chatgpt-mcp-*.test.js`, `services/chatgpt-mcp/WRITE_WORKFLOWS.md` |
| `allplays-verify-change` | Verification & Ops | Change-to-Test Matrix execution: focused Vitest, emulator rules, Playwright smoke, `test:invitations:browser`, app build/bundle size, coverage map | `docs/codebase/TESTING.md`, `npm run test:coverage-map` |
| `allplays-ci-and-deploy` | Verification & Ops | `.github/workflows/` and `scripts/` edits: untrusted vs. trusted preview OIDC boundary, SHA-pinned actions, `deploy-prod.yml` exact-SHA provenance, CI failure triage | `tests/unit/pr-ci-consolidation.test.js`, `tests/unit/preview-smoke-workflow.test.js`, `tests/unit/pr-fast-closeout-workflow.test.js` |
| `allplays-pr-handoff` | Verification & Ops | Exact-head `external-claim` lifecycle, PR sizing (<500 lines / <20 files), PR evidence template, freezing head for maintainer handoff, post-handoff hands-off discipline | `docs/landing-process.md`, `tests/unit/agent-guidance.test.js` |
| `allplays-code-review` | Verification & Ops | Cross-agent exact-head code review using `[ACTIONABLE:P0-P3]` / `[NO-ACTION]` findings, portable review-only discipline, and high-risk area checklist | `.amazonq/rules/allplays.md`, `docs/codebase/CONCERNS.md` |

## 4. Skill Authoring Standard (`agentskills.io`)

Every `.agents/skills/<name>/SKILL.md` MUST conform to the open Agent Skills specification:

- **YAML frontmatter (portable fields only):**
  - `name` *(required)*: `1–64` chars, lowercase ASCII letters, digits, and single hyphens (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), identical to the parent directory name.
  - `description` *(required)*: Use a single line of 20–160 characters for the shared catalog, within the 1,024-character format limit. Front-load what the skill does and explicit trigger conditions ("Use when...") so truncated startup catalogs still match reliably.
  - `compatibility` / `metadata` *(optional)*: standard `agentskills.io` keys only.
- **Portable discovery:** Keep descriptions short for command discovery. Shared skills use relative links instead of runtime-specific `{baseDir}` substitutions.
- **Reserved and colliding names are forbidden:** Never name a skill `synced`, `ship`, `ship-local`, `steward`, `verify`, `plan`, `debug`, `review`, `doctor`, `simplify`, or include `claude` or `anthropic` in the name. Prefix ALL PLAYS skills with `allplays-`.
- **Portable body rules:**
  - Keep each `SKILL.md` concise (**≤ 500 lines**, target 80–250 lines). Move deep tables or examples into `references/` one level deep and link them directly from `SKILL.md`.
  - Do **not** use tool-proprietary body syntax (such as Claude Code's `!`shell`` dynamic command injection) in shared skills, because Codex, Muse Code, and Antigravity render it literally.
  - Never include raw secrets, credentials, tokens, or PII in any skill or reference file.
- **Recommended `SKILL.md` sections:**
  1. `## When to Use` (and explicit non-triggers)
  2. `## Hard Invariants` (non-negotiable safety/architecture rules)
  3. `## Step-by-Step Workflow`
  4. `## Required Validation` (exact npm/vitest/playwright commands)
  5. `## References` (relative links to `docs/` or `references/`)

## 5. Security, Hosting & CI Boundaries

- **Untrusted PR checkouts:** `AGENTS.md`, `CLAUDE.md`, `.agents/`, and `.claude/` are repository-controlled instructions. Never run agents in unrestricted auto-approve / `--yolo` mode on untrusted external fork PRs.
- **Public site isolation:**
  - `firebase.json` ignores `**/.*` and `**/*.md`.
  - `scripts/stage-pages-bundle.mjs` excludes dotfiles (except `.well-known`) and explicitly excludes `.agents`, `.claude`, and `.amazonq`.
- **CI lane classification:**
  - `scripts/classify-change-impact.mjs` keeps `AGENTS.md`, `.agents/**`, and `.claude/**` in the `full` lane for `pr-fast.yml` so `agent-guidance.test.js` and `agent-skills.test.js` always execute.
  - `.github/workflows/preview-smoke.yml` skips Playwright browser smoke when a PR touches only `.agents/`, `.claude/`, `.amazonq/`, `AGENTS.md`, `CLAUDE.md`, `docs/`, or `tests/unit/`.

## 6. Maintenance SOP

- **Adding a new post-mortem guardrail:** Add it to the matching skill in `.agents/skills/<name>/SKILL.md` and bind a contract assertion in the owning `tests/unit/*.test.js` suite. Do **not** add multi-paragraph checklists to root `AGENTS.md`.
- **Adding a new skill:**
  1. Create `.agents/skills/<allplays-slug>/SKILL.md` following Section 4.
  2. Create the relative symlink: `ln -s ../../.agents/skills/<allplays-slug> .claude/skills/<allplays-slug>`.
  3. Register it in the Skill Catalog table above and in root `AGENTS.md`.
  4. Run `npx vitest run tests/unit/agent-skills.test.js tests/unit/agent-guidance.test.js --reporter=verbose`.
- **Retiring or merging skills:** Keep total repository skills at or below ~15 so startup catalog metadata stays well below 5,000 characters across all four agents.
