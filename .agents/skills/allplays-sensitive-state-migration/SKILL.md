---
name: allplays-sensitive-state-migration
description: Use when moving secrets, bearer URLs, payer data, provider requests or PII into private Firestore records or editing backfill and scrub scripts.
---

# ALL PLAYS Sensitive-State Relocation & Backfills

Moving sensitive state out of client-readable documents into server-private storage requires an exhaustive alias inventory, producer-first deployment order, and transactional backfills.

## When to Use

- Removing or relocating a readable secret, bearer URL, session ID, payer identity, PII field, or exact provider request from any Firestore collection.
- Authoring or editing a backfill/repair script in `_migration/` or `scripts/` (such as RSVP PII sanitization or private-state migration).
- Adding or changing a read-model sanitizer or private-field allowlist/denylist.

## Hard Invariants

1. **Never run privileged migrations casually:** `_migration/` scripts are one-off privileged operations. Never run one against a real Firebase project without explicit authorization, a verified project target, and a tested dry-run mode.
2. **Repository-wide inventory first:** Inventory historical documents before removing a readable secret, bearer URL, session ID, payer identity, or exact provider request from a schema. Search repository-wide for every collection, read model, nested reminder/retry field, and legacy alias that stores the same class of state; a backfill for one product or document type does not cover another.
3. **Derive detector, copy, and scrub sets from the complete reader alias set:** Derive the migration detector, private-state copy, and scrub set from the complete production read-model alias set, including the reader's sanitizer/private-field constants and every named object or array container it traverses.
4. **No lazy-only migration:** Lazy migration on the next client call is insufficient because an already-issued capability or webhook may finish without another client call.
5. **Fail-closed release ordering:** Deploy every producer and webhook consumer that understands the private replacement first, then run an idempotent transactional production backfill in the same fail-closed release before publishing the remaining application.

## Step-by-Step Workflow

1. **Audit every reader and writer:** Grep `js/`, `apps/app/src/`, `functions/`, `services/chatgpt-mcp/`, `firestore.rules`, and `scripts/` for the field family and every legacy alias or container (flat fields, nested objects, reminder/retry maps, array entries).
2. **Share sanitizer constants:** Import the reader's sanitizer/private-field constants directly into the migration core so detection, private-state copy, and readable-field scrub cannot diverge.
3. **Implement idempotent transactional backfill + dry-run:** Ensure re-running the migration on already-migrated or partially-migrated documents preserves private-state precedence and never overwrites newer private records with stale readable aliases.
4. **Verify deploy ordering in `deploy-prod.yml`:** Confirm producers/webhooks deploy before the backfill step, and remaining app/rules components gate on backfill completion.

## Required Validation

Add table-driven regressions with each flat alias, nested-object alias, and array-entry alias as the only historical private state; prove detection, private copy, and scrub each run so a top-level spelling table cannot hide omitted containers. Also test legacy webhook completion, private-state precedence, dry-run behavior, and deploy ordering for every affected schema.

```bash
npx vitest run \
  tests/unit/agent-regression-guidance.test.js \
  tests/unit/rsvp-note-privacy-rules.test.js \
  --reporter=verbose
```

## Additional checks

Test each alias as the sole historical field, including nested arrays, and prove detection, private copy and scrub independently. Deploy compatible producers and webhook consumers before backfill and block publication on incomplete migration.

## References

- [Sensitive-State Relocation, Backfill & Scrub Checklist](references/backfill-and-scrub-checklist.md)
- [Public Data Boundary Migration](../../../docs/security/public-data-boundary-migration.md)
- [RSVP Family Projection Rollout](../../../docs/security/rsvp-family-projection-rollout.md)
- [Codebase Concerns](../../../docs/codebase/CONCERNS.md)
