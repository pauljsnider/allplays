---
name: playwright-smoke-and-visuals
description: Guides ALL PLAYS Playwright smoke specs, boot assertions, redacted failure diagnostics, emulator browser flows, visual baselines, and smoke fixtures.
metadata:
  surface: playwright-smoke
  owner: allplays
---

# Playwright Smoke, Visual Regression & Emulator Browser Flows

Use this skill whenever writing, debugging, or updating Playwright tests in `tests/smoke/`, visual baselines (`@visual`), emulator-backed browser suites, or production/parent-coverage smoke fixtures.

## Standards & Patterns

1. **Public legacy pages:** Register public legacy pages in `tests/smoke/page-registry.js` and assert clean boot via `assertPageBootsWithoutFatalErrors` (`tests/smoke/helpers/boot-path.js`). Prefer fast `readFileSync` contract tests in `tests/unit/` when no browser is required.
2. **Sanitized failure diagnostics (`withAppFailureDiagnostic`):**
   - Wrap authenticated app core flows with `withAppFailureDiagnostic` (`#4978`, `#4989`, `#5427`).
   - Uploaded `app-route-diagnostic.json` artifacts must stay strictly redacted (bounded failed-resource events, fixed service categories, allowlisted public assets only — never raw URLs, query strings, private IDs, credentials, cookies, auth headers, or payloads).
   - Keep Playwright traces off and strict flaky-failure policy intact; classify scoped third-party framing/reCAPTCHA storage diagnostics precisely (`#5182`, `#5216`, `#5220`).
3. **Readiness & cleanup discipline (`#5098`, `#5101`, `#5104`, `#5133`, `#5273`):**
   - Scope readiness assertions to concrete route content (not generic shell chrome) and give fixture-link assertions explicit budgets.
   - Ensure logout/session cleanup stops background listeners cleanly so protected smoke does not fail on post-logout permission errors.
4. **Deterministic `@visual` baselines:** Linux snapshots are canonical in CI (`playwright.smoke.config.js`, UTC timezone). Update snapshots via `scripts/update-visual-baselines-linux.sh` or `.github/workflows/update-visual-baselines.yml`, never with macOS-rendered PNGs.
5. **Emulator-backed browser suites:** Invitation and Resource Packet browser tests run against isolated Firebase emulators (`demo-allplays`, synthetic identities, never production accounts).

## Required Validation

```bash
# Focused Playwright smoke spec (defaults to http://127.0.0.1:4173; accepts SMOKE_BASE_URL / SMOKE_APP_BASE_URL)
npx playwright test tests/smoke/my-flow.spec.js --config=playwright.smoke.config.js --reporter=line

# Core regression & emulator browser suites
npm run test:smoke:team-fallback
npm run test:invitations:browser
npm run test:resource-packets:browser
```
