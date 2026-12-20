'use strict';

// Stores the one offset the replay page needs: when the YouTube live stream
// started. Video position for any tracker tap = tap time - startedAtMs.
// The game document only holds a hash of the video ID, never the ID itself.

const crypto = require('crypto');

const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const TIMING_SOURCE = 'youtube_live';
// YouTube marks a broadcast live a few seconds after the first archived
// frame (camera-to-ingest delay). Measured against burned-in camera clocks:
// +6s (Dec 19, 2026) and +7s (Nov 21, 2026). Video second 0 is this much
// earlier than actualStartTime. See PR #5565 step 2 results.
const YOUTUBE_START_CORRECTION_SEC = 6.5;
// A stream that is still live or processing (or not yet visible) is retried
// after this long instead of being treated as permanently unavailable.
const PENDING_RETRY_MS = 15 * 60 * 1000;

function replayVideoKey(videoId) {
  return crypto.createHash('sha256').update(`youtube:${videoId}`).digest('hex');
}

function parseIsoDurationSec(value) {
  const match = typeof value === 'string' && value.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match || value === 'P' || value === 'PT') return null;
  const [, d = 0, h = 0, m = 0, s = 0] = match;
  const total = Number(d) * 86400 + Number(h) * 3600 + Number(m) * 60 + Number(s);
  return total > 0 ? total : null;
}

/** Build stored timing from one YouTube videos.list item. */
function buildReplayTiming(videoId, item, nowMs = Date.now()) {
  const videoKey = replayVideoKey(videoId);
  if (!item?.liveStreamingDetails) {
    // An uploaded video never had a broadcast start: permanent.
    return { videoKey, status: 'unavailable', source: TIMING_SOURCE };
  }
  const correctionMs = YOUTUBE_START_CORRECTION_SEC * 1000;
  const reportedStartMs = Date.parse(item?.liveStreamingDetails?.actualStartTime || '');
  const reportedEndMs = Date.parse(item?.liveStreamingDetails?.actualEndTime || '');
  // Shift both ends so the stream span stays comparable to the video length.
  const startedAtMs = reportedStartMs - correctionMs;
  const endedAtMs = reportedEndMs - correctionMs;
  const durationSec = parseIsoDurationSec(item?.contentDetails?.duration);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs) || !durationSec) {
    // Still live, or the archive is still processing: retry later.
    return { videoKey, status: 'pending', source: TIMING_SOURCE, checkedAtMs: nowMs };
  }
  const timing = {
    videoKey,
    status: 'ready',
    source: TIMING_SOURCE,
    startedAtMs,
    durationSec,
    startCorrectionSec: YOUTUBE_START_CORRECTION_SEC,
    endedAtMs
  };
  timing.revision = crypto.createHash('sha256')
    .update(JSON.stringify(['tap-v2', videoId, startedAtMs, endedAtMs, durationSec]))
    .digest('hex');
  return timing;
}

async function fetchYouTubeReplayTiming(videoId, { apiKey, fetchImpl = globalThis.fetch, nowMs = Date.now() } = {}) {
  if (!YOUTUBE_VIDEO_ID.test(videoId || '') || !apiKey || typeof fetchImpl !== 'function') return null;
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.search = new URLSearchParams({ part: 'liveStreamingDetails,contentDetails', id: videoId, key: apiKey });
  const response = await fetchImpl(url.toString());
  if (!response.ok) throw new Error(`YouTube metadata request failed (${response.status}).`);
  const body = await response.json();
  const item = Array.isArray(body?.items) ? body.items.find((entry) => entry?.id === videoId) : null;
  // Not returned: private, processing or removed. Any of these can change.
  return item ? buildReplayTiming(videoId, item, nowMs)
    : { videoKey: replayVideoKey(videoId), status: 'pending', source: TIMING_SOURCE, checkedAtMs: nowMs };
}

/** True when the stored timing already describes this video. */
function isReplayTimingCurrent(stored, videoId, nowMs = Date.now()) {
  if (!stored || typeof stored !== 'object' || stored.videoKey !== replayVideoKey(videoId)) return false;
  if (['ready', 'unavailable'].includes(stored.status)) return true;
  return stored.status === 'pending' && Number.isFinite(stored.checkedAtMs) &&
    nowMs - stored.checkedAtMs >= 0 && nowMs - stored.checkedAtMs < PENDING_RETRY_MS;
}

/** Client-safe view: never includes the video ID. */
function serializeReplayTiming(stored) {
  if (!stored || stored.status !== 'ready') return null;
  const { videoKey, revision, startedAtMs, endedAtMs, durationSec, source, status } = stored;
  return { videoKey, revision, startedAtMs, endedAtMs, durationSec, source, status };
}

module.exports = {
  PENDING_RETRY_MS,
  YOUTUBE_START_CORRECTION_SEC,
  YOUTUBE_VIDEO_ID,
  buildReplayTiming,
  fetchYouTubeReplayTiming,
  isReplayTimingCurrent,
  parseIsoDurationSec,
  replayVideoKey,
  serializeReplayTiming
};
