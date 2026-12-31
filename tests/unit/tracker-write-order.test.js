import { describe, expect, it } from 'vitest';
import { orderTrackerWrite, trackerPatchKeys, waitForTrackerWrites } from '../../js/tracker-write-order.js';

function gate() {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    return { promise, release };
}

describe('marked tracker write order', () => {
    it('matches ordered successful writes across 256 completion orders and gaps', async () => {
        const patches = [
            { homeScore: 2, awayScore: 0 },
            { liveClockRunning: true, liveClockMs: 200 },
            { homeScore: 4, liveLineup: ['a'] },
            { liveClockRunning: false, liveLineup: ['a', 'b'] },
            { opponentTeamName: 'First', opponentTeamId: 'first' },
            { opponentTeamId: null },
            { liveLineup: ['b'], opponentStats: { pts: 4 } },
            { homeScore: 0, opponentStats: { pts: 2 } }
        ];
        for (let sample = 0; sample < 256; sample++) {
            const isCurrent = () => true;
            const gates = patches.map(gate);
            const saved = {};
            const expected = {};
            const count = patches.length;
            const missing = (sample * 173) & 255;
            const writes = patches.map((patch, i) => {
                const fails = (missing & (1 << i)) !== 0;
                if (!fails) Object.assign(expected, patch);
                return orderTrackerWrite(isCurrent, 'team', 'game', trackerPatchKeys(patch), async () => {
                    await gates[i].promise;
                    if (fails) throw new Error('not saved');
                    Object.assign(saved, patch);
                });
            });
            const settled = Promise.allSettled(writes);
            const drained = waitForTrackerWrites(isCurrent, 'team', 'game');
            for (let i = 0; i < count; i++) {
                gates[(sample + i * ((sample % 4) * 2 + 1)) % count].release();
                await Promise.resolve();
            }
            await drained;
            expect(saved, `case ${sample}`).toEqual(expected);
            expect((await settled).filter(result => result.status === 'rejected')).toHaveLength(
                patches.filter((_, i) => missing & (1 << i)).length);
        }
    });

    it.each([false, true])('skips queued retired writes and does not block the replacement scope (failure=%s)', async fails => {
        const held = gate();
        const saved = [];
        let current = true;
        const around = (scope, run) => orderTrackerWrite(scope, 'team', 'game', ['game:score'], run);
        const isCurrent = () => current;
        const first = around(isCurrent, async () => {
            await held.promise;
            if (fails) throw new Error('late failure');
            if (isCurrent()) saved.push('retired');
        });
        const settled = Promise.allSettled([first, around(isCurrent, () => saved.push('queued'))]);
        current = false;
        try {
            await around(() => true, () => saved.push('fresh'));
            expect(saved).toEqual(['fresh']);
        } finally {
            held.release();
            await settled;
        }
        expect(saved).toEqual(['fresh']);
    });
});
