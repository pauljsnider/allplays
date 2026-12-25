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

## One-offset timing from stream start (primary path)

`js/replay-tap-timing.js` is the production path for YouTube live replays. Every tracker tap stores `Date.now()` in milliseconds (finalized `events.timestamp`, live `createdAt`), so **video position = tap time − stream start**. One offset covers the whole recording, halftime included, with no game-clock math, anchors, or manual setup.

- Stream start comes from YouTube `liveStreamingDetails.actualStartTime` minus a measured 6.5s ingest correction (`YOUTUBE_START_CORRECTION_SEC`; +6s Dec 19 and +7s Nov 21 versus the burned-in camera clock) (plus `actualEndTime` and `contentDetails.duration`). The `syncGameReplayTiming` callable resolves the game's current replay video on the server, fetches that metadata once, and stores `game.replayTiming = { videoKey, revision, status, startedAtMs, endedAtMs?, durationSec, source }`. `videoKey` is `sha256("youtube:" + videoId)`; the video ID itself is never written to the game document. The replay page calls the callable on first view when timing is missing or belongs to another video, so existing games fill in without a backfill job.
- Scorekeepers tap after the play: measured +1s to +19s across 10 confirmed plays (Nov 21 basketball, Dec 19 soccer). Jump/clip links start 25s before the tap and end 5s after it; kickoff starts 5s before the first "Game started" tap.
- Timing that is still live, processing, or not yet visible is stored as `pending` and retried after 15 minutes; only uploaded (non-live) videos are permanently `unavailable`. A detected gap or trim also disables the automatic kickoff seek.
- Not linked: taps outside the video (`not_recorded`), a stream whose wall span and video length differ by more than 30s (gap or trim, `search_window`), and three or more scoring rows sharing one millisecond (lost tap times, `unknown`).
- Requires the `YOUTUBE_DATA_API_KEY` Functions secret with YouTube Data API v3 enabled. Uploaded (non-live) videos have no stream start and keep ordinary playback.

`replayAlignment` evidence, when present on a game, still takes precedence.
