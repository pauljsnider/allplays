# Testing Patterns and CI Flow

## 1) Test Stack and Commands

- Primary unit/component framework: Vitest 4.1 with native assertions and
  `vi.fn()`/`vi.mock()`.
- Browser framework: Playwright 1.62 with Chromium.
- Rules integration: Firebase Firestore/Storage emulators using project
  `demo-allplays`.
- Function tests: Vitest and Node's built-in test runner, depending on suite.
- App DOM setup: jsdom and Testing Library through
  `apps/app/src/setupTests.ts`.

```bash
# Root legacy/static/cross-surface unit tests
npm test

# Root tests plus emulator-backed security suites
npm run test:unit:ci

# React app co-located unit/component tests
npm --prefix apps/app run test:ci

# Focused examples
npx vitest run tests/unit/my-feature.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/lib/my-feature.test.ts --reporter=verbose

# Browser suites
npm run test:invitations:browser
npm run test:smoke
npm run test:smoke:team-fallback
npm run test:smoke:visual

# Coverage/quality signals
npm --prefix apps/app run test:coverage
npm run test:coverage-map
```

## 2) Test Layout

- `tests/unit/`: legacy module tests, HTML/file contracts, cross-surface
  contracts, deploy scripts, Firebase rules, and operational helpers.
- `apps/app/src/**/*.test.ts(x)`: React services, adapters, helpers, components,
  routes, startup, and app shell behavior.
- `functions/test/`: Function core behavior, notification, email, payment,
  calendar, and integration-boundary tests.
- `tests/smoke/*.spec.js`: legacy/app boot, authenticated workflows, visual
  fixtures, candidate/production checks, and targeted regressions.
- `tests/smoke/page-registry.js`: public legacy page inventory.
- `tests/smoke/helpers/boot-path.js`: standard fatal-error boot assertion.
- `playwright.smoke.config.js`: base URL, UTC timezone, deterministic visual
  settings, Chromium project, and limited retry quarantine.
- `vitest.config.ts`: root dependency aliases/worktree resolution and test scope.

Root file-contract tests should prefer `readFileSync` when no browser is needed.
App component/service tests use jsdom and module mocks. Rules tests start clean
emulators and must never target a real Firebase project.

`npm run test:invitations:browser` runs the two-user invitation flow in
Playwright against isolated Firebase emulators, covering invitation generation,
recipient signup, email verification, and acceptance with synthetic identities.
It requires Java and Playwright Chromium; it does not use production accounts
or deliver real email.

## 3) Test Scope Matrix

| Scope | Covered? | Typical target | Notes |
| --- | --- | --- | --- |
| Unit | Yes | Pure JS/TS logic, parsers, helpers, services | Root and app suites |
| Component | Yes | React screens, hooks, error/loading UI | Co-located under app `src` |
| Static contract | Yes | HTML structure, IDs, links, config/workflow files | Fast root Vitest without browser |
| Rules integration | Yes | Firestore/Storage authorization boundaries | Emulator-backed, Java 21 in CI |
| Functions integration/core | Yes | Email, notifications, payments, calendars | Mostly local core with mocked boundaries |
| Local E2E/smoke | Yes | Legacy and React boot/user flows | Playwright against staged/local servers |
| Visual regression | Yes | Deterministic legacy/app views | Linux snapshots and manual baseline workflow |
| Native compile | Yes | Android debug and iOS simulator | Path-filtered GitHub jobs |
| Production smoke | Yes | Candidate headers/auth and live `/app/`/legacy routes | Post-deploy and scheduled workflows |

## 4) Change-to-Test Matrix

| Change | Required reasoning and validation |
| --- | --- |
| Root HTML or legacy JS | Find shared consumers; focused root test; boot or interaction smoke if user-visible |
| React route/helper/component | Co-located app test; typecheck/build; focused smoke for flow changes |
| Legacy adapter/shared payload | Test both the legacy producer and every React/native consumer |
| Firestore/Storage rules | Relevant emulator test and `npm run ci:firebase-rules` |
| Functions | Owning Function test plus auth/team-email/notification suite when applicable |
| App runtime config/App Check | Resolver tests, production app build, staged artifact boot |
| Native plugin/config | App build, Capacitor sync, applicable native build |
| CI/deploy workflow | Parse/syntax check, referenced script tests, event/path/permissions/trust analysis |
| Bug fix | A focused failing-before/passing-after regression |

