# Architecture analysis

## Current boundary

The production deploy step already calls `verify_application_deployment` after the full Firebase `hosting,functions` command. The helper uses the workflow-facing CLI in `verify-firebase-functions-deploy-log.mjs`, which delegates combined Functions/Hosting evidence validation to `verify-firebase-application-deployment.mjs`. Pages and release markers currently depend on generic `needs.deploy.result == 'success'`.

## Missing integration

The verifier result is not exported as a job-level contract. Downstream jobs therefore encode only a generic job-success dependency rather than the specific, reviewable application-completion invariant requested by the slice.

## Minimal design

1. Give the serialized Firebase deploy step an ID.
2. After `verify_application_deployment` returns successfully, write `application_verified=true` to that step's `GITHUB_OUTPUT`.
3. Export it as `jobs.deploy.outputs.application_verified`.
4. Require the exact string `true` in both `deploy-pages.if` and `release-marker.if`, while retaining the existing deploy-result and Pages-result conditions.
5. Leave marker payloads and `post-deploy-smoke.yml` provenance verification untouched.

This remains fail closed: missing outputs resolve to an empty value and cannot satisfy the downstream condition.
