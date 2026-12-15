---
name: allplays-pr-handoff
description: Exact-head external-claim ownership, PR sizing, evidence reporting, and PaulBot landing handoff workflow for ALL PLAYS. Use when opening a PR, preparing a branch for review, updating PR descriptions, managing external-claim labels, or checking whether pushing or remediating is allowed.
---

# ALL PLAYS PR Handoff & PaulBot Ownership

PaulBot is the automated landing controller; coding agents and humans are producers. Treat "ready for review" as the exact-head controller handoff event.

## When to Use

- Opening or updating a pull request in `pauljsnider/allplays`.
- Preparing a frozen commit head for handoff to PaulBot.
- Deciding whether a coding session is allowed to push commits, edit labels, or remediate a finding on an existing PR.

## Hard Invariants

1. **Claim before writing:** Add `external-claim` to both the issue and PR before an external human or agent session starts pushing commits. Keep the PR **draft** and keep `external-claim` while code or review fixes are in progress.
2. **Freeze exact head before handoff:** Before marking ready and removing `external-claim`:
   - Confirm `git status` is clean.
   - Run the required local validation for the changed surfaces (load `allplays-verify-change`).
   - Complete the PR title, body, and evidence (change/why summary, exact tests run, affected pages/routes, manual steps, and screenshots/clips for visible UI changes).
   - Push the final commit and verify the exact remote head SHA.
3. **Hands-off after handoff:** Once marked ready and `external-claim` is removed, **do not** push, amend, force-push, rebase, merge, toggle auto-merge, or launch a competing remediation session. PaulBot is the sole writer for review, branch update, required checks, and merge.
4. **No unilateral reclaim after handoff:** Before handoff, the current producer may restore `external-claim` when more edits are needed. **After handoff**, an external coding session must not restore `external-claim` or reclaim remediation merely because PaulBot found an issue; only an explicit operator-requested ownership transfer may return the PR to an external producer.
5. **PR sizing & commits:**
   - Use short, imperative, sentence-case commit messages. Never amend a handed-off head.
   - Prefer PRs below **500 changed lines** and **20 changed files**; split larger features into independently testable slices or explain explicitly why a slice cannot be split.
   - Report draft age separately from landing age (landing latency starts at the latest ready exact head, not when the draft opened).
6. **Never perform unrequested GitHub mutations:** Direct production deploys, migrations, issue/PR mutations, ready-state changes, and merges require explicit user/workflow authorization.

## Step-by-Step Producer Handoff Checklist

1. Check size and cleanliness: `git status` and `git diff --stat origin/master...HEAD`.
2. Verify all targeted tests pass on the exact commit being pushed.
3. Confirm PR body contains:
   - **Summary & Why**
   - **Affected Pages / Routes / Surfaces**
   - **Validation Run** (exact commands + pass/fail results)
   - **Manual Verification / Screenshots** (if UI-visible)
4. Push branch and confirm remote SHA matches `git rev-parse HEAD`.
5. Only when authorized to hand off: mark PR ready and remove `external-claim`. Distinguish local producer completion from PaulBot landing completion when reporting back to the user.

## References

- [Landing Process](../../../docs/landing-process.md)
- [Coding Conventions](../../../docs/codebase/CONVENTIONS.md)
- [Testing & CI Flow](../../../docs/codebase/TESTING.md)
