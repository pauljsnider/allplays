---
name: allplays-verify
description: Maps changed ALL PLAYS files in git diff to the exact minimum focused validation commands and produces a clean verification summary.
metadata:
  surface: verification
  owner: allplays
---

# ALL PLAYS Focused Verification Matrix

Use this skill before committing or reporting completion on any change. Inspect `git status` and `git diff --name-only`, run every matching validation row below, and report the exact commands and results.

## 1. Change-to-Validation Matrix

| Touched Paths | Minimum Required Validation |
| --- | --- |
| Root `*.html` or `js/*.js` | Focused root Vitest (`npx vitest run tests/unit/<feature>.test.js`), `node scripts/check-critical-cache-bust.mjs`, plus relevant `tests/smoke/*.spec.js` for user-visible changes |
| `apps/app/src/**` | `npm --prefix apps/app run typecheck`, `npm --prefix apps/app run lint` (or diff-aware `node scripts/lint-app-ci.mjs`), `npm --prefix apps/app run format:check`, co-located `vitest run`, `npm run app:build` (includes `app:check-bundle-size`) |
| `apps/app/src/lib/adapters/**` or shared legacy/React contracts | Tests for **both** legacy producer (`tests/unit/`) and React adapter/consumers (`apps/app/src/`) + `npm run app:build` |
| `firestore.rules`, `storage.rules`, `firestore.indexes.json` | Focused emulator rule test + `npm run test:storage-rules:ci` + `npm run ci:firebase-rules` |
| `functions/**` | `npm run test:functions:security-boundaries` plus applicable suite: `test:functions:notifications`, `test:functions:auth-email`, `test:functions:team-email` |
| `apps/app/src/lib/diamondScorebook/**` or `functions/diamond-engine/**` | `npm run build:diamond-engine` and `npm run test:diamond:pr` (`check:diamond-engine` must show zero git diff) |
| `services/chatgpt-mcp/**` or `McpActionReview.tsx` | `npx vitest run tests/unit/*mcp*.test.js` + `npm --prefix apps/app exec -- vitest run src/pages/McpActionReview.test.tsx` |
| `capacitor.config.json`, `ios/**`, `android/**` | `npm run app:build:native`, `npm run mobile:sync`, and applicable `mobile:build:android` / `mobile:build:ios` |
| `workflow-*.html`, `workflow-manifest.json` | `npm run app:build-help-index` + `npx vitest run tests/unit/workflow-manifest.test.js` |
| `.github/workflows/**` or `scripts/**` | YAML/syntax parse check, owning `tests/unit/*workflow*.test.js` / script tests, permissions and trust-boundary audit |
| `AGENTS.md`, `CLAUDE.md`, `.agents/**`, `.claude/**` | `npx vitest run tests/unit/agent-guidance.test.js tests/unit/agent-regression-guidance.test.js tests/unit/agent-skills-contract.test.js` |

## 2. Quality & Coverage Discipline

- **Bug fixes:** Write or verify a focused regression test that fails before the fix and passes after.
- **No false coverage claims:** ALL PLAYS has no repository-wide numeric coverage gate. Never claim full coverage from a green run; check `npm run test:coverage-map` when touching curated product workflows.
- **Keep generated files out of diffs:** Never commit changes to `apps/app/bundle-visualizer.html`, `test-results/`, `node_modules/`, or Capacitor generated output.

## 3. Verification Report Template

Before finishing, include:
1. Exact commands run and pass/fail/skip counts.
2. Affected pages, routes, functions, or rules.
3. Any manual verification or visual evidence needed for UI/mobile changes.
