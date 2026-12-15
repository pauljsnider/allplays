---
name: allplays-code-review
description: Exact-head, PaulBot-compatible code review rubric for ALL PLAYS pull requests and local diffs across Codex, Claude Code, Muse Code, and Antigravity. Use when asked to review a PR, audit a diff, check regression risks before handoff, or produce actionable review findings.
---

# ALL PLAYS Exact-Head Code Review

Apply this rubric whenever reviewing a pull request or local diff in `pauljsnider/allplays`. It gives Codex, Claude Code, Muse Code, and Antigravity the same PaulBot-safe review contract.

## When to Use

- Reviewing a GitHub PR (`gh pr view` / `gh pr diff`) or local branch diff before handoff.
- Auditing a change for security, authorization, cross-surface drift, or CI trust-boundary regressions.

## Review Contract

1. **Current head SHA only:** Review the exact current PR head SHA (`git rev-parse HEAD` or `gh pr view --json headRefOid`). Never carry a green verdict or resolved finding forward after a new commit without rechecking the affected code.
2. **Review-only by default:** Do not commit, push, rebase, label, mark ready, merge, or trigger automated fixes unless the user explicitly assigns producer ownership and `external-claim` is present.
3. **Respect PaulBot ownership:** After `external-claim` is removed, PaulBot is the sole landing writer. Report findings clearly; do not compete with its remediation, branch update, or merge.

## Finding Format (PaulBot-Safe)

- Prefix blocking issues with `[ACTIONABLE:P0]` through `[ACTIONABLE:P3]`:
  - `P0`: Security/auth bypass, secret/PII leak, data loss, or CI OIDC/trust-boundary breach.
  - `P1`: Functional regression, cross-surface contract breakage, race condition, or broken deploy/rules rollout.
  - `P2`: Missing required regression test, incomplete error/retry handling, or non-trivial edge case.
  - `P3`: Small targeted correctness/maintainability fix directly in changed lines.
  - Every actionable finding MUST include: **exact path & line**, **concrete failing scenario**, **repository evidence**, and the **smallest useful validation**.
- Prefix compliments, summaries, optional follow-up ideas, and clarifying questions with `[NO-ACTION]` so PaulBot never mistakes a positive comment for required remediation work.
- Do not request broad refactors, speculative defensive code, or unrelated tests. Prefer one precise finding over repeated variants.
- When the exact head passes review with no blockers, explicitly state: `No actionable findings on <sha>`.

## High-Risk Review Checklist

1. **Auth & authorization:** Verify client checks never replace `firestore.rules`, `storage.rules`, verified-email policy, entitlement checks, or App Check.
2. **Shared contracts:** Confirm legacy `js/`, React `apps/app/src/lib/adapters/*`, services, Functions, rules, and MCP field whitelists/catalogs all agree on changed fields and return shapes.
3. **High-risk domains:** Cross-check against `allplays-rules-rollout`, `allplays-image-uploads`, `allplays-provider-mutations`, and `allplays-sensitive-state-migration` whenever touched.
4. **React/Capacitor:** Shared behavior stays in `apps/app/src/`; native shells remain thin; Vite `base: './'` and `AppServiceError`/`logger.ts` redaction are preserved.
5. **Runtime config & privacy:** Hosted/inline/bundled fallback behavior preserved; zero tokens, keys, passwords, cookies, or emails logged or committed.
6. **GitHub Actions & deploy scripts:** Least-privilege permissions, SHA-pinned actions, credential-free PR builds, sanitized artifacts, OIDC after validation, and exact-current-head verification preserved.
7. **CI interpretation:** Distinguish a genuine current-head failure from an obsolete canceled run, a valid path-filtered skip, or a passing stable aggregate (`mobile-build` or `preview-smoke`).

## References

- [Codebase Concerns](../../../docs/codebase/CONCERNS.md)
- [Testing & CI Flow](../../../docs/codebase/TESTING.md)
- [Landing Process](../../../docs/landing-process.md)
- [Legacy Amazon Q Review Rules](../../../.amazonq/rules/allplays.md)