## 5) Pull Request CI Graph

### Fast and focused validation

The two PR code-head entrypoints are `pr-fast.yml` and `pr-integration.yml`.
Both handle opened, synchronize, reopened, and `ready_for_review` events.
Draft heads skip heavy jobs; ownership-label changes do not trigger CI.
`ci.yml` is manual only; the integration children are reusable/manual only and
must not regain competing pull-request or master-push triggers.

`pr-fast.yml` owns:

- `cache-bust-guard`: verifies selected legacy asset query-version updates.
- `unit-tests`: passes only when all three `unit-suites` do. They run side by
  side, and each installs the root, Functions, and app packages. `unit` validates
  optional performance evidence and runs root tests and
  notification/auth/team-email/security coverage. `rules` runs the Firestore and
  Storage rules tests. `flows` runs the Diamond gate, the resource packet
  emulators, and the browser flows; the isolated invitation browser flow has a
  ten-minute step timeout. The spec-only lane skips the suites, and `unit-tests`
  validates the specifications instead. This does not change branch protection
  or repository rulesets.
- `app-quality`: audits app production dependencies, typechecks, performs
  diff-aware lint, and runs app tests.

`pr-integration.yml` calls `regression-guards.yml` for:

- `firebase-rules-deploy-guard`: `npm run ci:firebase-rules`.
- `roster-chat-media-replay-smoke`: focused Playwright fallback regression.
- `classic-browser-rules-contract`: actual Classic page/database code against the
  full Firestore rules in a demo-only emulator. Runs for all code/rules changes;
  the required `preview-smoke` aggregate includes its result.

### Expensive path-filtered integration

`pr-integration.yml` also calls `mobile-build.yml`, which classifies changes. App, native, Capacitor, root manifest,
lockfile, or workflow changes run Android debug and iOS simulator jobs. The
stable aggregate job named `mobile-build` passes when native work is not
applicable and fails closed on classification or native failures.

