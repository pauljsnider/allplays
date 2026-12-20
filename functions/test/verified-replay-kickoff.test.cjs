const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizeReplayManagementInput, getReplayMutationHash } = require('../replay-private-archive-core.cjs');

test('verified kickoff requires exact archive precondition, asset and playback range', () => {
  const data = { action: 'set-kickoff', teamId: 'team', gameId: 'game', mutationId: 'mutation',
    expectedRevision: 'r:11111111-1111-1111-1111-111111111111',
    videoId: 'abcdefghijk', kickoffSec: 90, durationSec: 600 };
  const input = normalizeReplayManagementInput(data);
  assert.equal(input.kickoffSec, 90);
  assert.equal(input.kickoffDurationSec, 600);
  assert.notEqual(getReplayMutationHash(input), getReplayMutationHash(normalizeReplayManagementInput({ ...data, kickoffSec: 91 })));
  for (const bad of [{ expectedRevision: null }, { videoId: 'no' }, { kickoffSec: -1 },
    { kickoffSec: 600 }, { kickoffSec: '90' }, { durationSec: 90000 }]) {
    assert.throws(() => normalizeReplayManagementInput({ ...data, ...bad }), /verified kickoff/);
  }
});
