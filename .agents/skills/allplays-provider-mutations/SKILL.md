---
name: allplays-provider-mutations
description: Use when editing Stripe checkout, refunds, webhooks, team fees, Team Pass, Resend or Sports Connect writes, reservations, retries or compensation.
---

# ALL PLAYS Provider-Backed Mutations

External provider calls (Stripe checkout sessions, refunds, Resend sends, Sports Connect operations) cannot be rolled back inside a Firestore transaction. Reserve ownership durably first and reconcile every ambiguous write fail-closed.

## When to Use

- Editing Stripe Team Pass, team fee, or registration checkout/webhook handlers (`functions/index.js`, `functions/team-fees-core.cjs`, `functions/team-pass-core.cjs`).
- Editing Resend email delivery, Sports Connect mutations, or any external API mutation with idempotency keys or session URLs.
- Editing client checkout/share flows in `apps/app/src/pages/TeamFees.tsx`, `apps/app/src/lib/teamFeesService.ts`, or legacy fee/registration pages.

## Hard Invariants

1. **Reserve durably before calling the provider:** Persist an ownership reservation before creating an external object or capability. Scope the reservation to the shared external effect (for example, a team/season entitlement must serialize every authorized purchaser, not just repeated calls by one user).
2. **Persist and replay exact provider requests:** Persist and reuse the exact provider request parameters (including generated capabilities and URLs) with a stable idempotency key. Reuse must validate and replay the exact stored private request—including any capability derived under an older signing key—rather than regenerate it from current secrets.
3. **Server-private attempt state:** Keep both in-progress and successful active-session state—including exact requests, idempotency keys, payer identity, customer data, authorization tokens, capability hashes, checkout URLs, and provider session IDs—in server-private documents for the full attempt lifecycle.
4. **Sanitized client-readable records:** Parent/member/manager-readable records may contain generic status plus opaque reservation state only. Clients must call the server to resolve the current principal's checkout rather than navigating a stored record URL.
5. **No cross-principal session sharing or replay:**
   - Persist the initiating principal and never replay or return that principal's provider request, customer data, capability, or checkout URL to a different principal; cross-principal retries fail closed until the first attempt is definitively completed or released.
   - An operator or manager must never create a payer-bound provider session and then copy/share that URL for a family or other principal; share a non-bearer sign-in deep link that lets the authorized recipient create or resolve a checkout under their own identity, or use a recipient-specific server capability that cannot inherit the operator's identity.
6. **Ambiguous write reconciliation & `false` persistence results:**
   - Validate the provider response and compensate only after local persistence is definitively absent.
   - A timeout/error after a Firestore transaction may be a committed write: re-read authoritative state before expiring a session, releasing capacity, or deleting an upload.
   - A persistence helper returning `false` is a failed write, not success: reconcile it exactly like a thrown error, and never return a provider URL unless authoritative state proves that exact session committed.

## Required Test Coverage

Include focused regressions for:
- Concurrent same-principal and different-principal calls.
- Operator-to-recipient share flows (non-bearer deep links only).
- Provider success followed by pre-commit failure, post-commit response failure, `false` persistence results, and uncertain provider responses.
- Secret-rotation replay around uncertain provider responses.
- Denial of client reads for server-private attempt documents, and absence of bearer/session fields on readable parent/team records.

```bash
npx vitest run \
  tests/unit/stripe-checkout-durability-contract.test.js \
  tests/unit/stripe-async-payment-webhook.test.js \
  tests/unit/stripe-registration-fee-recompute.test.js \
  tests/unit/team-fees-functions.test.js \
  tests/unit/team-pass-functions.test.js \
  --reporter=verbose

npm run test:functions:security-boundaries
```

## Additional checks

Test cross-principal contention on shared entitlements, exact request replay across signing-key rotation, and false persistence results. Reconcile uncertain commits before compensation. Keep payer-bound checkout behind authenticated resolution and share only non-bearer deep links.

## References

- [Provider-Backed Mutation & Idempotency Checklist](references/checkout-idempotency-checklist.md)
- [External Integrations](../../../docs/codebase/INTEGRATIONS.md)
- [Testing & CI Flow](../../../docs/codebase/TESTING.md)
