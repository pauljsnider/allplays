# Performance, Real-Time State & Monolith Decomposition

## 1. Startup Hydration & Lazy Loading

- **Never block initial paint on optional features:** Keep optional AI modules (`#5213`, `#5215`), admin telemetry (`#5064`, `#5068`), legacy admin page hydration (`#5197`), redundant mobile calendar discovery (`#5214`), and secondary roster details (`#5259`) off the initial render path.
- **Dynamic imports for heavy surfaces:** Follow the existing pattern in `App.tsx`, `AppShell.tsx`, and `loadScheduleStaffTools.ts` — dynamically import push registration, search dialogs, notification inbox sheets, and staff-only editors when opened.
- **No eager barrel re-exports:** Do not add index barrels that hide a legacy/native boundary or drag heavy Firebase SDKs into the initial Vite chunk.
- **Route timing accuracy:** Rebaseline route timing spans during the render that first observes a new `pathname + search` so dwell time on the previous route is never attributed to the next route (`AppShell.tsx` pattern).

## 2. Real-Time Subscriptions & Identity Isolation

- **Mandatory teardown triggers:** Unsubscribe Firestore listeners on:
  1. Component unmount or page teardown.
  2. Sign-out (`#5133` — post-logout assignment reads broke production smoke).
  3. Feature/chat disable or background pause (`#5071`, `useAppForegroundState`).
  4. Account/UID switch (`#5180`).
- **Stabilize subscription inputs (`#5079`):** Memoize query keys and listener dependencies so re-renders do not tear down and recreate `onSnapshot` subscriptions on every frame.
- **UID-keyed retained state (`#5180`):** Any state retained across route transitions (e.g., `reportedScheduleAccess`, cached parent tools, app data cache) must carry `userId` and ignore/reset whenever `userId !== auth.user?.uid`.
- **Legacy-data compatibility in counters (`#5260`):** Guard unread badges and conversation aggregators against legacy document shapes so a legacy staff conversation cannot stall badge updates.

## 3. Bounded Queries, Concurrency & Recovery

- **History & list caps (`#5044`, `#5059`):** Bound classic replay engagement histories (100 items) and native practice detail fallbacks explicitly.
- **Paged deletes & scrubs (`#5025`):** Account deletion and cleanup jobs must paginate Firestore queries rather than loading unbounded collections into memory.
- **Fixed-concurrency fan-out (`#5090`, `#5056`):** Use bounded concurrency helpers for calendar syncs and batch Firebase Auth lookups for chat notifications instead of unbounded `Promise.all`.
- **Runtime-budget cutoffs (`#4944`):** Scheduled reminder/cleanup jobs must check remaining execution budget before fetching the next page and exit cleanly rather than timing out mid-batch.
- **Route-chunk recovery (`#5048`):** Recover transient Vite/dynamic-import chunk errors after deploys without wiping user input or page state.

## 4. Safely Decomposing High-Churn Monoliths

ALL PLAYS has four high-churn monoliths (`docs/codebase/CONCERNS.md`): `js/db.js`, `functions/index.js`, `apps/app/src/lib/scheduleService.ts`, and `firestore.rules`.

- **Extract pure logic first:** Move pure validation, mapping, and state transitions into focused modules (`functions/*-core.cjs`, `apps/app/src/lib/*Logic.ts`, small ES modules in `js/`) while keeping existing public exports intact.
- **Avoid unrelated churn:** Never reformat or refactor untouched sections of a monolith in a bug-fix PR; search every consumer before changing an exported signature.
