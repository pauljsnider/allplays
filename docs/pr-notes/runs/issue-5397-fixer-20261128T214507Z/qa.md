# QA analysis

> The required `allplays-qa-expert` session was spawned twice but the OpenClaw subagent runtime failed with `published reply runtime missing for main`. This artifact records the main-run synthesis.

## Regression strategy

Add focused unit cases to `tests/unit/verify-firebase-application-deployment.test.js` that:

1. pass prior expected identity for successful same-artifact, same-target retries;
2. reject a retry whose current expected deployments use a different artifact SHA even when sparse prior evidence cannot independently reveal it;
3. reject both a removed and an added intended target;
4. reject `previousEvidence` without `previousExpectedDeployment`, and reject the inverse, so callers cannot accidentally bypass identity binding;
5. retain the existing assertion that incomplete failure metadata contains only `incompleteTargets` and excludes project, SHA, deployment, and credential terms.

## Focused validation

Run `npx vitest run tests/unit/verify-firebase-application-deployment.test.js tests/unit/firebase-deploy-workload-identity.test.js --reporter=verbose`. The second test guards the workflow's exact verifier checksum after the source change.
