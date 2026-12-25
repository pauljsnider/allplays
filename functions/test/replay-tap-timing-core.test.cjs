const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  PENDING_RETRY_MS, YOUTUBE_START_CORRECTION_SEC, buildReplayTiming, fetchYouTubeReplayTiming, isReplayTimingCurrent, parseIsoDurationSec,
  replayVideoKey, serializeReplayTiming
} = require('../replay-tap-timing-core.cjs');

const liveItem = {
  id: 'tVB76bSJy9c',
  // Real YouTube metadata for the Dec 19, 2026 reference replay (PR #5565 step 2).
  liveStreamingDetails: { actualStartTime: '2026-12-19T14:16:20Z', actualEndTime: '2026-12-19T15:18:04Z' },
  contentDetails: { duration: 'PT1H1M45S' }
};

test('parses YouTube ISO durations', () => {
  assert.equal(parseIsoDurationSec('PT1H1M46S'), 3706);
  assert.equal(parseIsoDurationSec('PT51M46S'), 3106);
  assert.equal(parseIsoDurationSec('P0D'), null);
  assert.equal(parseIsoDurationSec('nope'), null);
});

test('stores stream start, end and length bound to a hash, never the video ID', () => {
  const timing = buildReplayTiming('tVB76bSJy9c', liveItem);
  assert.equal(timing.status, 'ready');
  assert.equal(YOUTUBE_START_CORRECTION_SEC, 6.5);
  // Video second 0 precedes YouTube's live mark by the measured ingest delay.
  assert.equal(timing.startedAtMs, Date.parse('2026-12-19T14:16:20Z') - 6500);
  assert.equal(timing.endedAtMs, Date.parse('2026-12-19T15:18:04Z') - 6500);
  assert.equal(timing.durationSec, 3705);
  assert.match(timing.revision, /^[a-f0-9]{64}$/);
  assert.equal(timing.videoKey, replayVideoKey('tVB76bSJy9c'));
  assert.ok(!JSON.stringify(timing).includes('tVB76bSJy9c'));
  assert.ok(!JSON.stringify(serializeReplayTiming(timing)).includes('tVB76bSJy9c'));
  assert.ok(isReplayTimingCurrent(timing, 'tVB76bSJy9c'));
  assert.ok(!isReplayTimingCurrent(timing, 'abcdefghijk'));
});

test('an uploaded (non-live) video records unavailable so it is not refetched', () => {
  const timing = buildReplayTiming('abcdefghijk', { id: 'abcdefghijk', contentDetails: { duration: 'PT10M' } });
  assert.deepEqual(Object.keys(timing).sort(), ['source', 'status', 'videoKey']);
  assert.equal(timing.status, 'unavailable');
  assert.equal(serializeReplayTiming(timing), null);
  assert.ok(isReplayTimingCurrent(timing, 'abcdefghijk'));
});

test('fetches only liveStreamingDetails and contentDetails for one valid ID', async () => {
  let requested;
  const timing = await fetchYouTubeReplayTiming('tVB76bSJy9c', {
    apiKey: 'test-key',
    fetchImpl: async (url) => { requested = new URL(url); return { ok: true, json: async () => ({ items: [liveItem] }) }; }
  });
  assert.equal(requested.searchParams.get('part'), 'liveStreamingDetails,contentDetails');
  assert.equal(requested.searchParams.get('id'), 'tVB76bSJy9c');
  assert.equal(timing.status, 'ready');
  assert.equal(await fetchYouTubeReplayTiming('bad', { apiKey: 'k', fetchImpl: async () => assert.fail() }), null);
  assert.equal(await fetchYouTubeReplayTiming('tVB76bSJy9c', { fetchImpl: async () => assert.fail() }), null);
  await assert.rejects(fetchYouTubeReplayTiming('tVB76bSJy9c', {
    apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 403 })
  }), /403/);
});

test('a stream still live or processing is retried, then stored once finished', async () => {
  const now = Date.parse('2026-12-19T15:00:00Z');
  const live = buildReplayTiming('tVB76bSJy9c', {
    id: 'tVB76bSJy9c',
    liveStreamingDetails: { actualStartTime: '2026-12-19T14:16:20Z' },
    contentDetails: { duration: 'P0D' }
  }, now);
  assert.equal(live.status, 'pending');
  assert.equal(live.checkedAtMs, now);
  assert.equal(serializeReplayTiming(live), null);
  assert.ok(isReplayTimingCurrent(live, 'tVB76bSJy9c', now + PENDING_RETRY_MS - 1));
  assert.ok(!isReplayTimingCurrent(live, 'tVB76bSJy9c', now + PENDING_RETRY_MS));

  const finished = await fetchYouTubeReplayTiming('tVB76bSJy9c', {
    apiKey: 'k', nowMs: now + PENDING_RETRY_MS,
    fetchImpl: async () => ({ ok: true, json: async () => ({ items: [liveItem] }) })
  });
  assert.equal(finished.status, 'ready');
  assert.ok(isReplayTimingCurrent(finished, 'tVB76bSJy9c', now + 10 * PENDING_RETRY_MS));
});

test('a video YouTube does not return is retried rather than stored as unavailable', async () => {
  const now = Date.parse('2026-12-19T15:00:00Z');
  const missing = await fetchYouTubeReplayTiming('tVB76bSJy9c', {
    apiKey: 'k', nowMs: now, fetchImpl: async () => ({ ok: true, json: async () => ({ items: [] }) })
  });
  assert.equal(missing.status, 'pending');
  assert.ok(!isReplayTimingCurrent(missing, 'tVB76bSJy9c', now + PENDING_RETRY_MS));
});

test('syncGameReplayTiming replaces the stored timing map instead of merging into it', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');
  const start = source.indexOf('exports.syncGameReplayTiming');
  const callable = source.slice(start, source.indexOf('exports.getGameReplayPlayback', start));
  assert.ok(start >= 0 && callable.length > 0);
  assert.match(callable, /gameRef\.update\(\{ replayTiming: timing \}\)/);
  assert.doesNotMatch(callable, /replayTiming[^\n]*merge: true/);
});
