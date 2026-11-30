# Code plan

> The required `allplays-code-expert` session was spawned twice but the OpenClaw subagent runtime failed with `published reply runtime missing for main`. This artifact records the main-run synthesis.

1. Extend the aggregate verifier API with `previousExpectedDeployment`.
2. Strictly validate and canonicalize previous expected deployments using existing validators.
3. Compare previous/current artifact SHA and exact intended target keys before any evidence merge.
4. Require `previousEvidence` and `previousExpectedDeployment` as a pair.
5. Update existing retry tests to pass the prior identity and add SHA/target-set drift regressions.
6. Recompute the bundled verifier SHA-256 in `.github/workflows/deploy-prod.yml`.
7. Run only the two focused unit files, inspect the diff, and commit all code, tests, workflow checksum, and required role artifacts together.
