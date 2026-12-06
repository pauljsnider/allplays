# ALL PLAYS UX & Daily QA Regression Checklist

Synthesized from recurring `[Daily QA]`, `[Live-track QA]`, and `ux-improvement` issues. Audit every applicable row before finishing a UI PR.

## 1. Loading, Empty, Partial & Error States

- **Wait for load before rendering status or empty copy (`#5504`, `#5498`, `#5363`, `#1797`, `#4529`):** Never flash `"LIVE NOW"`, `"No summary available"`, `"No events logged"`, or signed-out chrome while a fetch is still in flight.
- **Keep primary workflows unblocked (`#5259`, `#1945`):** Enable roster actions and show schedule lists before optional secondary details or collapsible import tools finish loading.
- **Render partial data and preserve lists on retry (`#5347`, `#5130`, `#5174`):** When one secondary source fails or pagination retries fail, keep already-loaded rows visible and surface a scoped retry banner (`DetailLoadErrorState.tsx`).
- **Distinguish search-empty from first-run-empty (`#1900`):** Filtering/searching to zero matches must render a "No matching results" state with a clear filter reset — never the first-run onboarding card.
- **Block saves until authoritative data loads (`#4799`, `#4350`, `#1845`):** Disable edit/save controls until initial state loads; preserve or explicitly warn on unsaved per-team edits when switching teams so stale toggles cannot save to the wrong team.

## 2. Forms, Controls & Feedback

- **No dead `window.confirm` / `window.alert` (`#5325`, `#5358`):** Always confirm destructive actions using `apps/app/src/components/Modal.tsx`.
- **Explain disabled primary actions (`#5375`):** Never leave a primary button disabled with no visible validation hint explaining what field is missing or invalid.
- **Make Retry buttons actually retry (`#5512`, `#5393`, `#4303`):** Every Retry button must clear prior error state and re-invoke the real loader/export (including failed ICS exports, application lists, and global search).
- **Typeable inputs & clear creation confirmation (`#5502`):** Ensure date/time inputs can be typed as well as picked, and show explicit success feedback/navigation after Create so resetting a form does not look like a silent failure.
- **Soft conflict warnings (`#5386`, `#5366`, `#5365`):** Warn clearly (without silently corrupting data) on overlapping same-team game/practice times, past-date practice creation, and duplicate active jersey numbers on one roster.

## 3. Filters, Search, Counts & Multi-Pane Views

- **Filter/count parity (`#5417`):** Summary badges and section headers must display the filtered count (or `X of Y`) rather than an unfiltered total.
- **Multi-pane selection reconciliation (`#5368`):** When search or filters exclude the currently open conversation/detail item, clear or switch the detail pane instead of leaving a hidden item open.
- **Search ranking & keyboard safety (`#5413`, `#5418`, `#4495`):** Rank exact player/team matches above help articles; do not group text-search results under a misleading ZIP heading; do not let the mobile keyboard Search key accidentally activate the first result.
- **No silent list truncation (`#5328`):** If a card caps visible items (e.g., Home Upcoming), show the total count and a direct path to see all items.
- **Filtered reordering (`#5142`):** Reordering items while a filter (e.g., media type) is active must preserve the global ordering of unfiltered items.

## 4. Domain Semantics & Copy Integrity

- **Practices stored in `games` (`#5317`):** Check event type before rendering scores, `0-0` chips, or game-day controls so practices never look like scored games.
- **Time-aware actions (`#5419`, `#5321`):** Do not prompt for RSVP on past events; guard live status display and transitions against future/finished games.
- **Player vs. team history isolation (`#5421`, `#5387`, `#5322`):** A newly added player must not inherit historical team events or stat rankings from games before they were tracked; never surface pseudo-players like `"Team schedule"` in RSVP prompts.
- **Multi-child family UX (`#5392`, `#5379`, `#3929`):** Require explicit child selection for parent access requests and default family RSVP to individual responses when children have differing saved notes.
- **Hero metadata & copy polish (`#5394`, `#5377`, `#5499`, `#5503`, `#5323`, `#5378`):** Keep start time and Watch/stream status visible on next-event cards; avoid mid-sentence text clipping in normal views; check pluralization (`"1 foul"`, not `"1 fouls"`); keep labels consistent (`Assignments`, avoid duplicate `'Admin ·'`); preserve team/role context when navigating to and back from Help.
