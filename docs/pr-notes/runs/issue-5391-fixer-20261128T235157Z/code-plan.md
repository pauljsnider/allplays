# Code plan

The requested `allplays-code-expert` skill was unavailable. This plan applies the requested minimal-patch implementation role.

1. Add combined-verifier and workflow-ordering regressions that fail before the fix.
2. Add an application-level verifier that composes existing Functions and Hosting contracts and enforces shared project/SHA identity.
3. Extend the trusted deploy-log adapter to require the full deployment exit status, exact Hosting release line, and final deployment summary.
4. Preserve the successful targeted Functions attempt and verify it together with the successful full application attempt immediately after deployment.
5. Update both trusted verifier hashes and run only the two focused unit/workflow test files.
