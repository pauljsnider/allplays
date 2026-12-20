import { describe, expect, it } from 'vitest';
import { createTapReplayTiming, replayVideoKey, TAP_LEAD_SEC } from '../../js/replay-tap-timing.js';
import { createOverlayReplayActions, resolveReplayActionRequest } from '../../js/live-game-overlay-actions.js';

// Real tracker tap times (ms) and the video second where each play was
// visually confirmed (#5546 evidence). Video second 0 is YouTube's reported
// actualStartTime minus the 6.5s correction stored by syncGameReplayTiming
// (PR #5565 step 2: raw actualStartTime placed only 8 of these 10 plays).
const START_CORRECTION_MS = 6500;
const NOV21_START_MS = Date.UTC(2026, 10, 21, 16, 46, 23) - START_CORRECTION_MS; // YouTube 10:46:23 CST
const NOV21 = [
    { id: 'q1-0217', createdAtMs: 1795280047769, actualSec: 454 },
    { id: 'q1-0622', createdAtMs: 1795280293093, actualSec: 702 },
    { id: 'q1-1002', createdAtMs: 1795280513182, actualSec: 918 },
    { id: 'q1-1829', createdAtMs: 1795281019943, actualSec: 1432 },
    { id: 'q1-2058', createdAtMs: 1795281169274, actualSec: 1578 },
    { id: 'q2-3730', createdAtMs: 1795282486741, actualSec: 2908 },
    { id: 'q2-4125', createdAtMs: 1795282721624, actualSec: 3145 },
    { id: 'q2-4303', createdAtMs: 1795282820476, actualSec: 3245 }
];
const DEC19_START_MS = Date.UTC(2026, 11, 19, 14, 16, 20) - START_CORRECTION_MS; // YouTube 08:16:20 CT
const DEC19 = [
    { id: 'h1-goal', createdAtMs: 1797691627637, actualRange: [1836, 1840] }, // 30:36-30:40
    { id: 'h2-goal', createdAtMs: 1797692853062, actualRange: [3071, 3073] } // 51:11-51:13
];
const stat = row => ({ ...row, type: 'stat', statKey: 'pts', value: 2 });

