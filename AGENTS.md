# ALL PLAYS Repository Instructions

This file is the canonical shared instruction set for coding agents across
**OpenAI Codex**, **OpenClaw**, **Claude Code**, **Meta Muse Code**, and
**Google Antigravity**. `CLAUDE.md` imports it, Amazon Q adds reviewer-only
rules in `.amazonq/rules/allplays.md`, and narrower `AGENTS.md` files add
directory specifics. Architecture and CI evidence live in `docs/codebase/`.

## Product and Architecture

ALL PLAYS is a sports team-management and live-stat-tracking product with four
active runtime surfaces:

- Root `*.html`, `js/`, `css/`, and `img/`: the legacy static web product.
- `apps/app/`: the React/TypeScript app, hosted at `/app/` and packaged for iOS
  and Android through Capacitor.
- `functions/`: deployed Firebase Functions on Node 22 (CommonJS).
- `services/chatgpt-mcp/`: a user-credentialed Node 22 MCP service providing
  rules-enforced read tools plus 46 durable write-review workflows confirmed in
  the signed-in app (`McpActionReview.tsx`).

The main Firebase project, `game-flow-c6311`, owns Auth, Firestore, Functions,
and Hosting. `game-flow-img` is an optional legacy secondary image bucket.
Firestore and Storage rules are authorization boundaries, not optional
client-side validation.

Read the relevant reference before a broad change:

- `docs/codebase/STACK.md`: runtimes, dependencies, commands, and config.
- `docs/codebase/STRUCTURE.md`: source boundaries and active entry points.
- `docs/codebase/ARCHITECTURE.md`: data flow and module responsibilities.
- `docs/codebase/CONVENTIONS.md`: code, errors, logging, and test conventions.
- `docs/codebase/INTEGRATIONS.md`: Firebase, Stripe, Resend, MCP, native, and CI.
- `docs/codebase/TESTING.md`: local test matrix and the complete CI/deploy graph.
- `docs/codebase/CONCERNS.md`: fragile areas and known architecture risks.
- `docs/landing-process.md`: external ownership and PaulBot landing handoff.

Nested surface guidance: also read `apps/app/AGENTS.md`, `functions/AGENTS.md`,
and `services/chatgpt-mcp/AGENTS.md` when editing those trees.

## On-Demand Skills & High-Risk Triggers

Detailed domain playbooks live once in `.agents/skills/<name>/SKILL.md` (with
per-skill relative symlinks in `.claude/skills/` for Claude Code). Load the
owning skill **before editing** whenever a task touches its domain:

