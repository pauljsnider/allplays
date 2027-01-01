import { describe, expect, it } from 'vitest';
import { createTrackerSnapshotRetry, orderTrackerWrite, trackerPatchKeys, waitForTrackerWrites } from '../../js/tracker-write-order.js';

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

describe('marked tracker snapshot reconnect', () => {
    it.each([false, true])('keeps only the latest snapshot on late rejection (retired=%s)', async retired => {
        const held = gate();
        const error = new Error('offline');
        let current = true;
        let connected = false;
        const saved = [];
        const retry = createTrackerSnapshotRetry({
            isCurrent: () => current, canRetry: () => connected,
            isRetryable: failure => failure === error
        });
        const old = retry.submit('score', async () => {
            await held.promise;
            throw error;
        });
        const oldFailure = expect(old).rejects.toBe(error);
        const write = value => () => {
            if (!connected) throw error;
            saved.push(value);
        };
        await expect(retry.submit('score', write(0))).rejects.toBe(error);
        await expect(retry.submit('lineup', write(['a', 'b']))).rejects.toBe(error);
        current = !retired;
        connected = true;
        retry.reconnect();
        held.release();
        await oldFailure;
        retry.reconnect();
        expect(saved).toEqual(retired ? [] : [0, ['a', 'b']]);
    });

    it('retries a network failure that settles after the reconnect event, once', async () => {
        const held = gate();
        const error = new Error('network');
        let attempts = 0;
        const retry = createTrackerSnapshotRetry({
            isCurrent: () => true, canRetry: () => true,
            isRetryable: failure => failure === error
        });
        const first = retry.submit('score', async () => {
            if (++attempts === 1) {
                await held.promise;
                throw error;
            }
        });
        retry.reconnect();
        held.release();
        await expect(first).rejects.toBe(error);
        retry.reconnect();
        expect(attempts).toBe(2);
        await expect(retry.submit('score', () => { throw new Error('permission-denied'); })).rejects.toThrow('permission-denied');
        expect(retry.has('score')).toBe(false);
    });
});
