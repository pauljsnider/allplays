---
name: sensitive-state-migrations
description: Guides sensitive-state relocation, historical Firestore backfills, alias scrubbing, and fail-closed deploy ordering for _migration scripts.
metadata:
  surface: migrations-and-privacy
  owner: allplays
---

# Sensitive-State Relocation & `_migration/` Playbook

Use this skill whenever removing or relocating readable secrets, bearer URLs, session IDs, payer identity, exact provider requests, or PII fields from Firestore schemas, or writing/updating `_migration/` backfill scripts.

## Non-Negotiable Rules

- **Never run a `_migration/` script against a live Firebase project** without explicit operator authorization and a verified target project.
- **Inventory before removing:** Search repository-wide for every collection, read model, nested reminder/retry field, and legacy alias that stores the same class of state. A backfill for one product or document type does not cover another.
- **Derive from the complete production alias set:** Base the migration detector, private-state copy, and scrub set on the reader's sanitizer/private-field constants and every named object or array container it traverses.
- **Never rely on lazy migration alone:** An already-issued capability or webhook may complete without another client call.
- **Fail-closed deploy order:** Deploy every producer and webhook consumer that understands the private replacement first, then run an idempotent transactional production backfill in the same fail-closed release before publishing the remaining application.

## Complete Checklist

Read [the backfill and scrub checklist](references/backfill-and-scrub-checklist.md) and `_migration/MIGRATION-README.md` before writing migration or scrubbing code.

## Required Validation

```bash
npx vitest run tests/unit/agent-regression-guidance.test.js --reporter=verbose
# Plus the owning migration / backfill / webhook unit suites with dry-run & table-driven alias regressions
```
