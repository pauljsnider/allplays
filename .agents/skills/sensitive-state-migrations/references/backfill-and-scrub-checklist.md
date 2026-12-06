# Sensitive-State Relocation, Backfill & Scrub Checklist

## 1. Repository-Wide Historical Inventory

- Inventory historical documents before removing a readable secret, bearer URL, session ID, payer identity, or exact provider request from a schema.
- Search repository-wide for every collection, read model, nested reminder/retry field, and legacy alias that stores the same class of state; a backfill for one product or document type does not cover another.
- Derive the migration detector, private-state copy, and scrub set from the complete production read-model alias set, including the reader's sanitizer/private-field constants and every named object or array container it traverses.

## 2. Table-Driven Alias Regressions

- Add table-driven regressions with each flat alias, nested-object alias, and array-entry alias as the only historical private state; prove detection, private copy, and scrub each run so a top-level spelling table cannot hide omitted containers.

## 3. Idempotency, Dry-Run & Deploy Ordering

- Lazy migration on the next client call is insufficient because an already-issued capability may finish without another call.
- Deploy every producer and webhook consumer that understands the private replacement first, then run an idempotent transactional production backfill in the same fail-closed release before publishing the remaining application.
- Every backfill script must support a safe `--dry-run` mode, explicit target-project confirmation, paginated iteration (never unbounded collection loads — see `#5025`), and idempotent re-execution.

## 4. Required Test Matrix

Test all five boundaries for every affected schema:
1. Legacy webhook completion against historical documents.
2. Private-state precedence when both private and legacy fields exist.
3. Complete flat-and-nested readable-field scrubbing across every object and array container.
4. Dry-run behavior (reports counts accurately without mutating documents).
5. Deploy ordering (producers + webhook consumers before backfill before remaining app).
