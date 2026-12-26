---
name: allplays-verify-change
description: Use before committing, pushing or handing off a PR to select Vitest, emulator, Playwright, build, bundle-size and coverage checks for each changed surface.
---

# ALL PLAYS Change Verification Playbook

ALL PLAYS has no repository-wide numeric coverage threshold; green runs do not prove completeness unless you run the right surface-specific checks for what you changed.

## When to Use

- Before committing, pushing, or handing off any code, rules, Functions, mobile, or workflow change.
- When deciding the minimum credible local proof for a bug fix or feature PR.
- When diagnosing why `pr-fast.yml` or `pr-integration.yml` failed locally.

## Change-to-Test Selection Matrix

| What Changed | Minimum Required Local Validation |
| --- | --- |
| Legacy `*.html` or `js/` | Focused `tests/unit/*.test.js` + `node scripts/check-critical-cache-bust.mjs` + boot/interaction Playwright smoke if user-visible |
| React helper/component/route (`apps/app/src/`) | Co-located `apps/app/src/**/*.test.ts(x)` + `npm --prefix apps/app run typecheck` + `npm run app:build` + focused `tests/smoke/app-*.spec.js` for flow changes |
| Shared legacy/React contract | Tests for both producer and every active consumer (see `allplays-cross-surface-change`) |
| `firestore.rules`, `storage.rules`, indexes | Relevant emulator rule test + `npm run test:storage-rules:ci` + `npm run ci:firebase-rules` |
| `functions/` | `npm run test:functions:security-boundaries` + relevant `notifications` / `auth-email` / `team-email` / `test:diamond:ci` |
| `services/chatgpt-mcp/` | `tests/unit/chatgpt-mcp-*.test.js` + `tests/unit/app-production-artifact-guard.test.js` |
| Runtime config / App Check | Config resolver tests + `npm run app:build` + staged artifact/boot validation |
| Native plugin/config (`ios/`, `android/`, `capacitor.config.*`) | `npm run mobile:sync` + applicable `mobile:build:android` / `mobile:build:ios` |
| `.github/workflows/` or `scripts/` | YAML/shell syntax + referenced script tests + permissions/trust review |
| Agent instructions or skills (`AGENTS.md`, `.agents/`, `.claude/`) | `npx vitest run tests/unit/agent-skills.test.js tests/unit/agent-guidance.test.js tests/unit/agent-regression-guidance.test.js` |
| Persisted fields | Trace changed writes through adapters to the final saved data; mocks can hide defaults or overwrites. |
| Positive read fixtures | For current data, trace the real writer and seed required related records. Keep the assertions and test missing records separately; check supported legacy formats before treating an omission as invalid. |
| Reads of editable published data | Publish to A, save a draft for B without publishing, then republish. Before and after republishing, check draft, live and historical results separately with and without recipient filters. |
| Bounded lists | Verify a fully populated valid list saves at the limit and fails with one extra item. Use the emulator when rules enforce the limit. |
| Navigation tests | Wait for the exact destination route or a destination-only marker before checking text shared with the outgoing page. Keep both denial and destination assertions. |
| Any bug fix | A regression test that **fails before the fix** and **passes after** |

## Step-by-Step Verification Workflow

1. **Confirm clean install parity:** Use `npm ci` (root), `npm ci --prefix apps/app`, and `npm ci --prefix functions` when dependencies are missing or lockfiles changed.
2. **Run focused tests first** during iteration, then run the full applicable suite(s) before final commit. Confirm each new regression's name in the normal suite output (use verbose reporting if needed).
3. **Prefer fast `readFileSync` contract tests** for static HTML structure checks when a browser is unnecessary; use `assertPageBootsWithoutFatalErrors` and `tests/smoke/page-registry.js` for public legacy pages.
4. **Check curated coverage map** when adding or moving shipped HTML pages, React routes, or exported Functions (`npm run test:coverage-map`).
5. **Report exact commands and results** in the PR body and distinguish local producer validation from PaulBot landing completion.

## Core Verification Commands

```bash
# Root unit/contract tests
npm test

# Root unit + emulator-backed Firestore/Storage rules
npm run test:unit:ci

# React app typecheck, lint, tests, production build, and bundle-size gate
npm --prefix apps/app run typecheck
npm --prefix apps/app run lint
npm --prefix apps/app run test:ci
npm run app:build

# Focused examples
npx vitest run tests/unit/my-feature.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/lib/my-feature.test.ts --reporter=verbose
npm run test:smoke:team-fallback
npm run test:invitations:browser
npm run test:coverage-map
```

## References

- [Testing Patterns & CI Flow](../../../docs/codebase/TESTING.md)
- [Coding Conventions](../../../docs/codebase/CONVENTIONS.md)
- [Stack & Commands](../../../docs/codebase/STACK.md)
