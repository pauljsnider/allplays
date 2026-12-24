import { expect, it } from 'vitest';
import { createOverlayReplayActions } from '../../js/live-game-overlay-actions.js';
import { buildVerifiedFinalizedReplayAlignment } from '../../scripts/verified-finalized-replay-alignment.mjs';

const input = {
    videoId: 'abcdefghijk', durationSec: 3300,
    events: [
        { id: 'finish-log-000002', type: 'stat', statKey: 'goals', value: 1, isOpponent: false, gameTime: '35:28', timestamp: 1797688705000 },
        { id: 'finish-log-000001', type: 'game_log', text: 'Earlier row', gameTime: '35:01', timestamp: 1797688678000 }
    ],
    marks: [{ id: 'finish-log-000002', earliestSec: 3071, latestSec: 3073, verificationRef: 'private-review' }]
};

it('offers the production reader a bounded target and no invented game-start', async () => {
    const replayAlignment = await buildVerifiedFinalizedReplayAlignment(input);
    expect(JSON.stringify(replayAlignment)).not.toContain('private-review');
    const game = { replayVideo: { provider: 'youtube', status: 'ready', videoId: input.videoId }, replayAlignment };
    const service = createOverlayReplayActions({ game, events: [...input.events].reverse(),
        actionRev: replayAlignment.eventListRevision, activeVideoId: input.videoId, sourceKind: 'finalized' });
    expect(service.gameStartSec).toBeNull();
    expect(service.resolveEvent('finish-log-000002')).toMatchObject({
        status: 'confirmed', startSec: 3063, endSec: 3080, earliestSec: 3071, latestSec: 3073
    });
});

it('changes revisions when a preceding action is deleted and the ordinal reused', async () => {
    const before = await buildVerifiedFinalizedReplayAlignment(input);
    const after = await buildVerifiedFinalizedReplayAlignment({ ...input, events: [
        { ...input.events[0], id: 'finish-log-000001' }
    ], marks: [{ ...input.marks[0], id: 'finish-log-000001' }] });
    expect(after.revision).not.toBe(before.revision);
    expect(after.eventListRevision).not.toBe(before.eventListRevision);
});

it('rejects missing evidence, loose candidates and unknown action IDs', async () => {
    for (const mark of [{ verificationRef: '' }, { earliestSec: 3000 }, { id: 'missing' }]) {
        await expect(buildVerifiedFinalizedReplayAlignment({ ...input, marks: [{ ...input.marks[0], ...mark }] })).rejects.toThrow();
    }
});
