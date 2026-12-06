---
name: firebase-functions-backend
description: Guides Node 22 CommonJS Firebase Functions development, *-core.cjs decomposition, notifications, Resend emails, SSRF/rate limits, and deploy checks.
metadata:
  surface: firebase-functions
  owner: allplays
---

# Firebase Functions Backend (`functions/`)

Use this skill whenever implementing or modifying Cloud Functions, callable/HTTP endpoints, Firestore/Auth triggers, scheduled jobs, email/notification delivery, calendar feeds, Sports Connect sync, or `functions/*-core.cjs` modules. Also read `functions/AGENTS.md`.

## Architecture & Runtime Rules

- **Node 22 CommonJS only:** `functions/package.json` specifies `"engines": { "node": "22" }` and CommonJS (`index.js` + `*-core.cjs`). Never convert only part of the entry point to ESM or create an alternate Functions source tree.
- **Keep `functions/index.js` thin:** Place pure business logic, validation, idempotency, and formatting in focused `functions/*-core.cjs` modules so they are unit-testable in isolation without booting the entire monolith.
- **Diamond engine sync:** `functions/diamond-engine/` is compiled from TypeScript via `functions/tsconfig.diamond.json`. Never hand-edit compiled output; run `npm run build:diamond-engine` and `npm run check:diamond-engine`.

## Operational & Security Guardrails

1. **Auth, App Check & Verified Email:** Validate `context.auth`, team/player authorization (exact `(teamId, playerId)` pairs where applicable), and verified-email ownership (`functions/verified-email-policy.cjs`) on the server — never trust client-supplied totals, role flags, or payment references.
2. **SSRF, URLs & Throttling:** Validate external URLs against SSRF (`functions/test/ssrf.test.js`) and enforce per-resource/per-form rate limits (`functions/rate-limit.cjs`) across primary and fallback callables alike (`#4633`, `#4716`).
3. **Bounded Batching & Runtime Budgets:**
   - Batch Firebase Auth lookups for chat and media notifications (`#5056`).
   - Bound roster parent-invite fan-out (`#4601`).
   - Stop ordered reminder/cleanup loops before exhausting runtime budget (`#4944`) and paginate account-deletion scrubs (`#5025`).
4. **Idempotent Retries & Secret Hygiene:** Inspect existing retry semantics before adding retries to avoid duplicate Resend emails, Stripe sessions, or registration writes. Never log secrets, auth links, tokens, or full private documents.
5. **Partial-Deploy Awareness:** Production deploys reject exit-zero partial Functions deployments (`scripts/verify-firebase-functions-deploy-log.mjs`, `#5422`). Keep exported function names stable and clean.

## Required Validation

```bash
npm run test:functions:security-boundaries
# Run the targeted suite(s) matching your change:
npm run test:functions:notifications
npm run test:functions:auth-email
npm run test:functions:team-email
npm run test:resource-packets:emulators
```
