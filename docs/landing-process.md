# ALL PLAYS landing process

## Ownership

`external-claim` is ownership metadata. Record one designated maintainer
and the current head SHA at handoff. If ownership is unclear, stop before
writing. No agent gains merge or remediation permission from a label.

1. Claim the issue and PR before external work. Keep the PR in draft while editing.
2. Verify a clean tree, focused tests, complete scope and evidence, and the exact
   pushed head. Mark ready and remove the claim only with authorization.
3. The producer must not restore the label or reclaim remediation without an
   explicit operator-requested ownership transfer. Never amend or force-push
   a handed-off head. Make a new commit and repeat validation after a transfer.
4. The designated maintainer checks open reviews, current required checks and
   branch protection before an authorized merge. Record the merge SHA and verify
   deployment, its release marker and post-deploy smoke separately.

## CI stages

- `pr-fast.yml` owns `unit-tests`, `cache-bust-guard`, and `app-quality`.
- `pr-integration.yml` calls `regression-guards.yml`, `mobile-build.yml`, and
  `preview-smoke.yml` for regression, native, and preview smoke validation.
- These are the two PR code-head entrypoints: opened, synchronize, reopened,
  and `ready_for_review`. Draft heads skip heavy jobs; ready exact heads begin
  validation. Path filters decide which native/browser jobs are applicable.
- The integration children are reusable/manual only. `ci.yml` is manual only.
  Do not restore competing pull-request or master-push triggers in them.
- Adding or removing `external-claim` does not launch, cancel, or replace CI.
- Firebase preview publication requires an explicit `pr-preview.yml` dispatch
  for a ready same-repository PR and its exact head after `pr-integration` passes.
- Production deployment remains a post-merge `master` workflow. `deploy-prod.yml`
  serializes Firebase and Pages publication and records the exact-SHA release;
  `app-github-pages.yml` is manual validation only.

The stable aggregate contexts `mobile-build` and `preview-smoke` preserve
branch-protection signals across path-filtered jobs. Investigate missing or
canceled checks on the exact head before rerunning only the affected jobs.

## Pull request sizing

Prefer pull requests below 500 changed lines and 20 changed files. Split larger
features into independently testable slices. A larger PR should explain why it
cannot be split and should not enter landing while another large PR is active.
