---
name: image-uploads-and-retirement
description: Enforces cross-surface image upload, storage path, cleanup pair, order reservation, signer default, and tombstone retirement safety rules.
metadata:
  surface: storage-uploads
  owner: allplays
---

# Image Uploads, Signer Defaults & Shared Image Retirement

Use this skill before editing any image/media/certificate/signature upload helper, file input, native camera capture, Storage path builder, Team Media upload order reservation, or cleanup worker across legacy web, React web, iOS, Android, or Functions.

## Core Non-Negotiables

- **Consistent surface boundary:** Web, iOS, and Android must use the same authenticated Firebase project, resource-scoped object path, content constraints, and rollback policy. Never assume fixing one editor fixes legacy web, React web, roster creation, parent editing, staff editing, certificates, iOS, or Android.
- **Full repository caller inventory:** Before declaring an upload change complete, search all file inputs, native camera acquisition, direct `uploadBytes`/resumable calls, and `imageStorage` imports, including certificate assets and signatures — not only profile-photo helpers.
- **`{ url, path }` pair invariant:** Every upload helper must return both the display URL and exact cleanup path, and every adapter, native wrapper, normalizer, saved-output serializer, persisted nested object, and test mock must preserve that pair—never narrow it back to a URL string, strip the path from a certificate/batch snapshot, or retain a compatibility branch that accepts a string-only success.
- **Validation-before-owner & write-before-upload:** Validate MIME type, nonzero size, byte limit, and required metadata before creating that durable owner, then create it before starting a permanent final-path upload. Do not upload after an ambiguous owner-create response unless an authoritative re-read confirms that document exists.
- **Cryptographic tokens only:** Every durable upload attempt token and certificate upload nonce must use `crypto.randomUUID` or `crypto.getRandomValues`; never fall back to `Math.random`, and fail closed when secure randomness is unavailable.
- **Optional secondary image bucket:** A retained legacy secondary image bucket (`game-flow-img`) is optional only: no production upload may hard-require its anonymous auth; failure to initialize or authorize it must fall back to the signed-in primary project before upload.
- **Unknown state preserves objects:** A failed read of the previous cleanup path is `unknown`, never proof that the path is empty. Reconcile removals and replacements via authoritative re-reads before deleting any Storage object.

## Detailed Playbooks

1. **Upload paths, rollback, mocks, and order reservations:** Read [upload invariants](references/upload-invariants.md).
2. **Team-owned signer defaults, legacy tombstones, certificate retries, and shared retirement:** Read [tombstone and retirement rules](references/tombstone-retirement.md).

## Required Regression Coverage

- Explicit validation-before-owner and write-before-upload call-order tests on web and native.
- Path-builder tests, same-owner same-millisecond concurrent success/failure cleanup tests, and secondary-auth rejection fallback tests.
- Storage and Firestore rules-engine tests for creation, private cleanup-path access, another authorized admin's replacement, deletion, and denied cross-resource paths.
- Committed, not-committed, and unknown persistence outcome tests (including removal with no new upload path and failed initial ownership reads).
- Real Firestore Rules race regressions for both retirement interleavings (stale save after retirement fails; pre-retirement save stays visible to final worker re-read).
- Mocked upload tests must return `{ url, path }` and assert committed/not-committed/unknown cleanup behavior — a mocked successful upload alone is insufficient.

```bash
npx vitest run tests/unit/upload-path-uniqueness-contract.test.js \
  tests/unit/secure-upload-token.test.js \
  tests/unit/scoped-fallback-uploads.test.js \
  tests/unit/agent-regression-guidance.test.js --reporter=verbose
npm run test:storage-rules:ci
```
