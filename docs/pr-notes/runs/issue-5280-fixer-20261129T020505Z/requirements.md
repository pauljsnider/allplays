# Requirements analysis

## Required behavior

- Treat Firebase CLI exit code zero as necessary but not sufficient: the serialized deploy must also pass the bounded application completion verifier.
- Export an explicit positive completion proof only after the verifier accepts complete Functions and Hosting evidence for the current `GITHUB_SHA`.
- Require that proof, plus the deploy job success, before GitHub Pages publication and the production artifact/release marker job.
- Keep post-deploy work dependent on a successful deploy-prod run and its typed exact-SHA release/artifact markers.
- Preserve the existing order: targeted producers/consumers and migrations, full `hosting,functions` deploy, application verification, Firestore finalization/backfills, component markers, Pages, release markers.

## Acceptance mapping

- Partial application evidence: verifier exits nonzero, no proof output is produced, deploy fails, and Pages/markers remain skipped.
- Complete application evidence: verifier succeeds, proof output is `true`, and downstream publication remains eligible.
- Provenance: the proof is created in the exact-SHA deploy job; marker payloads continue using `GITHUB_SHA` and post-deploy provenance verification remains unchanged.
- Scope: consume the existing verifier only; do not change target inventory, evidence interpretation, or retry policy.