| Skill | Load before touching | Non-negotiable invariant |
| --- | --- | --- |
| `allplays-verify` | Before committing or completing any change | Run the minimum focused validation matrix for touched paths and report exact results. |
| `ux-design-and-mobile-usability` | UI screens, forms, modals, filters, search, responsive CSS, mobile UX | No premature empty/LIVE flashes while loading; ban `window.confirm` (use `Modal.tsx`); keep Tailwind v4 resets in `@layer base`, 16px `<768px` inputs, and 44px targets. |
| `cross-surface-parity` | Shared fields, routes, DOM IDs, `@legacy` adapters, native/web handoffs, Help workflows | Search all legacy, React, native, Functions, rules, and MCP consumers; preserve native `.ics`/deep-link handoffs, XSS escaping, and cache-bust query strings. |
| `architecture-performance-and-realtime-state` | `onSnapshot` listeners, page loaders, caching, batching, or high-churn monoliths | Defer optional AI/telemetry off startup; tear down listeners on logout/disable; key retained state to `auth.user?.uid`; bound queries and concurrency. |
| `auth-invites-and-identity-flows` | Sign-in, signup, email verification, invitations, code boxes, household access | Align all 5 auth/invite entry paths; verify email mismatch before verification; refresh native auth state; keep auto-linked parent contacts private. |
| `live-game-scoring-and-overlays` | Live trackers, Diamond engine, badge controller, match reports, wrap-up, overlays | Verify away-game `scoreOrientation` across all 7 surfaces; stop clock on Final; never overwrite coach AI drafts; keep `check:diamond-engine` clean. |
| `firebase-functions-backend` | `functions/index.js`, `*-core.cjs`, emails, notifications, triggers, scheduled jobs | Keep Node 22 CommonJS; decompose pure logic into `*-core.cjs`; enforce server auth, SSRF, throttling, and bounded fan-out. |
| `capacitor-mobile-and-stores` | `capacitor.config.json`, `ios/`, `android/`, native plugins, voice notes, `store/` | Keep native shells thin; preserve Vite `base: './'`; never embed prod debug App Check tokens; run `mobile:sync`. |
| `chatgpt-mcp-service` | `services/chatgpt-mcp/`, OAuth broker, `writeCatalog.json`, `McpActionReview.tsx` | Keep app reads user-credentialed; isolate OAuth grant store; confirm all 46 write actions in-app. |
| `playwright-smoke-and-visuals` | `tests/smoke/`, `@visual` baselines, emulator browser suites, smoke fixtures | Use `page-registry.js` and redacted `withAppFailureDiagnostic`; update `@visual` snapshots on Linux only. |
| `ci-cd-and-trust-boundaries` | `.github/workflows/`, `scripts/stage-pages-bundle.mjs`, `scripts/verify-*.mjs` | Preserve untrusted/trusted preview split, SHA-pinned actions, exact-SHA release evidence, and staging excludes. |
| `firebase-rules-and-rollouts` | `firestore.rules`, `storage.rules`, rule scripts, Rules-to-Callable migrations | Add allow/deny emulator tests; never remove client writes without a Capacitor-gated compatibility rollout and fail-closed live classification. |
| `image-uploads-and-retirement` | Any image/media/certificate/signature upload, path builder, order reservation, or cleanup worker | Preserve `{ url, path }` everywhere; validate before owner create and write before upload; use crypto random tokens; never delete referenced or unproven objects. |
| `provider-backed-mutations` | Stripe checkout/refunds, Team Pass, registration/team fees, balance adjustments, Resend sends | Reserve ownership durably in server-private docs; never share payer-bound URLs; reconcile timeouts and `false` writes via authoritative re-read. |
| `sensitive-state-migrations` | Relocating secrets/bearer URLs/PII from schemas or editing `_migration/` scripts | Inventory every flat, nested-object, and array-entry alias from reader sanitizers; deploy producers/webhooks before running idempotent backfills. |

Shared skills must stay portable across all five agents (strict `agentskills.io`
frontmatter, single-line `description` ≤ 160 chars, no agent-only syntax).

## Source Ownership

- Put legacy shared behavior in small ES modules under `js/`; reuse `js/utils.js`
  and existing Firebase helpers instead of copying page-local implementations.
- Put React routes in `apps/app/src/pages`, reusable UI in `components`, and
  business/data behavior in `apps/app/src/lib`.
- Keep web, iOS, and Android feature behavior shared. Native shells in `ios/`
  and `android/` should contain only platform configuration or thin adapters.
- Treat adapters in `apps/app/src/lib/adapters` as the compatibility boundary
  to legacy code. Search both the adapter and its legacy consumer before
  changing a shared payload or return type.
- Put deployed backend changes in `functions/`, whose active entry point is
  `functions/index.js` (with pure logic in `*-core.cjs`). Do not create an
  alternate Functions source tree.
- Put ChatGPT MCP work in `services/chatgpt-mcp/`. Application data access must
  remain user-credentialed and rules-enforced; the service identity is only for
  the isolated OAuth grant store.
- `_migration/` scripts are one-off privileged operations. Never run one against
  a real project without explicit authorization and a verified project target.
- `docs/pr-notes/runs/` is generated historical evidence. Do not scan or edit it
  unless the task specifically concerns a recorded automation run.

## Runtime and Package Manager

- Use Node 22 and npm 10+ for the root, React app, Functions, and MCP service.
- npm and `package-lock.json` are canonical in CI. Use `npm ci` for clean
  installs and `npm --prefix <directory> ...` for nested packages.
- Do not introduce a pnpm/Yarn lockfile or package-manager workspace.
  Dependency changes must update the applicable `package.json` and
  `package-lock.json` together.
- Do not hand-edit generated bundles, `node_modules`, Capacitor generated files,
  Playwright output, or `apps/app/bundle-visualizer.html`.

## Development Commands

