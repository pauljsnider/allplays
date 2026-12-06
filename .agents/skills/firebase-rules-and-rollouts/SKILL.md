---
name: firebase-rules-and-rollouts
description: Guides Firestore and Storage security rule edits, authorization hardening, and Rules-to-Callable compatibility rollouts with emulator tests.
metadata:
  surface: firebase-rules
  owner: allplays
---

# Firebase Rules & Compatibility Rollouts

Use this skill whenever editing `firestore.rules`, `storage.rules`, `firestore.indexes.json`, rule compaction/compatibility scripts, or migrating any client write path to a callable Function.

## Non-Negotiable Principles

- `firestore.rules` (~248 KB) and `storage.rules` (~20 KB) are the real authorization boundaries — never rely on client-side checks alone.
- Every rule change requires both **allow** and **deny** emulator-backed tests against project `demo-allplays` (never a live project).
- Never drop a client write path in one step when older web or packaged Capacitor iOS/Android clients still call it; use the staged compatibility rollout in [the rollout checklist](references/rollout-checklist.md).

## Workflow

1. **Inventory every caller and role first:**
   - Search root `*.html`, `js/`, `apps/app/src/`, `functions/`, and `services/chatgpt-mcp/` for every read/write against the affected collection or Storage path.
   - Check [security anti-patterns](references/security-anti-patterns.md) derived from recurring ALL PLAYS security findings (exact `(teamId, playerId)` pair auth, immutable ownership, verified email claims, role/channel isolation, URL/XSS validation, and throttle boundaries).
2. **Add failing allow/deny emulator tests before editing rules:**
   - Place tests in the owning `tests/unit/*-rules*.test.js` suite.
   - Test unauthenticated, unrelated signed-in user, unverified email (where required), non-admin team member, delegated scorekeeper/videographer, parent, and team admin/owner paths explicitly.
3. **Edit rules cleanly and check compaction/size:**
   - Keep helper functions focused; avoid duplicating role predicates across collections.
   - Run `npm run ci:firebase-rules` to verify syntax, compaction (`scripts/compact-firestore-rules.mjs`), and deploy-guard invariants.
4. **If removing a client write path in favor of a callable Function:**
   - Follow [the compatibility rollout checklist](references/rollout-checklist.md) in full, including Capacitor installed-version gating, exact baseline SHA reconstruction, and run-ID bound deployment markers.

## Required Validation

```bash
# Focused rule test (example)
firebase emulators:exec --only firestore,storage --project demo-allplays \
  "npx vitest run tests/unit/my-rules.test.js --reporter=verbose"

# Full emulator-backed security & storage rules suite
npm run test:storage-rules:ci

# Rules deploy-guard & compaction validation
npm run ci:firebase-rules
```

## References

- [Recurring ALL PLAYS security anti-patterns](references/security-anti-patterns.md)
- [Rules-to-Callable compatibility rollout & provenance checklist](references/rollout-checklist.md)