The third `pr-integration.yml` child, `preview-smoke.yml`, classifies served-web impact. Backend, native, docs,
migration, root unit-test, and rule-only diffs may skip heavy work. Applicable
changes build/stage the root plus app, start static and app servers, and run
nonvisual and deterministic visual Playwright suites, in two halves side by side
(Playwright's `--shard`); both halves must pass. The stable aggregate job named
`preview-smoke` passes a valid not-applicable skip and fails closed on
inconsistent classification or smoke failure.

These aggregate names are the stable branch-protection signals. Check their
dependency jobs before treating a green skip as an executed native/browser run.

### Preview security split

An explicit `pr-preview.yml` dispatch supplies a ready same-repository PR
number and exact current head SHA to the reusable `deploy-preview.yml` builder.
The builder has empty permissions and creates an untrusted Hosting artifact
without Google credentials. Ordinary PR pushes and labels do not deploy previews.

`deploy-preview-trusted.yml` accepts only the completed successful `pr-preview`
manual dispatch through `workflow_run`, using trusted default-branch verifier
code. It requires successful exact-head `pr-integration` results and validates
the ready PR, artifact name/content, and exact current head; safely extracts content, creates
a trusted Firebase config, and creates a sanitized handoff. Only the deploy job
then obtains OIDC and writes the fixed `pr-N` preview channel. Reporting checks
that the head is still current.

Never check out or execute PR code in the OIDC job. Never replace this pair with
`pull_request_target`, loosen artifact validation, or let a stale head publish.

`app-github-pages.yml` is manual validation only; it builds and bundle-checks
the staged root plus app. Pages publication runs inside `deploy-prod.yml`,
serialized behind the exact-SHA Firebase release.

## 6) Landing and Exact-Head Interpretation

- Outside writers keep `external-claim` while developing and freeze the final
  exact SHA before ready-state handoff.
- PaulBot owns post-handoff current-head review, at most one landing-branch
  update, required checks, and merge.
- Obsolete-SHA checks may be canceled by workflow concurrency. This is normal;
  a canceled old run is not a current-head failure.
- A green check from an earlier SHA cannot satisfy review or remediation for a
  newer SHA.
- Amazon Q GitHub review does not automatically repeat after a push. Request
  `/q review` if the changed frozen head requires Q review.
- `external-claim` is controller metadata; applicable workflows deliberately
  do not listen for label changes. Handoff consumes the frozen head's existing
  results. If a current-head check is missing or canceled, confirm PaulBot
  narrowly woke or reran that check before waiting.

## 7) Post-Merge and Production CI

`deploy-prod.yml` runs on `master` push or manual dispatch:

1. Exact-head successful PR validation is verified for reuse, or root/rules/Functions tests and focused regression smoke run as a fallback.
   The `unit-tests` job runs its Diamond and unit suites and three parts of the rules suite side by side, and all five must pass. Each rules test file is in exactly one part (`RULES_SHARD`).
2. A credential-free job builds the app and exact-commit deploy handoff.
3. It detects rules, indexes, Storage, and backfill changes.
4. The protected deploy job validates the handoff before OIDC.
5. Changed Firestore rules/indexes deploy before application components and
   block later deploys on failure.
6. Hosting and Functions deploy with bounded transient retries; optional
   backfills run only under their explicit change/dispatch conditions.
7. Pages publication follows Firebase, then the complete exact-SHA release
   marker records success for all enabled components.

`post-deploy-smoke.yml` validates a successful exact-master deployment against
candidate and production routes. `scheduled-prod-smoke.yml` runs every 15
minutes. `critical-workflow-health.yml` and
`firestore-recovery-health.yml` run every six hours and reconcile durable
incident issues.

Manual workflows cover candidate-host deployment, signed mobile release, and
visual baseline generation.

Admin core smoke wraps sign-in through Home assertions with the existing
`withAppFailureDiagnostic` helper. On failure, the existing artifact upload
retains `app-route-diagnostic.json`: bounded failed-resource events, fixed service
categories, and allowlisted public asset metadata. It excludes raw URLs, query
strings, private IDs, credentials, cookies, auth headers, and request/response
bodies; unknown targets remain redacted. Traces stay off and strict flaky
failure policy is unchanged. Historical failures without artifacts cannot be
localized retroactively. The separate Classic Reset redesign remains deferred;
see [Classic rules contract limitations](../testing/classic-rules-contract.md).

## 8) Coverage and Quality Signals

- App coverage uses V8 through `npm --prefix apps/app run test:coverage`.
- No numeric global threshold is configured in the app or root test config.
- `tests/coverage/feature-coverage-map.json` is a curated feature map checked by
  `npm run test:coverage-map`; it is not a statement-level coverage percentage.
- The root suite is large, and Playwright/native jobs are expensive. Use focused
  tests during development, then the applicable full producer preflight.
- One deterministic auth visual path has a limited CI retry quarantine;
  otherwise smoke retries are intentionally minimal.

## 9) Failure Triage

1. Confirm the PR's current head SHA and the failing run's SHA.
2. Identify whether the failure is fast test, rule guard, app quality, path
   classifier, native child, stable aggregate, preview build, trusted deploy, or
   post-merge deploy/smoke.
3. Read the first real failing step and its uploaded artifact/log; do not rerun
   all workflows to hide a deterministic failure.
4. Treat npm/Gradle/SwiftPM retries as transient only when the final attempt
   shows transport/dependency symptoms rather than compile/test errors.
5. Reclaim with `external-claim` before writing a fix. Push a new commit, rerun
   focused validation, and hand off the new exact head once.

## 10) Evidence

- `package.json`
- `vitest.config.ts`
- `apps/app/vite.config.ts`
- `apps/app/src/setupTests.ts`
- `playwright.smoke.config.js`
- `tests/smoke/page-registry.js`
- `.github/workflows/pr-fast.yml`
- `.github/workflows/pr-integration.yml`
- `.github/workflows/pr-preview.yml`
- `.github/workflows/ci.yml`
- `.github/workflows/regression-guards.yml`
- `.github/workflows/mobile-build.yml`
- `.github/workflows/preview-smoke.yml`
- `.github/workflows/deploy-preview.yml`
- `.github/workflows/deploy-preview-trusted.yml`
- `.github/workflows/deploy-prod.yml`
- `docs/landing-process.md`

### Dormant Classic Watch evidence

Run the browser contract with the vendored SDK, a fresh demo emulator, and Chromium:

```bash
npx firebase emulators:exec --config firebase.game-day-emulator.json --only auth,firestore \
  --project demo-allplays-watch-evidence \
  'npx playwright test --config playwright.watch-evidence.config.js --reporter=line'
```

The loopback-only browser server streams Firestore calls to that emulator. The harness supplies only local Firebase initialization and callable fixtures; the evidence, history, feed and database modules are the shipping modules.
