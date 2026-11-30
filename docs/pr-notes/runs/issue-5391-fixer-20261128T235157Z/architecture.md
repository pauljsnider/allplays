# Architecture analysis

The requested `allplays-architecture-expert` skill was unavailable. This analysis applies the requested senior Firebase architecture role.

## Minimal design

- Compose the existing aggregate Functions verifier and authoritative Hosting verifier in one application-level entry point.
- Preserve schema version 1 and the existing component evidence shapes.
- Convert only the exact successful Firebase CLI attempt logs into evidence, binding both to trusted `GITHUB_SHA`, project, and site inputs.
- Revalidate the stored complete Functions attempt together with Hosting completion immediately after the full application deployment.
- Let `set -euo pipefail` stop the deploy job before Firestore finalization, component markers, Pages eligibility, or release success when evidence is incomplete.

## Invariants and risks

Expected project and SHA come from trusted workflow state. Progress lines never imply completion, a final summary cannot substitute for component evidence, and Functions/Hosting identities must match. Firebase CLI wording drift intentionally fails closed; workflow contract tests protect ordering and hash-pinned verifier execution.
