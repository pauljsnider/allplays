---
name: provider-backed-mutations
description: Enforces durable ownership reservation, idempotency, private session state, and reconciliation for Stripe, fees, Resend, and external API writes.
metadata:
  surface: backend-integrations
  owner: allplays
---

# Provider-Backed Mutations (Stripe, Fees, Email & External APIs)

Use this skill whenever implementing or modifying Stripe checkout/refunds, Team Pass entitlements, registration or team fees, fee balance adjustments, Resend transactional sends, or any external side-effecting provider mutation.

## Non-Negotiable Architecture

1. **Reserve ownership durably before the external call:** Write a server-private reservation scoped to the shared external effect (e.g., team/season entitlement serializing every authorized purchaser, not only repeated calls by one user).
2. **Keep active attempt state strictly server-private:** Store exact provider request parameters, idempotency keys, payer identity, customer data, authorization tokens, capability hashes, checkout URLs, and provider session IDs only in server-private documents for the full attempt lifecycle (in-progress and successful).
3. **Never expose bearer/session fields on readable records:** Parent/member/manager-readable documents may hold generic status plus opaque reservation state only. Clients must call the server to resolve the current principal's checkout rather than navigating a stored record URL.
4. **Never share payer-bound URLs across principals:** An operator or manager must never create a payer-bound provider session and then copy/share that URL for a family or other principal. Share a non-bearer sign-in deep link so the recipient creates/resolves checkout under their own identity, or use a recipient-specific server capability that cannot inherit the operator's identity.
5. **Reconcile every ambiguous persistence outcome:** A Firestore transaction timeout/error or a persistence helper returning `false` is NOT definitive absence — re-read authoritative state before expiring a session, releasing capacity, compensating, or returning a checkout URL.

## Complete Checklist & Regression Matrix

Read [the checkout & idempotency checklist](references/checkout-idempotency-checklist.md) before editing any provider-backed flow.

## Required Validation

```bash
npm run test:functions:security-boundaries
npx vitest run tests/unit/stripe-checkout-durability-contract.test.js \
  tests/unit/team-fees-functions.test.js \
  tests/unit/team-pass-functions.test.js --reporter=verbose
```
