# Athlete profile privacy server handoff

New transitions are off. Production registration of both callables and the
witness is deferred together (#6530); deletion cleanup remains registered.
Restore the three exports only with a reviewed deployment path for the witness
retry policy, then verify the disabled release before considering activation.
The staged callables are for verified, enabled owners:
read the version of a finalized profile, finish eligible private work already
in progress, or confirm a still-current witnessed commit. The version uses
Firestore snapshot metadata, not client audit fields. Once registered, the witness and deletion
cleanup stay active independently of the start flag. Neither editor calls the
transition endpoint.

## Local editor evidence

Code revision `2e37f36821f03a1c275bd7abe6ce90f8f76e9dbf` (2026-12-30).
Run `npm run test:athlete-profile-privacy:emulators` with Node 22. The target is the
disposable loopback `demo-allplays` Auth, Functions, Firestore, and Storage
backend; both buckets and all profile/media/account data are synthetic.

| Editor path | Create/upload/edit/reopen evidence | Fresh readback and cleanup |
|---|---|---|
| Static builder | Real reservation, photo and clip upload, shared legacy writer, and explicit false on edit. Builder hydration consumes the committed links. | Fresh owner SDK document bracketed by matching callable versions, checked against Admin metadata. One finalized profile, zero games, private after recovery and the next same-state save; old links fail while private. Owner SDK deletion and real cleanup remove the receipt; run-owned objects and account are deleted. |
| React app source through the real legacy adapter | Real app service creates the reservation, uploads the photo and clip, and saves. Edit omits the new-profile flag. App display logic reads current media and hides sharing while private. | Same independent SDK/Admin checks, same-state readback and run-owned cleanup as the builder. No inference about an installed build. |

The transport cases verify a real Commit with a dropped acknowledgement and a
genuine delayed update event, including larger records. Local event payload
measurements are not deployed delivery or capacity evidence. The unmodified
Storage adapter fails closed on unconfirmed replacement in the emulator. A
separate test-only adapter proves held recovery, actual token replacement in
both simulated buckets, fresh reads, and old-link denial while private, including
a removed clip still in Storage. The owner/nonowner byte and metadata checks run
while held, after private commit, and again after an ordinary private edit.
Deletion while held is tested separately, with same-ID owner recreation and
duplicate cleanup plus deferred witness delivery.

The CI runner requires every named case to pass with no skips, failures, or
cancellations. It emits only fixed case names and counts, not emulator or
assertion output. Both local editor paths also test delayed rejection after an
account and profile switch, with fresh readback of both profiles.

An already-open editor can still submit a stale direct save, including public
visibility. Local coverage reproduces this overlap; the server-only slice does
not change either writer or the reader caches. Do not enable fresh starts on the
strength of this evidence.

## Installed builds and activation checklist (#6189)

| Platform | Package identifier | Installed evidence | Activation |
|---|---|---|---|
| iOS | `ai.allplays.lite`, source default only (`ios/App/App.xcodeproj/project.pbxproj`) | NOT TESTED; supported inventory unknown | BLOCKED |
| Android | `ai.allplays.lite`, source default only (`android/app/build.gradle`) | NOT TESTED; supported inventory unknown | BLOCKED |

Before activation, verify the exact disabled deployment, authorized installed
artifact inventory and provenance, actual package IDs, versions/builds, digests,
OS, revision/date, synthetic backend confinement, create/upload/edit/reopen
outcomes with fresh readback, cleanup, and machine-readable per-build run
references. Verify deployed bucket behavior and generation preconditions,
witness delivery/precision and event size limits, and safe reader/writer overlap
separately. Source defaults, SDK/editor tests, web builds, and emulator trigger
delivery are not installed or deployed proof. Keep starts off if any evidence
is missing, stale, mismatched, or shows unsafe overlap. Migration qualification
and final direct-write enforcement are separate work.

Keep recovery, witness, deletion cleanup, and guards while any operation or
confirmation is outstanding. Do not restore previous links or republish to undo
a transition.
