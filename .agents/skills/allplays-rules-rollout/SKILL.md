---
name: allplays-rules-rollout
description: Use when changing Firestore or Storage rules, indexes, rule deployment scripts or callable migrations for web and installed Capacitor clients.
---

# ALL PLAYS Security Rules & Compatibility Rollouts

Firestore (`firestore.rules`) and Storage (`storage.rules`) are authoritative security boundaries, never optional client validation.

## When to Use

- Editing `firestore.rules`, `storage.rules`, or `firestore.indexes.json`.
- Removing a client Firestore write path in favor of a Cloud Function callable.
- Editing rules compilation, compaction, compatibility generation, or deployment-provenance logic in `scripts/` or `.github/workflows/deploy-prod.yml`.
- Do **not** use for routine UI-only edits that do not change data access, paths, or authorization.

## Hard Invariants

1. **Emulator-only testing:** Rules tests MUST run against the local Firebase emulators with project `demo-allplays`. Never point tests at `game-flow-c6311`.
2. **Callable-first compatibility rollout:** When a rule removes a client write path in favor of a callable, use a staged compatibility rollout:
   - Deploy the callable first.
   - Keep a narrowly generated transitional compatibility rule while updated callers publish.
   - Activate the exact server-only final rule only after callers are ready.
3. **Packaged Capacitor native client gate:** Packaged Capacitor callers do not update with Hosting; retain compatibility until an explicit protected gate proves every supported installed native version uses the callable.
4. **Fail-closed live classification:** Classify the active rules against exact current and deployed-baseline final/compatibility sources, preserve an established final boundary even if the gate is later unset, and block rather than reopen permissions whenever the Rules API is unreadable or the active source is unrecognized.
5. **Isolated baseline-SHA reconstruction:** Rebuild a historical baseline variant only from an isolated checkout of that exact baseline SHA using its complete generation pipeline, including generator, transformers, compactors, helper modules, configuration, dependency lock, and compatible runtime; only a retained exact deployed artifact is an acceptable substitute. Current-workspace code or dependencies must never establish historical deployment provenance.
6. **Run-ID-bound deployment markers:** A SHA does not identify a same-commit deployment retry: bind component markers to their workflow run ID, compare them with the latest prior production run of any conclusion (excluding the current run), and treat a different or missing identity as ambiguous until live exact-source classification resolves it. A successful run-history query with no prior run still has a missing identity and must not make an older marker trustworthy; paginate the complete durable component-deployment history past incomplete or inactive records, retain a valid component baseline for live classification when successful workflow history has expired or its commit is unavailable, and always classify identical pre-migration writable final/compatibility candidates as compatibility.

## Step-by-Step Workflow

1. **Search all consumers before editing rules:** Search `js/`, `apps/app/src/`, `functions/`, and `services/chatgpt-mcp/` for every collection/path touched by the rule change.
2. **Write failing allow/deny emulator tests first:** Cover global admin, team owner/admin, parent, verified-email, entitlement, and unauthorized cross-team/anonymous actors.
3. **Check compacting & compatibility generators:** If touching certificate defaults or generated rules variants, inspect `scripts/compact-firestore-rules.mjs` and `scripts/build-certificate-defaults-compat-rules.mjs`.
4. **Verify deploy order and partial-failure boundaries:** Confirm `deploy-prod.yml` deploys changed rules/indexes before application components and fails closed on partial failures at every boundary.

## Required Validation

```bash
# Run the targeted rules suite(s)
npx vitest run tests/unit/certificate-defaults-rules.test.js --reporter=verbose

# Full emulator-backed Firestore + Storage rules suite
npm run test:storage-rules:ci

# CI rules deploy guard
npm run ci:firebase-rules
```

## Additional checks

Test both same-commit retries and expired history. Compare run IDs and rebuild historical variants only with their original complete pipeline. Preserve an established final boundary when the native gate is unset.

## References

- [Rules-to-Callable Compatibility Rollout Checklist](references/rollout-checklist.md)
- [ALL PLAYS Security Anti-Patterns Checklist](references/security-anti-patterns.md)
- [Architecture](../../../docs/codebase/ARCHITECTURE.md)
- [Testing & CI Flow](../../../docs/codebase/TESTING.md)
- [Codebase Concerns](../../../docs/codebase/CONCERNS.md)
- [Classic Rules Contract Limitations](../../../docs/testing/classic-rules-contract.md)
