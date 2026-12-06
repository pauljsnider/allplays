# 7-Surface Score Orientation & Live-State Matrix

Synthesized from PR `#5124` (18 review findings on away-game score orientation and clock synchronization) and `[Live-track QA]` (`#5496`–`#5513`).

## 1. Score Orientation Contract (`scoreOrientation: 'venue'` vs. Legacy `Us/Opponent`)

Historical legacy games often stored team-first scores (`homeScore` = managed team, `awayScore` = opponent) even when `isHome === false`. Newer writers (React wrap-up, badge controller, venue-oriented finishes) persist `scoreOrientation: 'venue'` (`homeScore` = home team, `awayScore` = away team).

**Audit all 7 surfaces whenever modifying score reads, writes, or `scoreOrientation`:**

| # | Surface | Files | Away-Game (`isHome === false`) Trap to Verify |
| --- | --- | --- | --- |
| 1 | Legacy live tracker & finish | `js/live-tracker.js`, `js/live-tracker-finish.js`, `track-live.html` | Resuming a historical away game without local state must respect stored orientation; persisting converted completion scores must also persist `scoreOrientation: 'venue'`. |
| 2 | Basketball beta tracker | `js/track-basketball.js`, `track-basketball.html` | Switching an away game from the live tracker to basketball beta must normalize venue scores cleanly. |
| 3 | Statsheet replacement | `track-statsheet.html`, `js/live-tracker-finish.js` | Replacing an away game's stats via statsheet must overwrite `scoreOrientation` to match the written score order. |
| 4 | React tracker & wrap-up | `apps/app/src/lib/adapters/legacyScoreOrientation.ts`, `js/game-day-wrapup.js`, `GameDetail.tsx`, `StandardTracker.tsx` | React wrap-up and match reports must not double-swap or misclassify venue scores completed by legacy trackers. |
| 5 | Badge scoreboard controller | `functions/badge-score-api.cjs`, `functions/badge-score-core.cjs` | Map `Us` to the game's actual home/away side; preserve badge-only scores when resuming legacy tracker; keep `liveClockUpdatedAt` compatible with React clock mappers; include paused clock state on period change. |
| 6 | Live viewers & overlays | `js/live-game.js`, `js/live-game-overlay.js`, `js/live-game-overlay-model.js`, `widget-scoreboard.html` | Swap overlay team photos *together* with venue-oriented team names; normalize historical event scores before switching labels; anchor overlay clock to persisted snapshot time so late-opening viewers stay accurate; keep legacy viewer clocks advancing between badge commands. |
| 7 | Public Team API & shared mirrors | `functions/public-team-api-core.cjs`, `js/shared-schedule-sync.js` | Preserve `scoreOrientation` through public client mappers and normalize source scores *before* creating shared-schedule mirror docs for linked opponent teams. |

## 2. Live Game & Wrap-Up Verification Checklist

- **Start state:** Newly created games initialize at `0-0` with no phantom points (`#5327`).
- **Period transitions:** Advancing period resets the period clock while preserving the logged event counter (`#5500`); paused period changes persist and broadcast (`#5154`, `#5155`).
- **Completion & AI summaries:** Completing wrap-up stops the clock (`#5497`), locks live chat/reactions (`#4558`), preserves coach-reviewed saved AI drafts (`#5496`), and respects `excludePlayingTime` without suppressing the rest of the summary (`#5513`).
- **Basketball tracker parity:** Verify shot types (2pt/3pt/FT), steals, blocks, and consistent "Standard" tracker semantics (`#5501`).
