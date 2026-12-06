---
name: architecture-performance-and-realtime-state
description: Enforces ALL PLAYS startup lazy-hydration, Firestore listener cleanup, UID-keyed state resets, bounded batching, and safe monolith decomposition.
metadata:
  surface: architecture-and-performance
  owner: allplays
---

# Architecture, Performance & Real-Time State

Use this skill whenever adding Firestore `onSnapshot` listeners, page startup loaders, caching/hedged reads, pagination, batch loops, route-chunk recovery, or modifying high-churn monoliths (`js/db.js`, `functions/index.js`, `scheduleService.ts`, `firestore.rules`).

## Non-Negotiable Architecture Rules

1. **Keep optional work off startup and first paint:** Defer optional AI helpers, admin telemetry, redundant calendar discovery, and secondary details until the user activates that tab/panel (`#5064`, `#5068`, `#5197`, `#5213`, `#5214`, `#5215`, `#5259`). Lazy-load heavy dialogs and role-only panels (`AppSearchDialog`, `NotificationInboxSheet`, `ScheduleStaffTools`).
2. **Cleanly tear down every real-time subscription:** Every `onSnapshot` listener must unsubscribe on unmount, logout (`#5133` broke production smoke!), feature disable (`#5071`), and identity change, and must avoid churn/re-subscribe loops (`#5079`).
3. **Key retained shell and service state to `auth.user?.uid`:** Never carry cached team access, parent tools state, or inbox items across sign-out or account switch (`#5180`, `AppShell.tsx` `reportedScheduleAccess` pattern).
4. **Bound every fan-out, history read, and background loop:** Cap replay/engagement histories (`#5044`), paginate deletions/scrubs (`#5025`), use fixed-concurrency mappers instead of unbounded `Promise.all` (`#5090`), and stop ordered batch jobs when the runtime budget is exhausted (`#4944`).
5. **Preserve chunk-load resilience and bundle budgets:** Recover transient route-chunk errors without discarding page state (`#5048`), avoid barrel imports that pull Firebase/native code into startup, and verify `npm run app:check-bundle-size`.

## Detailed Reference

Read [performance, realtime & monolith decomposition rules](references/performance-and-monoliths.md) before changing data-loading lifecycles or extracting code from monolithic modules.

## Required Validation

```bash
npm --prefix apps/app run test:ci
npm run app:build
npm run app:check-bundle-size
# When changing performance instrumentation or startup measurements:
npm run app:validate-performance-measurements
```