describe('one-offset replay timing (tap time - stream start)', () => {
    it('places every confirmed Nov 21 basket inside its playable window, both halves', () => {
        const timing = createTapReplayTiming({ events: NOV21.map(stat),
            timing: { startedAtMs: NOV21_START_MS, durationSec: 3700 } });
        for (const play of NOV21) {
            const result = timing.resolveEvent(play.id);
            expect(result.status).toBe('estimated');
            // The playable clip (25s before the tap to 5s after) contains the play.
            expect(result.startSec).toBeLessThanOrEqual(play.actualSec);
            expect(result.endSec).toBeGreaterThanOrEqual(play.actualSec);
        }
    });

    it('places both Dec 19 goals inside the window across the 3:24 halftime with no adjustment', () => {
        const timing = createTapReplayTiming({ events: DEC19.map(stat),
            timing: { startedAtMs: DEC19_START_MS, durationSec: 3600 } });
        for (const play of DEC19) {
            const result = timing.resolveEvent(play.id);
            expect(result.status).toBe('estimated');
            expect(result.startSec).toBeLessThanOrEqual(play.actualRange[0]);
            expect(result.endSec).toBeGreaterThanOrEqual(play.actualRange[1]);
            expect(result.latestSec - result.startSec).toBe(TAP_LEAD_SEC);
        }
    });

    it('starts playback just before the first game-start tap, ignoring the second-half restart', () => {
        const timing = createTapReplayTiming({
            events: [
                { id: 'start-h2', type: 'game_log', description: 'Game started', createdAtMs: 1797692025242 },
                { id: 'start-h1', type: 'game_log', description: 'Game started', createdAtMs: 1797690518370 }
            ],
            timing: { startedAtMs: DEC19_START_MS, durationSec: 3600 }
        });
        // Kickoff tap 08:28:38.4 is 744.9s into the video; 5s lead-in.
        expect(timing.gameStartSec).toBeCloseTo(739.87, 1);
    });

    it('reports taps outside the recording as not recorded instead of clamping', () => {
        const timing = createTapReplayTiming({
            events: [stat({ id: 'early', createdAtMs: DEC19_START_MS - 1000 }),
                stat({ id: 'late', createdAtMs: DEC19_START_MS + 4000 * 1000 })],
            timing: { startedAtMs: DEC19_START_MS, durationSec: 3600 }
        });
        expect(timing.resolveEvent('early').status).toBe('not_recorded');
        expect(timing.resolveEvent('late').status).toBe('not_recorded');
    });

    it('does not link playably or auto-seek kickoff when the stream span and video length disagree (gap or trim)', () => {
        const timing = createTapReplayTiming({
            events: [stat({ id: 'goal', createdAtMs: DEC19_START_MS + 1800 * 1000 }),
                { id: 'start', type: 'game_log', description: 'Game started', createdAtMs: DEC19_START_MS + 300 * 1000 }],
            timing: { startedAtMs: DEC19_START_MS, endedAtMs: DEC19_START_MS + 3700 * 1000, durationSec: 3600 }
        });
        const result = timing.resolveEvent('goal');
        expect(result.status).toBe('search_window');
        expect(result.startSec).toBeNull();
        expect(timing.gameStartSec).toBeNull();
    });

    it('treats several scoring rows sharing one millisecond as lost tap times', () => {
        const ms = DEC19_START_MS + 600 * 1000;
        const timing = createTapReplayTiming({
            events: ['a', 'b', 'c'].map(id => stat({ id, createdAtMs: ms })),
            timing: { startedAtMs: DEC19_START_MS, durationSec: 3600 }
        });
        expect(timing.resolveEvent('a')).toMatchObject({ status: 'unknown', warnings: ['missing_tap_time'] });
    });

    it('returns unknown without a stream start', () => {
        const timing = createTapReplayTiming({ events: DEC19.map(stat), timing: { durationSec: 3600 } });
        expect(timing.resolveEvent('h1-goal').status).toBe('unknown');
        expect(timing.gameStartSec).toBeNull();
    });
});

describe('overlay binding of stored replay timing', () => {
    const videoId = 'tVB76bSJy9c';
    const revision = 'a'.repeat(64);
    const actionRev = 'b'.repeat(64);

    it('matches the server key format and enables a playable action link only for the bound video', async () => {
        const videoKey = await replayVideoKey(videoId);
        expect(videoKey).toMatch(/^[a-f0-9]{64}$/);
        const game = { replayTiming: { videoKey, revision, status: 'ready', startedAtMs: DEC19_START_MS, durationSec: 3600 } };
        const events = DEC19.map(stat);
        const actions = createOverlayReplayActions({ game, events, actionRev, activeVideoId: videoId, activeVideoKey: videoKey });
        expect(actions.gameStartSec).toBeNull();
        const ready = resolveReplayActionRequest({ id: 'h2-goal', mode: 'clip', actionRev, replayRev: revision }, actions);
        expect(ready.status).toBe('ready');
        expect(ready.startMs).toBeLessThanOrEqual(3071000);
        expect(ready.endMs).toBeGreaterThanOrEqual(3073000);

        const otherKey = await replayVideoKey('abcdefghijk');
        expect(createOverlayReplayActions({ game, events, actionRev, activeVideoId: 'abcdefghijk', activeVideoKey: otherKey })).toBeNull();
    });

    it('keeps action links disabled when a replaced video left a non-ready record with old offsets', async () => {
        const videoKey = await replayVideoKey(videoId);
        const events = DEC19.map(stat);
        for (const status of ['pending', 'unavailable']) {
            // Old video's revision and offsets next to the new video's key.
            const game = { replayTiming: { videoKey, revision, status, startedAtMs: DEC19_START_MS, durationSec: 3600 } };
            expect(createOverlayReplayActions({ game, events, actionRev, activeVideoId: videoId, activeVideoKey: videoKey })).toBeNull();
        }
    });
});
