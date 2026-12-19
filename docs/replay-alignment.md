# Replay alignment foundation (#5546)

`js/replay-alignment.js` is a dependency-free timing resolver for a game the caller has already permission-checked. It reuses the existing replay source boundary. This change does not wire any page, add a network endpoint, start a backfill, store player information, or change published replay behavior.

## Input contract

- Use canonical action IDs from the authorized event list; duplicates and missing IDs do not resolve. For automatic playback start mark exactly one **actual game start** event with `isGameStart: true`. Do not infer kickoff from the schedule, first score or first visible row.
- `recording` binds the linked YouTube video ID to the caller's current replay revision (including trim/replacement). Pass `durationSec` and evidence-backed segments with media bounds and paired UTC capture and media samples: `{ source: 'capture' | 'camera_clock', wallSec, mediaSec, uncertaintySec }`. Use UTC seconds everywhere. Explicit segment breaks represent recording gaps; video-player pauses do not. With only a YouTube actual broadcast start, the output is a review range, not a playback position.
- An occurrence range is for trusted physical action timing. A scoreboard tap belongs in `tapWallRange`; any calibrated play-to-tap delay is a separate `tapLagRangeSec`. Legacy finalization/write timestamps and uncalibrated stream-relative fields are not occurrence evidence. Mark known batch/stale observations; use conservative search ranges or no result for weak evidence.
- Normalize non-scoring clock cues as `{ period, epoch, runId?, direction: 1 | -1, running, wallSec, clockSec, uncertaintySec }` in occurrence order. End spans on pauses/resets and never join across periods or tracker epochs. Minute-only evidence needs a known run ID and explicit non-scoring/running provenance; no inference from an isolated period label.
- A separately verified clip mark is accepted only when bound to the current video ID and revision. Build a request-scoped resolver once and reuse it across actions. Rebuild when asset or event revisions change.

`resolveEvent(eventId)` supplies playable bounds only for confirmed/estimated events and a separate review range when ambiguous. The event range is never clamped into recording coverage; only clip padding is clamped. `resolveGameStart()` supplies an unpadded seek only when supported, otherwise null. Players should then leave ordinary playback intact. Lead-in defaults to 8 seconds, tail to 7 seconds.

## Until wired

The adapters still need to establish which raw tracker fields are reliable for each historical sport, ingest authorized non-scoring recorder markers, and map ordered but unmatched legacy transitions. No dynamic landmark matching, automatic pause discovery, or end-to-end footage accuracy is claimed by this foundation. Unknown legacy entry delay uses a review-only 0–30 second heuristic, not a guarantee that a play is inside the window. The next slice should run the redacted held-out footage/shadow plan in #5546 before enabling automatic links. UI consumers: #5547, #5549, #5548.
