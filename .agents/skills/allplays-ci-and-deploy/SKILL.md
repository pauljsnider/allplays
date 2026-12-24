---
name: allplays-ci-and-deploy
description: Use when editing GitHub Actions, staging scripts, path filters, previews or production deploys, or diagnosing CI failures and workflow trust boundaries.
---

# ALL PLAYS CI/CD Trust Boundaries & Failure Triage

The GitHub Actions graph is a security boundary, not workflow ceremony. Preserve untrusted/trusted separation, exact-SHA binding, and fail-closed aggregates on every edit.

## When to Use

- Editing any file under `.github/workflows/` or CI/deploy/staging scripts under `scripts/`.
- Adjusting path filters (`preview-smoke.yml`, `mobile-build.yml`, `scripts/classify-change-impact.mjs`).
- Triaging a failing PR check, preview deploy, or post-merge production deploy.

## Hard Invariants

1. **Exact two PR code-head entrypoints:** `pr-fast.yml` and `pr-integration.yml` are the only PR code-head workflows (`opened`, `synchronize`, `reopened`, `ready_for_review`; draft heads skip heavy jobs).
   - Child workflows (`regression-guards.yml`, `mobile-build.yml`, `preview-smoke.yml`) are reusable/manual only.
   - `ci.yml` and `app-github-pages.yml` are manual only. Never restore competing `pull_request` or `master` push triggers in them.
   - Ownership labels (`external-claim`) MUST NOT trigger, cancel, or replace CI.
2. **Untrusted vs. trusted preview boundary:**
   - Never collapse `deploy-preview.yml` (untrusted, empty permissions, no secrets/OIDC) and `deploy-preview-trusted.yml` (default-branch verifier, OIDC after validation) into one workflow.
   - Never use `pull_request_target`, add OIDC/secrets to PR-code jobs, execute downloaded artifact code inside a privileged job, or allow ordinary PR pushes/labels to deploy Firebase previews.
   - `pr-preview.yml` requires an explicit dispatch for a ready same-repository PR and exact current head SHA after `pr-integration` passes.
3. **Production deploy serialization & fail-closed order (`deploy-prod.yml`):**
   - Requires fresh production tests and regression checks, builds a commit-bound artifact, validates the handoff before OIDC, deploys changed rules/indexes first (fail-closed), deploys Hosting/Functions, publishes GitHub Pages behind Firebase, and records the complete exact-SHA release marker only when all enabled components succeed.
4. **Action pinning & least privilege:**
   - Every third-party `uses:` action MUST be pinned to a full 40-char commit SHA (never mutable tags).
   - Keep `persist-credentials: false` on checkouts and minimal job `permissions:`.
5. **Stable branch-protection aggregates:**
   - Preserve the stable aggregate job names `mobile-build` and `preview-smoke`; both pass valid not-applicable skips and fail closed on classification errors or child failures.
   - Keep POSIX ERE syntax in `grep -Ev` filters (no PCRE-only `(?:...)` groups).

## Failure Triage Workflow

1. Confirm the PR's current head SHA and verify the failing run belongs to that exact SHA (canceled runs on obsolete SHAs are expected concurrency behavior, not current-head failures).
2. Identify the failing stage: `pr-fast` (`cache-bust-guard`, `unit-tests`, `app-quality`), `regression-guards`, path classifier, `mobile-build` child, `preview-smoke` child, preview trusted verifier, or `deploy-prod`.
3. Inspect the first real failing step and uploaded diagnostic artifact (for example `app-route-diagnostic.json`); never blindly rerun all workflows to mask a deterministic failure.
4. Respect `external-claim` ownership before pushing any fix (see `allplays-pr-handoff`).

## Required Validation

```bash
npx vitest run \
  tests/unit/agent-guidance.test.js \
  tests/unit/pr-ci-consolidation.test.js \
  tests/unit/pr-fast-closeout-workflow.test.js \
  tests/unit/preview-smoke-workflow.test.js \
  tests/unit/preview-deploy-trust-boundary.test.js \
  tests/unit/change-impact-classifier.test.js \
  tests/unit/pages-bundle-staging.test.js \
  tests/unit/pages-deploy-artifact.test.js \
  --reporter=verbose
```

## Additional checks

Reproduce the first failure at the current SHA. Separate deterministic failures from infrastructure errors and retry only with new evidence. Treat a failed or incomplete production release as undeployed. Diagnose partial activation before retrying and never use a dependent merge to trigger recovery.

## References

- [Testing Patterns & CI Flow](../../../docs/codebase/TESTING.md)
- [Preview Deploy Trust Boundary](../../../docs/preview-deploy-trust-boundary.md)
- [Landing Process](../../../docs/landing-process.md)
- [Architecture](../../../docs/codebase/ARCHITECTURE.md)