```bash
# Install the same package sets CI uses
npm ci
npm ci --prefix apps/app
npm ci --prefix functions

# Legacy site and React app
python3 -m http.server 8000
npm run app:dev
npm run app:build

# Root unit/rules, Functions, Diamond, and React app tests
npm test
npm run test:unit:ci
npm --prefix apps/app run test:ci
npm run test:functions:security-boundaries
npm run test:diamond:pr
npm run test:invitations:browser
npm run test:resource-packets:emulators

# Focused examples
npx vitest run tests/unit/my-feature.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/lib/my-feature.test.ts --reporter=verbose
npm run test:smoke:team-fallback

# Native validation
npm run mobile:sync
npm run mobile:build:android
npm run mobile:build:ios
```

The legacy server defaults to `http://localhost:8000`; the app dev server uses
`http://localhost:5174`. Playwright defaults to a staged server at
`http://127.0.0.1:4173` and accepts `SMOKE_BASE_URL` and
`SMOKE_APP_BASE_URL` overrides.

## Change and Test Contract

Before editing, search producers, consumers, tests, rules, and deploy scripts
for the symbol, field, DOM ID, route, or config key being changed. This repo has
legacy and React implementations of many workflows; a change is incomplete if
only one active consumer understands the new contract.

| Change | Minimum focused validation |
| --- | --- |
| Legacy JS or static HTML | Root Vitest regression; smoke test for changed interaction or boot path |
| React helper/component/route | Co-located `apps/app/src/**/*.test.ts(x)`, app typecheck/build, focused app smoke for a user flow |
| Shared legacy/React contract | Tests for both producer and all active consumers |
| Firestore/Storage rules | Relevant emulator-backed rule test plus `npm run ci:firebase-rules` |
| Firebase Functions | Relevant `functions/test` suite; run auth, team-email, or notification command when touched |
| Diamond Scorebook engine | `npm run build:diamond-engine` and `npm run test:diamond:pr` |
| Runtime config/App Check | Config resolver tests, app build, and staged artifact/boot validation |
| Native plugin/config | App build, `npx cap sync`, and applicable native debug build |
| GitHub workflow/deploy script | YAML/shell syntax, referenced script tests, permissions/trust review, and exact path-filter behavior |
| Bug fix | A regression test that fails before the fix and passes after |

Use `readFileSync` contract tests for static pages when a browser is unnecessary.
Use `assertPageBootsWithoutFatalErrors` and the registry in
`tests/smoke/page-registry.js` for public legacy pages. Keep manual evidence in
the PR body when an interaction is not automated.

There is no repository-wide numeric coverage threshold. Do not claim coverage
completeness from a green run; use `npm run test:coverage-map` to check the
curated feature map and add focused regressions for changed behavior.

## Coding Conventions

- Legacy HTML/JS uses four-space indentation, semicolons, ES module imports,
  `camelCase` functions/variables, and DOM IDs aligned with field names.
- React/TypeScript follows `apps/app/.prettierrc.json`, strict TypeScript, and
  `apps/app/eslint.config.js`. Run the nested formatter/linter; there is no
  root-wide formatter that may rewrite the legacy site safely.
- Reuse `apps/app/src/lib/logger.ts` for app logging. It redacts tokens, keys,
  passwords, cookies, and email addresses. Never add raw credentials or
  personally identifiable data to logs, test artifacts, or PR comments.
- Normalize app service failures with `AppServiceError` helpers where the
  surrounding service already uses them; preserve user-safe messages and error
  causes for telemetry.
- Preserve critical legacy cache-bust query strings when changing imported
  assets; `scripts/check-critical-cache-bust.mjs` enforces selected updates.
- Prefer small, focused functions and PRs. Pull requests should normally stay
  below 500 changed lines and 20 files; explain or split larger changes.

## CI Flow

The two PR code-head entrypoints are `pr-fast.yml` and `pr-integration.yml`.
They handle opened, synchronize, reopened, and `ready_for_review` events; draft
heads skip heavy jobs. Ownership labels do not restart CI.

1. `pr-fast.yml` owns `cache-bust-guard`, `unit-tests`, and `app-quality`:
   root/rules/Functions tests, app audit, typecheck, diff-aware lint, and app tests.
2. `pr-integration.yml` calls `regression-guards.yml`, `mobile-build.yml`, and
   `preview-smoke.yml` for focused regression, native builds, and staged web/app
   smoke. It preserves the stable `mobile-build` and `preview-smoke` contexts.
3. Those called workflows are reusable/manual only. `ci.yml` is manual only.
   Do not restore competing pull-request or master-push triggers in them.
