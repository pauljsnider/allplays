---
name: live-game-scoring-and-overlays
description: Guides ALL PLAYS live trackers, Diamond Scorebook engine builds, score orientation, clock/wrap-up state, team visibility flags, and broadcast overlays.
metadata:
  surface: live-scoring-and-overlays
  owner: allplays
---

# Live Game Scoring, Diamond Engine & Broadcast Overlays

Use this skill whenever editing live game trackers (`track-live.html`, `track-basketball.html`, `track-statsheet.html`, `StandardTracker.tsx`), Diamond Scorebook (`apps/app/src/lib/diamondScorebook/`, `functions/diamond-engine/`), badge scoreboard controller (`functions/badge-score-*.cjs`), match reports (`game.html`, `GameDetail.tsx`), game wrap-up / AI summaries, team playing-time visibility settings, or broadcast overlays (`live-game-overlay.html`, `live-game.html`, `widget-scoreboard.html`).

## Non-Negotiable Invariants

1. **Preserve `scoreOrientation` (`venue` vs. legacy `Us/Opponent`) across all 7 surfaces:** Every scoring, statsheet, wrap-up, badge, overlay, public API, or shared-schedule mirror change MUST be verified for **away games (`isHome === false`)** — see [the 7-surface score orientation matrix](references/score-orientation-matrix.md) (PR `#5124`).
2. **Protect the clock, period, and wrap-up state machine:**
   - Advancing a period must reset the period clock without zeroing the tracker event counter (`#5500`), and changing periods while paused must still persist and broadcast (`#5154`, `#5155`).
   - Completing game wrap-up must stop the live clock (`#5497`) and **never** overwrite a coach-reviewed saved AI summary (`#5496`).
   - Newly created games must start at `0-0` (`#5327`); score/stat/clock writes must not prematurely flip future games to `LIVE` (`#5321`); queued substitutions must apply atomically (`#5185`, `#5186`).
   - Anchor overlay clocks to the persisted snapshot timestamp (`liveClockUpdatedAt` in a format accepted by both legacy and React clock mappers — `#5124`).
3. **Propagate visibility settings end-to-end:** Team settings like `excludePlayingTime` must apply consistently across legacy reports, live views, React web/iOS/Android views, AND saved/generated AI match summaries without hiding the entire summary (`#5505`–`#5513`).
4. **Keep the compiled Diamond Scorebook engine in sync:** Whenever editing `apps/app/src/lib/diamondScorebook/` or `functions/tsconfig.diamond.json`, rebuild `functions/diamond-engine/` with `npm run build:diamond-engine` and verify `npm run check:diamond-engine` exits clean.
5. **Overlay & viewer resilience:** Keep `live-game-overlay.html` and `live-game.html` usable under restricted browser storage (`localStorage`/cookies disabled) and older viewports without `100dvh` (`#5217`, `#5218`), and preserve full-game cumulative totals across live windows and resets (`#5126`, `#5127`).

## Detailed Reference

Read [the 7-surface score orientation matrix](references/score-orientation-matrix.md) and `docs/live-aggregate-writers.md` before changing any score or clock write path.

## Required Validation

```bash
# Diamond Scorebook engine & full Diamond PR suite
npm run build:diamond-engine
npm run test:diamond:pr

# Focused live-tracker, overlay, and statsheet unit regressions
npx vitest run tests/unit/live-game-overlay.test.js \
  tests/unit/track-live-state.test.js \
  tests/unit/track-basketball-finish-timer.test.js \
  tests/unit/track-basketball-substitution-undo.test.js \
  tests/unit/track-statsheet-apply.test.js --reporter=verbose
```
