# Firebase Functions Instructions

These instructions add to the repository-root `AGENTS.md` for work under `functions/`.

## Scope and Runtime

- Active deployed entry point: `functions/index.js` (CommonJS on Node 22 per `functions/package.json` and `firebase.json`). Do not create an alternate Functions source tree or partially convert `functions/index.js` to ESM.
- `functions/index.js` is very large (~22.9k lines). Extract new or modified business logic into focused, unit-testable `*-core.cjs` modules alongside `functions/index.js` while preserving exported function names.
- Never log request credentials, Stripe/Resend/Sports Connect secrets, auth headers, email/password payloads, or full private documents.
- Preserve server-side enforcement of `isAdmin`, team owner/admin, parent, verified-email policy, entitlement checks, and App Check.

## Commands

```bash
npm ci --prefix functions
npm run test:functions:security-boundaries
npm run test:functions:notifications
npm run test:functions:auth-email
npm run test:functions:team-email
npm run test:diamond:ci
```

## Key Skills

Load the relevant skill from `.agents/skills/` (or `.claude/skills/`) before broad edits:

- `allplays-functions-backend`: CommonJS extraction, Diamond engine sync, targeted test commands.
- `allplays-provider-mutations`: Stripe, Resend, and external provider-backed durable reservation & idempotency rules.
- `allplays-image-uploads`: Certificate defaults writer, signer ownership verification, and cleanup tombstone worker rules.
- `allplays-rules-rollout`: Callable-first compatibility rollouts when moving client writes behind Functions.
