# Firebase Functions Instructions

These instructions add to the repository-root `AGENTS.md` for work under
`functions/`.

## Scope and Runtime

- Runtime: **Node 22 CommonJS** (`functions/package.json` `"engines": { "node": "22" }`). Do not convert only part of the deployed entry point to ESM.
- Active entry point: `functions/index.js` (configured by root `firebase.json`). Do not create an alternate Functions source tree.
- Decomposition pattern: put pure business logic, validation, and state transitions in focused `functions/*-core.cjs` modules and keep `functions/index.js` wrappers thin.
- Shared Diamond Scorebook engine: `functions/diamond-engine/` is compiled from TypeScript via `functions/tsconfig.diamond.json`. Never hand-edit compiled output; run `npm run build:diamond-engine` and verify `npm run check:diamond-engine` stays clean.

## Owning Skills (Load Before Editing)

- `firebase-functions-backend`: Node 22 CommonJS `*-core.cjs` decomposition, notifications, Resend emails, SSRF/rate limits, and deploy checks.
- `live-game-scoring-and-overlays`: Badge scoreboard controller, public team API score orientation, and compiled `functions/diamond-engine/`.
- `provider-backed-mutations`: Stripe checkout/refunds, Team Pass, registration/team fees, balance adjustments, Resend sends.
- `firebase-rules-and-rollouts`: Rules-to-Callable compatibility rollouts and security boundary changes.
- `auth-invites-and-identity-flows`: Auth email delivery, invite redemption, verified-email policy.
- `image-uploads-and-retirement`: Signer defaults writers, cleanup workers, tombstones, and media order reservations.
- `architecture-performance-and-realtime-state`: Batched Auth lookups, bounded fan-out, and runtime-budget cutoffs.

## Commands

```bash
npm ci --prefix functions
npm run test:functions:security-boundaries
npm run test:functions:notifications
npm run test:functions:auth-email
npm run test:functions:team-email
npm run check:diamond-engine
```

Focused single test:

```bash
PAYMENTS_ENABLED=true node --test functions/test/my-feature.test.cjs
```

## Security & Logging Hygiene

- Never log request credentials, Stripe/Resend secrets, auth links, tokens, passwords, or full private documents.
- Enforce caller authentication, App Check (where configured), verified-email ownership, SSRF URL validation, and rate limits server-side — never trust client-supplied totals, payment references, or role claims.
- Keep scheduled jobs and batch notifications idempotent with bounded execution budgets and batched Firebase Auth lookups.
