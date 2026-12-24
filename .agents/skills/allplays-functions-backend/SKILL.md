---
name: allplays-functions-backend
description: Use when editing Firebase Functions, callables, HTTP endpoints, Firestore or Auth triggers, notifications, scheduled jobs or Diamond scoring logic.
---

# ALL PLAYS Firebase Functions Backend

`functions/index.js` is the sole deployed Firebase Functions entry point (~22.9k lines, CommonJS on Node 22). Keep changes modular, testable, and free of cold-start or credential regressions.

## When to Use

- Adding or changing any callable, HTTP handler, Firestore/Auth trigger, or scheduled function under `functions/`.
- Touching notification, auth-email, team-email, calendar, Sports Connect, or Diamond scorebook backend logic.
- Pair with `allplays-provider-mutations` for Stripe/Resend/external mutations, `allplays-image-uploads` for certificate/storage cleanup workers, and `allplays-rules-rollout` for callable-first rules migrations.

## Hard Invariants

1. **Single Functions source tree:** Never create an alternate Functions directory. `functions/index.js` (per root `firebase.json` and `functions/package.json`) is the only deployed entry point.
2. **Stay CommonJS:** Do not partially convert `functions/index.js` to ESM. Place extracted testable logic in focused `functions/*-core.cjs` modules while preserving exported function names.
3. **Server-side authorization always:** Enforce `isAdmin`, team owner/admin, parent linkage, verified-email policy (`functions/verified-email-policy.cjs`), entitlement checks, and App Check on the server. Never trust client-supplied role flags.
4. **No secret or PII logging:** Never log credentials, Stripe/Resend/Sports Connect keys, auth headers, email/password inputs, or full private Firestore documents.
5. **Inspect existing retries before adding new ones:** External call retry policies are not uniform across `functions/index.js`; verify idempotency first so retries cannot duplicate email, payment, or registration side effects.
6. **Diamond scorebook engine parity:** When touching Diamond scorebook TypeScript sources compiled into `functions/diamond-engine`, rebuild and verify zero git drift with `npm run check:diamond-engine`.

## Step-by-Step Workflow

1. Identify the owning exported function in `functions/index.js` and any existing `*-core.cjs` helper.
2. Extract pure validation, state-transition, or formatting logic into a `*-core.cjs` module when modifying non-trivial behavior so it can be tested directly under `functions/test/`.
3. Verify authorization, verified-email, entitlement, and input validation before performing Firestore Admin SDK writes or external calls.
4. Run the targeted `functions/test/` suite(s) plus any cross-surface root contract tests.

## Required Validation

```bash
# Core Functions test suite
npm run test:functions:security-boundaries

# Domain-specific suites (run all applicable)
npm run test:functions:notifications
npm run test:functions:auth-email
npm run test:functions:team-email

# Required when touching Diamond scorebook logic
npm run test:diamond:ci
```

## Additional checks

A canonical ownerId takes precedence over email aliases. Reject conflicting legacy aliases and stale profile fallbacks when the authoritative Auth email is absent. Commit reciprocal grants and stable UID bindings together in one server transaction. Validate UID type before coercion, preserve supported punctuation, and test response loss, rollback and later Auth email changes.

## References

- [Functions Instructions](../../../functions/AGENTS.md)
- [External Integrations](../../../docs/codebase/INTEGRATIONS.md)
- [Testing & CI Flow](../../../docs/codebase/TESTING.md)
- [Notifications Verification](../../../docs/notifications-verification.md)
