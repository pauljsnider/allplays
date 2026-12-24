# ALL PLAYS landing process

ALL PLAYS supports concurrent work by humans, Codex sessions, and PaulBot while
serializing the expensive final integration step.

## Ownership

`external-claim` is controller ownership metadata.

1. Add `external-claim` to an issue and its pull request before working from a
   machine or agent session outside PaulBot.
2. Keep the label while commits and review fixes are still being pushed.
3. Remove `external-claim` only when the head is ready to freeze and land.
4. PaulBot then fixes what blocks the pull request, answers and closes every
   review comment, and merges it once the required checks and a Codex review of
   the exact head have finished. It merges one at a time, after the previous
   release is healthy.

PaulBot is a small set of agents (Prep, Sous Chef and Lander) that push and merge
as `allplays-paulbot`. If you are running as one of them, you do the landing work
below; the hands-off rules are for every other session.

PaulBot also takes a draft that has no `external-claim` label and no push for three
days, finishes it, and marks it ready.

The required `owner-only` status fails for any pull request that was not opened by
the repository owner or the PaulBot App from a branch in this repository. It is
posted when `pr-fast` starts, and checked again when `pr-fast` ends. PaulBot
never merges a change to `.github/workflows/`; the owner does.

Do not push additional commits after handing a pull request to the landing
worker. Before handoff, the current producer may restore `external-claim` when
more development is necessary. After handoff, a Codex, Claude, Q, or human
coding session must not restore the label or reclaim remediation in response to
a PaulBot finding. Only an explicit operator-requested ownership transfer may
return the pull request to an external producer; otherwise PaulBot remains the
sole writer through review, remediation, checks, and merge.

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
branch-protection signals across path-filtered jobs. When `external-claim` is
removed, PaulBot consumes the existing results for the frozen exact head. If an
applicable current-head check is missing or canceled, the controller narrowly
wakes or reruns that check. A pull request with `external-claim` or `do-not-merge`
never enters automated landing.

## Pull request sizing

Prefer pull requests below 500 changed lines and 20 changed files. Split larger
features into independently testable slices. A larger PR should explain why it
cannot be split and should not enter landing while another large PR is active.
