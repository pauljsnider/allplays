---
name: allplays-cross-surface-change
description: Use when changing shared legacy and React data contracts, HTML, JS exports, adapters, DOM IDs, cache keys, escaping or cross-surface UI flows.
---

# ALL PLAYS Cross-Surface Legacy & React Changes

Many ALL PLAYS workflows run simultaneously in legacy static HTML (`*.html` + `js/`) and the React/Capacitor app (`apps/app/src/`). A contract change is incomplete if only one surface understands it.

## When to Use

- Changing a Firestore field, document shape, export signature, or helper in `js/db.js` (~11.2k lines) or `js/*.js`.
- Editing any compatibility adapter under `apps/app/src/lib/adapters/` (imported via Vite's `@legacy` alias).
- Editing high-churn shared surfaces (`edit-schedule.html`, `parent-dashboard.html`, `apps/app/src/lib/scheduleService.ts`, `ScheduleEventDetail.tsx`).
- Changing imported legacy assets covered by `scripts/check-critical-cache-bust.mjs`.

## Hard Invariants

1. **Search every producer and consumer before editing:** Grep root `*.html`, `js/`, `apps/app/src/lib/adapters/`, `apps/app/src/`, `functions/`, `firestore.rules`, `services/chatgpt-mcp/`, and `tests/` for the symbol, field, DOM ID, route, or config key.
2. **Adapters are compatibility boundaries, not a second truth:** Keep `apps/app/src/lib/adapters/` thin and typed; do not fork parallel business logic when a shared helper exists.
3. **Preserve critical legacy cache-bust query strings:** Update version query strings consistently when changing imported legacy modules enforced by `scripts/check-critical-cache-bust.mjs` and `tests/unit/admin-invite-signup-cache-busting.test.js`.
4. **No unescaped interpolation / stored XSS:** Escape dynamic HTML in legacy templates and preserve DOMPurify sanitization in React (`tests/unit/xss-no-unescaped-interpolation-guard.test.js`).
5. **Preserve error, logging, and UX states in React:** Use `apps/app/src/lib/logger.ts` (never raw `console.*` with PII/tokens), `AppServiceError` normalization where surrounding services use it, and explicit loading, empty, permission, offline, and retry states.
6. **Respect separate toolchains:** Never run Prettier/ESLint over root legacy files (legacy uses 4-space indentation, semicolons, browser ESM, kebab-case DOM IDs). Run formatting/linting strictly inside `apps/app/`.

## Step-by-Step Workflow

1. Inventory all legacy and React consumers of the changed contract.
2. Update the legacy producer/helper and its typed React adapter(s) in lockstep.
3. Add or update both a root Vitest contract/unit test (`tests/unit/`) and co-located React tests (`apps/app/src/**/*.test.ts(x)`).
4. Verify cache-bust consistency, app typecheck/lint/build, and focused browser smoke for changed user flows.

## Required Validation

```bash
# Cache-bust and XSS/contract guards
node scripts/check-critical-cache-bust.mjs
npx vitest run tests/unit/xss-no-unescaped-interpolation-guard.test.js tests/unit/admin-invite-signup-cache-busting.test.js --reporter=verbose

# Focused legacy + React unit tests
npx vitest run tests/unit/<affected-test>.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/lib/<affected-test>.test.ts --reporter=verbose

# App quality + build
npm --prefix apps/app run typecheck
npm --prefix apps/app run test:ci
npm run app:build
```

## Additional checks

Trace producers, adapters and consumers before sequencing changes. Ship cache keys with their semantic changes. Test popup, redirect fallback and completion, email, native and verification handoffs with the same validated next destination. For partial reads, retry bounded empty results, preserve the last complete state and surface retryable errors. Never cache partial nonempty data as complete. Cover recovery, repeated failure, true emptiness and later expansion in dashboard-team-load tests.

## References

- [Architecture](../../../docs/codebase/ARCHITECTURE.md)
- [Structure](../../../docs/codebase/STRUCTURE.md)
- [Conventions](../../../docs/codebase/CONVENTIONS.md)
- [Codebase Concerns](../../../docs/codebase/CONCERNS.md)
