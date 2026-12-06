# Provider-Backed Mutation & Idempotency Checklist

## 1. Durable Reservation & Exact Request Replay

- Reserve ownership durably before creating an external object or capability.
- Persist and reuse the exact provider request parameters (including generated capabilities and URLs) with a stable idempotency key.
- Validate the provider response before persisting completion, and compensate only after local persistence is definitively absent.
- Scope the reservation to the shared external effect: a team/season entitlement must serialize every authorized purchaser, not just repeated calls by one user.

## 2. Principal Isolation & Secret Rotation

- Persist the initiating principal on the private attempt document and never replay or return that principal's provider request, customer data, capability, or checkout URL to a different principal.
- Cross-principal retries must fail closed until the first attempt is definitively completed or released.
- Reuse must validate and replay the exact stored private request — including any capability derived under an older signing key — rather than regenerating it from current secrets. Include a secret-rotation regression around uncertain provider responses.

## 3. Reconciliation of Uncertain Writes & Financial Integrity

- A timeout or error after a Firestore transaction may be a committed write: re-read authoritative state before expiring a session, releasing capacity, or deleting an upload.
- A persistence helper returning `false` is a failed write, not success: reconcile it exactly like a thrown error, and never return a provider URL unless authoritative state proves that exact session committed.
- **Prevent stale balance overwrites (`#5274`, `#5415`):** Apply credits/charges transactionally against authoritative current state rather than writing stale client totals.
- **Immutable payment & refund targets (`#4733`, `#4795`):** Keep recipient ownership immutable after creation and derive Stripe refund targets exclusively from server-authoritative payment records.

## 4. Mandatory Regression Matrix

Every provider-backed mutation change must cover:
- Concurrent same-principal calls (idempotent replay of exact stored request).
- Concurrent different-principal calls (fail-closed until first attempt finishes or releases).
- Operator-to-recipient share flow (non-bearer deep link or recipient-scoped capability; never operator-bound checkout URL).
- Provider success followed by pre-commit persistence failure.
- Post-commit response failure / transaction timeout reconciliation.
- Persistence helper returning `false`.
- Uncertain provider response across a signing-secret rotation.
- Firestore rules denial of client reads on server-private attempt documents.
- Absence of bearer/session/payer fields on readable parent/member/manager records.
