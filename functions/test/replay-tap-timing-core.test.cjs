const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  YOUTUBE_START_CORRECTION_SEC, buildReplayTiming, fetchYouTubeReplayTiming, isReplayTimingCurrent, parseIsoDurationSec,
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