4. An explicit `pr-preview.yml` dispatch binds a ready same-repository PR to its
   exact head and calls the untrusted `deploy-preview.yml` builder.
   `deploy-preview-trusted.yml` verifies the dispatch, PR, and artifact from
   default-branch code before OIDC after that head has
   passed `pr-integration`. Normal PR pushes and labels must not deploy Firebase
   preview channels.
5. `app-github-pages.yml` is manual validation only. Pages publication is
   serialized inside `deploy-prod.yml` behind the exact-SHA Firebase release.

After merge, `deploy-prod.yml` verifies reusable exact-head PR validation or
runs fallback checks, builds a commit-bound artifact, and obtains production
credentials only in the protected deploy job. Changed rules/indexes precede
application components and fail closed. Firebase and Pages must succeed before
the complete exact-SHA release marker is recorded.
`post-deploy-smoke.yml`, `scheduled-prod-smoke.yml`,
`critical-workflow-health.yml`, and `firestore-recovery-health.yml` monitor the
result.

Do not merge the untrusted `deploy-preview.yml` builder with the default-branch
`deploy-preview-trusted.yml` OIDC workflow, add OIDC or secrets to PR-code jobs,
execute downloaded artifact code in a privileged job, loosen exact-SHA checks,
or replace SHA-pinned third-party actions with mutable tags. These are security
boundaries, not workflow ceremony.

Canceled runs on an obsolete SHA are expected. Always bind review, checks, and
remediation to the current PR head. A green result for an older commit is not
evidence for a newer one.

## External Ownership and PaulBot Handoff

PaulBot is the landing controller; coding sessions are producers.
Treat “ready for review” as the controller handoff event.
Landing latency starts at the latest ready exact head, not when an early draft
was opened.

1. Add `external-claim` to both the issue and PR before an outside human, Codex,
   OpenClaw, Claude, Muse, Antigravity, or Q session starts writing.
2. Keep the PR draft and keep `external-claim` while commits or review fixes are
   still being produced.
3. Before handoff, make the worktree clean, run focused validation, finish the
   PR title/body/evidence, push the final commit, and verify the exact remote
   head SHA.
4. Mark ready and remove `external-claim` only when that exact head is frozen.
   This is the controller handoff and the start of landing latency.
5. After handoff, do not push, amend, force-push, rebase, merge, toggle
   auto-merge, or launch a competing remediation session. PaulBot owns review,
   branch update, required checks, and merge.
6. Before handoff, the current producer may restore `external-claim` when code
   must change, then make a new commit, rerun focused validation, and perform a
   new exact-head handoff. After handoff, an external coding session must not
   restore the label or reclaim remediation merely because PaulBot found an
   issue. Only an explicit operator-requested ownership transfer may return the
   PR to an external producer; otherwise PaulBot remains the sole writer.

`external-claim` is controller ownership metadata, not a CI trigger. PR
workflows run on code-head lifecycle events and must not restart or cancel for
label churn. At handoff PaulBot consumes the frozen exact head's existing
results; if applicable current-head checks are missing or canceled, the
controller narrowly wakes or reruns them.

Amazon Q review is also commit-specific. A subsequent push does not
automatically repeat Q's GitHub review; request `/q review` on the new frozen
head when Q is part of the landing policy.

## Commit, PR, and Security Requirements

- Use short, imperative, sentence-case commits. Do not amend a handed-off head.
- PR bodies need a change/why summary, tests actually run, affected pages or
  routes, manual steps, and screenshots/clips for visible UI changes.
- Report draft age separately from landing age; do not describe draft
  development time as merge-controller latency.
- Never commit service-account keys, private API keys, Stripe/Resend secrets,
  OAuth encryption keys, signing certificates, provisioning profiles, or
  keystores. Public Firebase client config is expected.
- Never commit `.agents/memory/` or personal agent memory files, and avoid
  training-enabled agent tiers (such as Meta Muse Code's Contributor tier) when
  handling private or sensitive operational data.
- Never bypass `isAdmin`, team ownership/admin, parent, verified-email,
  entitlement, or App Check policy in client code.
- Use the root `firebase.json`, `firestore.rules`, `firestore.indexes.json`, and
  `storage.rules` as the only deployment configuration.
- Direct production deploys, migrations, issue/PR mutations, ready-state
  changes, and merges require the explicit workflow or ownership authorization
  described above.

<!-- END OF AGENTS.md -->
