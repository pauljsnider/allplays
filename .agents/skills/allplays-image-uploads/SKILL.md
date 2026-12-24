---
name: allplays-image-uploads
description: Use when changing web or native image uploads, file inputs, cameras, Storage paths, certificate signers, cleanup workers or retirement tombstones.
---

# ALL PLAYS Image Upload & Shared Asset Retirement

Web, iOS, and Android MUST use the same authenticated Firebase project, resource-scoped object path, content constraints, and rollback/cleanup policy.

## When to Use

- Adding or editing any image/file upload helper, file input, native camera capture, direct `uploadBytes`/resumable call, or `imageStorage` import.
- Editing team/player/user profile photos, chat/team media uploads, statsheet uploads, or certificate defaults/signer images.
- Editing Storage cleanup tombstone producers, cleanup workers, or `storage.rules` upload/delete boundaries.

## Hard Invariants

### 1. Repository-Wide Inventory & Optional Secondary Bucket
- Before declaring an upload change complete, inventory every production caller across legacy web, React web, roster creation, parent editing, staff editing, certificates, iOS, and Android — search all file inputs, native camera acquisition, direct `uploadBytes`/resumable calls, and `imageStorage` imports, including certificate assets and signatures.
- A retained legacy secondary image bucket (`game-flow-img`) is optional only: no production upload may hard-require its anonymous auth; failure to initialize or authorize it must fall back to the signed-in primary project before upload, backed by a regression test that rejects secondary auth while proving the primary scoped write.

### 2. Resource-Scoped Paths, `{ url, path }` Pair & CSPRNG Nonces
- Firebase download URLs expose the encoded object path, so public team/player image paths must be resource-scoped and must not embed uploader UIDs or other private identifiers; enforce upload/delete authorization in `storage.rules` instead.
- Every upload helper must return both the display URL and exact cleanup path (`{ url, path }`), and every adapter, native wrapper, normalizer, saved-output serializer, persisted nested object, and test mock must preserve that pair — never narrow it back to a URL string, strip the path from a certificate/batch snapshot, or retain a compatibility branch that accepts a string-only success.
- Reserve a collision-resistant per-attempt cleanup path locally before issuing the upload request and compensate that exact candidate after a rejected, lost, or timed-out response; timestamp-only paths are unsafe under concurrency.
- Every durable upload attempt token and certificate upload nonce must use `crypto.randomUUID` or `crypto.getRandomValues`; never fall back to `Math.random`, and fail closed when secure randomness is unavailable.

### 3. Owner-Before-Upload & Ambiguous-Write Reconciliation
- A reserved final ID is not an owner: validate every fallible local input — including MIME type, nonzero size, byte limit, and required metadata — before creating that durable owner, then create it before starting a permanent final-path upload. Do not upload after an ambiguous owner-create response unless an authoritative re-read confirms the document exists.
- A temporary path must never become a permanent team/player reference; prove account deletion cannot remove shared-resource photos.
- Persist the public URL and private cleanup path atomically, keep cleanup paths out of anonymously readable documents, and re-read authoritative public/private state after every ambiguous write.
- A failed read of the previous cleanup path is `unknown`, never proof that the path is empty; this includes the initial profile/owner read, so keep image controls disabled, omit image fields from unrelated text-only saves, and abort replacement/removal before upload until ownership loads authoritatively.
- Reconcile a removal after an ambiguous write even though it has no new upload path: delete the previous image only when authoritative state proves the empty path committed, retain it when the old path remains, and preserve it when state is unknown.
- For replacements: delete the previous image only when the new path is proven referenced; delete the new upload only when authoritative state proves it is unreferenced; preserve both when commit state remains unknown.

### 4. Shared Team Signers, Certificate Retry Evidence & Retirement Tombstones
- Treat signer images stored in shared team defaults as team-owned objects: team-scope their paths and allow every authorized team admin to replace and delete them, never only the uploader.
- When a certificate defaults write has an ambiguous response, compare the complete normalized writable payload—not only signers—before reporting success.
- For legacy uploader-scoped signer references, migrate or queue deletion only through a server-only defaults writer that proves canonical bucket/path/generation ownership through server-owned inventory; uploader identity and current team membership alone never establish ownership.
- **Deployment order for inventory/worker changes:** Deploy the old/new-compatible server-only inventory producer first, deploy the revalidating superset cleanup worker before any migration invalidates previously accepted bindings, backfill every authoritative active legacy reference, and only then deploy a writer that emits new tombstones. Whenever any producer changes a cleanup tombstone target, bucket, or payload schema, deploy a backward-compatible worker that accepts both old and new formats before that producer, independently of any Rules migration.
- **Worker & old tombstone safety:** Make the worker hydrate and safely process every old and new tombstone schema it can observe; cleanup authorization requires a nonempty canonical object key, and equality between two missing keys is never proof. Current Storage metadata cannot reconstruct a generation omitted by an old path-only tombstone: only a generation recorded with the historical target may authorize deletion. A proven 404 may complete as already missing, but an existing object without historical generation evidence must be retained as unverified.
- **Historical URL-only schemas:** Derive a cleanup target only from the exact configured legacy bucket, require the URL token to match authoritative object metadata, resolve an unambiguous Firebase Auth uploader who is still an authorized team manager, reject newly injected legacy URLs, and retain the Storage object whenever team-bound provenance cannot be proven.
- **Shared image retirement:** Before deleting an image removed from current defaults, inventory and authoritatively check every persisted consumer that can still render it, including saved certificate documents and certificate-batch snapshots. Canonicalize the Storage identity to bucket, decoded object path, and immutable generation. Atomically record a durable retired-object deny-list with the owning-record change; require every new or changed signer snapshot to carry a canonical team-scoped path and match an exact current server-owned defaults URL/path pair; reject every URL/token/encoding alias of a retired path; and allow an unrelated edit to an existing historical output only when its signature URL and path remain byte-for-byte unchanged.

## Required Validation

Pair explicit validation-before-owner and write-before-upload call-order tests (web + native) with same-millisecond concurrent success/failure cleanup tests, committed/not-committed/unknown persistence outcome tests, and Firestore/Storage Rules race regressions for both interleavings:

```bash
npx vitest run \
  tests/unit/agent-regression-guidance.test.js \
  tests/unit/upload-path-uniqueness-contract.test.js \
  tests/unit/secure-upload-token.test.js \
  tests/unit/scoped-fallback-uploads.test.js \
  tests/unit/storage-rules-team-boundary.test.js \
  tests/unit/certificate-defaults-rules.test.js \
  --reporter=verbose

npm run test:storage-rules:ci
```

## Additional checks

Test concurrent same-millisecond attempts, ambiguous writes and old generation-less tombstones. Check saved outputs again immediately before deletion. Unknown provenance requires retaining the object.

## References

- [Signer Defaults, Tombstones & Shared Image Retirement](references/tombstone-retirement.md)
- [Image Upload Invariants & Rollback Mechanics](references/upload-invariants.md)
- [Integrations & Storage Stores](../../../docs/codebase/INTEGRATIONS.md)
- [Testing & CI Flow](../../../docs/codebase/TESTING.md)
