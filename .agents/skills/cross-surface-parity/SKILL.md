---
name: cross-surface-parity
description: Prevents legacy web, React web, iOS, Android, Functions, rules, and MCP contract drift whenever changing shared data fields, routes, or UI flows.
metadata:
  surface: cross-surface
  owner: allplays
---

# Cross-Surface Parity (Legacy Web, React Web, Native & Backend)

ALL PLAYS serves the same Firestore data and workflows across **87 root `*.html` pages + 230 `js/*.js` modules**, **`apps/app/` (React web + Capacitor iOS/Android)**, **`functions/`**, **`firestore.rules` / `storage.rules`**, and **`services/chatgpt-mcp/`**. A change is incomplete if only one active consumer understands the new contract.

## Mandatory Producer-to-Consumer Audit

Before editing any shared field, collection, route, DOM ID, role flag, or helper export:

1. **Search every active surface** for the symbol, field name, route, or DOM ID:
   - Legacy HTML & JS (`*.html`, `js/`)
   - React services & `@legacy` adapters (`apps/app/src/lib/`, `apps/app/src/lib/adapters/`)
   - React routes & components (`apps/app/src/pages/`, `apps/app/src/components/`)
   - Cloud Functions & cores (`functions/index.js`, `functions/*-core.cjs`)
   - Security rules (`firestore.rules`, `storage.rules`)
   - ChatGPT MCP read whitelists & write catalog (`services/chatgpt-mcp/src/`)
2. **Preserve native vs. web handoffs:** Never ship web-only file downloads (e.g., `.ics` export) or `window.open` assumptions in React code that also runs inside Capacitor (`#1836`, `#1890`, `#4377`). Route deep links and push taps to the exact section or conversation (`#1803`, `#1847`, `#1932`).
3. **Preserve legacy safety & cache-bust contracts:** Escape all dynamic data/IDs in legacy HTML templates (`#4999`) and bump critical cache-bust query strings when editing imported legacy modules (`scripts/check-critical-cache-bust.mjs`).
4. **Keep Help Center & docs in sync:** When changing help workflows (`workflow-*.html`, `workflow-manifest.json`), rebuild the app help index with `npm run app:build-help-index` and preserve team/role context across Help back-navigation (`#5131`, `#5378`).

## Detailed Checklist

Read [the cross-surface parity checklist](references/surface-parity-checklist.md) for the exact adapter, logging, error-handling, and cache-bust verification steps.

## Required Validation

```bash
# Verify critical legacy cache-bust query strings
node scripts/check-critical-cache-bust.mjs

# Run both legacy/static contract tests and React adapter/consumer tests
npx vitest run tests/unit/my-contract.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/lib/adapters/myAdapter.test.ts --reporter=verbose
npm run app:build
```
