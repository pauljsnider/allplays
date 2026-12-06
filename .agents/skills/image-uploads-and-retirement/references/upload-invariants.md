# Image Upload Invariants & Rollback Mechanics

## 1. Path Scoping & Privacy

- Firebase download URLs expose the encoded object path, so public team/player image paths must be **resource-scoped** and must never embed the uploader UID or another private identifier; enforce upload/delete authorization in `storage.rules` instead.
- A reserved final ID is not an owner: validate every fallible local input — including MIME type, nonzero size, byte limit, and required metadata — before creating that durable owner, then create the owning document before starting a permanent final-path upload.
- A temporary path must never become a permanent team/player reference: create the owning document first or atomically finalize/migrate the upload, persist the object path for authorized replacement cleanup, and prove account deletion cannot remove shared-resource photos.

## 2. Per-Attempt Collision Resistance & Local Compensation

- The low-level transport must reserve a collision-resistant per-attempt cleanup path locally before issuing the upload request and compensate that exact candidate after a rejected, lost, or timed-out response.
- Timestamp-only paths are not unique enough because one failed concurrent attempt could delete another attempt's successful object.
- Every durable upload attempt token must come from `crypto.randomUUID` or `crypto.getRandomValues`; never fall back to `Math.random`, and fail closed when secure randomness is unavailable.
- Add a same-owner, same-millisecond concurrent success/failure regression proving cleanup touches only the failed attempt. Do not rely on a caller receiving the upload result to discover the candidate path.

## 3. Atomic Persistence & Ambiguous-Write Reconciliation

- Persist the public URL and private cleanup path atomically, keep cleanup paths out of anonymously readable documents, and re-read authoritative public/private state after every ambiguous write.
- A failed read of the previous cleanup path is `unknown`, never proof that the path is empty; this includes the initial profile/owner read, so keep image controls disabled, omit image fields from unrelated text-only saves, and abort replacement/removal before upload until ownership loads authoritatively.
- Reconcile a removal after an ambiguous write even though it has no new upload path: delete the previous image only when authoritative state proves the empty path committed, retain it when the old path remains, and preserve it when state is unknown.
- For replacements: delete the previous image only when the new path is proven referenced; delete the new upload only when authoritative state proves it is unreferenced; preserve both when commit state remains unknown.

## 4. Secondary Bucket Fallback & Upload Order Reservations

- A retained legacy secondary image bucket is optional only: no production upload may hard-require its anonymous auth; failure to initialize or authorize it must fall back to the signed-in primary project before upload, and a regression test must reject secondary auth while proving the primary scoped write.
- For Team Media and legacy document batch uploads (`#4988`–`#5042`, `#5142`): reserve bounded upload order ranges before persisting items, guard sequential order ranges on legacy documents, and preserve global album order when reordering within a media-type filter.
