# QA analysis

## Regression strategy

Use the existing Vitest workflow-contract suite rather than executing a deployment.

- Extend the workflow-facing application verifier tests with a successful complete Functions + Hosting log case.
- Retain the existing exit-zero partial Hosting case, which must throw when the authoritative release/final summaries are absent.
- Extend `firebase-deploy-workload-identity.test.js` to assert:
  - the deploy step exports proof only after `verify_application_deployment`;
  - the job output maps to that exact step output;
  - Pages and release markers both require the proof;
  - verification still occurs before Firestore finalization and component markers;
  - exact-SHA arguments remain present.

## Focused validation

Run:

`npx vitest run tests/unit/verify-firebase-application-deployment.test.js tests/unit/firebase-deploy-workload-identity.test.js --reporter=verbose`

Then run the workflow policy validator because `deploy-prod.yml` changes:

`npm run ci:firebase-rules`
