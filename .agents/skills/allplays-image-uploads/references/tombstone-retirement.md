# Signer Defaults, Tombstones & Shared Image Retirement

## 1. Team-Owned Signer Images & Legacy Provenance

- Treat signer images stored in shared team defaults as team-owned objects: team-scope their paths and allow every authorized team admin to replace and delete them, never only the uploader.
- For legacy uploader-scoped signer references, migrate them or queue deletion only through a server-only defaults writer that proves the canonical bucket/path/generation belongs to the target team and signer field through server-owned inventory; uploader identity and current team membership alone never establish ownership.
- Inventory historical URL-only signer schemas too: derive a cleanup target only from the exact configured legacy bucket, require the URL token to match authoritative object metadata, resolve an unambiguous Firebase Auth uploader who is still an authorized team manager, reject newly injected legacy URLs, and retain the Storage object whenever team-bound provenance cannot be proven.
- Never broaden client delete access to unrelated legacy objects.

## 2. Mandatory 4-Step Deployment Ordering

Deploy the old/new-compatible server-only inventory producer first, deploy the revalidating superset cleanup worker before any migration invalidates previously accepted bindings, backfill every authoritative active legacy reference, and only then deploy a writer that emits new tombstones.

- **Producer-before-backfill** closes the concurrent defaults-write gap.
- **Consumer-before-revocation** prevents already-queued work from using stale authorization.
- Whenever any producer changes a cleanup tombstone target, bucket, or payload schema, deploy a backward-compatible worker that accepts both old and new formats before that producer, independently of any Rules migration.

## 3. Tombstone Schemas & Old Path-Only Tombstones

- Make the worker hydrate and safely process every old and new tombstone schema it can observe; cleanup authorization requires a nonempty canonical object key, and equality between two missing keys is never proof. An unproven legacy object is retained, not rejected as disposable.
- **Old cleanup tombstones:** current Storage metadata cannot reconstruct a generation omitted by an old path-only tombstone. Only a generation recorded with the historical target may authorize deletion; equality between missing object keys is never proof. A proven 404 may complete as already missing, but an existing object without historical generation evidence must be retained as unverified.

## 4. Shared Image Retirement & Downstream Consumers

- Before deleting an image removed from current defaults, inventory and authoritatively check every persisted consumer that can still render it, including saved certificate documents and certificate-batch snapshots. A defaults-only reference check is insufficient; retain the object while any saved output still points to it.
- Canonicalize the Storage identity to bucket, decoded object path, and immutable generation.
- A cleanup queue must be a persistent tombstone: atomically retire the canonical path with the owning-record update, reject stale attempts to re-reference every URL/token/encoding alias of it, and re-read the authoritative owning record plus downstream saved outputs immediately before deletion so a referenced object is never removed.
- Serialize downstream writers with retirement: atomically record a durable retired-object deny-list with the owning-record change; require every new or changed signer snapshot to carry a canonical team-scoped path and match an exact current server-owned defaults URL/path pair, so a retired URL cannot be paired with a forged live path; reject every URL/token/encoding alias of a retired path; and allow an unrelated edit to an existing historical output only when its signature URL and path remain byte-for-byte unchanged.
- Add real Firestore Rules race regressions for both interleavings: a stale save after retirement must fail, while a save landing after the initial scan but before retirement must remain visible to the worker's final authoritative re-read and retain the object.

## 5. Certificate Retry Evidence

- When a certificate defaults write has an ambiguous response, compare the complete normalized writable payload—not only signers—before reporting success.
- Certificate upload nonces must use `crypto.randomUUID` or `crypto.getRandomValues`; never fall back to `Math.random`, and fail closed when secure randomness is unavailable.
