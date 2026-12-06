---
name: ci-cd-and-trust-boundaries
description: Enforces ALL PLAYS GitHub Actions trust boundaries, preview/prod OIDC split, exact-SHA release evidence, staging exclusions, and path filters.
metadata:
  surface: ci-cd-security
  owner: allplays
---

# CI/CD Workflows & Trust Boundaries

Use this skill before editing `.github/workflows/*.yml`, `scripts/stage-pages-bundle.mjs`, `scripts/classify-change-impact.mjs`, `scripts/verify-*.mjs`, or release provenance tooling.

## Non-Negotiable Security Boundaries

1. **Preserve the two PR code-head entrypoints:** `pr-fast.yml` and `pr-integration.yml` handle `opened`, `synchronize`, `reopened`, and `ready_for_review` (draft heads skip heavy jobs; label churn never restarts CI). Keep `regression-guards.yml`, `mobile-build.yml`, and `preview-smoke.yml` reusable/manual only, and keep `ci.yml` and `app-github-pages.yml` manual only.
2. **Never collapse the untrusted/trusted preview split:**
   - `pr-preview.yml` (explicit manual dispatch for a ready same-repo PR + exact current head SHA) calls untrusted `deploy-preview.yml` with empty permissions and zero credentials.
   - Default-branch `deploy-preview-trusted.yml` verifies the dispatch, exact current head SHA, successful exact-head `pr-integration`, and sanitized artifact before acquiring OIDC.
   - Never use `pull_request_target`, never execute downloaded artifact code in a privileged job, and never deploy Firebase previews on normal PR pushes or labels.
3. **Production exact-SHA provenance & fail-closed ordering (`deploy-prod.yml`):**
   - Verify reusable exact-head PR validation (or run fallback checks), build a commit-bound artifact, and obtain OIDC only in the protected deploy job.
   - Deploy changed Firestore/Storage rules and indexes **before** application components and fail closed on error.
   - Require authoritative completion evidence across retries for both Firebase Hosting and Functions (`#5348`–`#5430`, rejecting exit-zero partial Functions deployments `#5422`).
   - Serialize GitHub Pages publication behind the exact-SHA Firebase release, and isolate Pages artifacts by deployment attempt (`#5263`).
4. **Action pinning, staging policy & path filters:**
   - Pin third-party GitHub Actions to full commit SHAs (never mutable tags).
   - Keep `.agents`, `.claude`, `.amazonq`, tests, and dev artifacts excluded in `scripts/stage-pages-bundle.mjs` and `scripts/public-site-artifact-policy.mjs`.
   - Preserve stable aggregate job names (`mobile-build`, `preview-smoke`) and fail-closed change classifiers.

## Required Validation

```bash
npx vitest run \
  tests/unit/pr-ci-consolidation.test.js \
  tests/unit/pr-fast-closeout-workflow.test.js \
  tests/unit/preview-deploy-trust-boundary.test.js \
  tests/unit/preview-smoke-workflow.test.js \
  tests/unit/pages-bundle-staging.test.js \
  tests/unit/verify-firebase-application-deployment.test.js \
  tests/unit/production-validation-reuse.test.js \
  tests/unit/change-impact-classifier.test.js --reporter=dot
```
