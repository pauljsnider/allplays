import { describe, expect, it, vi } from 'vitest';
import { playerActions, sharePlayerClip } from '../../js/player-replay.js';
import { replayVideoKey } from '../../js/replay-tap-timing.js';
import { createOverlayReplayActions, readReplayActionRequest, resolveReplayActionRequest } from '../../js/live-game-overlay-actions.js';
import { loadReplayActionSource } from '../../js/replay-action-source.js';

const startedAtMs = Date.UTC(2026, 11, 19, 14, 16, 20) - 6500;
const videoId = 'T3f9AjVhn9U';
const goal = { type: 'goal', playerId: 'will', isOpponent: false, assistPlayerId: 'sam' };
const finalized = [
    { ...goal, id: 'second', timestamp: 1797692853062 },
    { ...goal, id: 'first', timestamp: 1797691627637 },
    { id: 'save', type: 'stat', playerId: 'will', statKey: 'saves', timestamp: startedAtMs + 100000 },
    { ...goal, id: 'other', playerId: 'lee', assistPlayerId: null, text: 'Will', timestamp: startedAtMs + 50000 }
];
async function fixture() {
    const timing = { status: 'ready', revision: 'a'.repeat(64), startedAtMs, durationSec: 3600, videoKey: await replayVideoKey(videoId) };
    const game = { id: 'g', hasRecordedReplay: true, replayTiming: timing };
    const input = { teamId: 't', game, playerId: 'will', finalized, href: 'https://allplays.ai/player.html#playerId=will' };
    const deps = {
        database: { getLiveEvents: async () => [], getGameEvents: async () => finalized },
        authorize: vi.fn(async () => ({ hasVideo: true, videoId })),
        sync: vi.fn(async () => timing)
    };
    return { input, deps, timing };
}

describe('player replay', () => {
    it('round trips both Dec 19 goals through the overlay and shares a bounded non-score too', async () => {
        const { input, deps, timing } = await fixture();
        const rows = await playerActions(input, deps);
        expect(rows.map(row => row.highlightRole)).toEqual([null, 'Scorer', 'Scorer']);
        const source = await loadReplayActionSource({ ...input, database: deps.database, liveEvents: [] });
        const actions = createOverlayReplayActions({ ...source, activeVideoKey: timing.videoKey });
        for (const [index, row] of rows.entries()) {
            const urls = await row.replay;
            for (const [mode, href] of [['play', urls.play], ['clip', urls.share]]) {
                expect(href).not.toContain('will');
                const request = readReplayActionRequest(Object.fromEntries(new URL(href).searchParams));
                const result = resolveReplayActionRequest(request, actions);
                expect(result).toMatchObject({ status: 'ready', mode, id: row.id });
                expect(Math.round(result.startMs / 1000)).toBe([75, 1829, 3055][index]);
                expect(result.endMs - result.startMs).toBeCloseTo(30000);
            }
        }
        expect(deps.sync).not.toHaveBeenCalled();
        expect(deps.authorize).toHaveBeenCalledTimes(1);
    });
    it('shares one pending sync for explicit assists and excludes inferred participants', async () => {
        const { input, deps, timing } = await fixture();
        delete input.game.replayTiming;
        const pending = Promise.withResolvers();
        deps.sync.mockReturnValue(pending.promise);
        const rows = await playerActions({ ...input, playerId: 'sam' }, deps);
        expect(rows.map(row => row.highlightRole)).toEqual(['Assist', 'Assist']);
        await vi.waitFor(() => expect(deps.sync).toHaveBeenCalledTimes(1));
        pending.resolve(timing);
        for (const row of rows) expect(await row.replay).toBeTruthy();
        expect(await playerActions({ ...input, playerId: 'unrelated' }, deps)).toEqual([]);
    });
    it('uses live IDs when the overlay has live scores and excludes opponent scores', async () => {
        const { input, deps } = await fixture();
        deps.database.getLiveEvents = async () => [
            { ...goal, id: 'live', createdAt: startedAtMs + 60000 },
            { ...goal, id: 'opp', isOpponent: true, createdAt: startedAtMs + 80000 }
        ];
        const rows = await playerActions(input, deps);
        expect(rows.map(row => row.id)).toEqual(['live']);
        expect((await rows[0].replay).play).toContain('action=live');
    });
    it.each(['gap', 'outside', 'denied', 'wrong video'])('withholds links for %s', async reason => {
        const { input, deps, timing } = await fixture();
        if (reason === 'gap') timing.endedAtMs = startedAtMs + 3700000;
        if (reason === 'outside') timing.durationSec = 30;
        if (reason === 'denied') deps.authorize.mockResolvedValue({ hasVideo: false });
        if (reason === 'wrong video') timing.videoKey = 'stale';
        const rows = await playerActions(input, deps);
        expect(await Promise.all(rows.map(row => row.replay))).toEqual([null, null, null]);
    });
    it('renders no controls without a video', async () => {
        const { input, deps } = await fixture();
        input.game = { id: 'g' };
        const rows = await playerActions(input, deps);
        expect(rows.every(row => !row.replay)).toBe(true);
        expect(deps.authorize).not.toHaveBeenCalled();
    });
});

it('shares the bounded URL natively or copies the same link with confirmation', async () => {
    const share = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('unsupported'));
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { share, clipboard: { writeText } });
    try {
        const url = 'https://allplays.ai/live-game-overlay.html?actionMode=clip';
        expect(await sharePlayerClip(url)).toBe('Clip shared');
        expect(share).toHaveBeenCalledWith({ title: 'Game clip', text: '', url });
        expect(await sharePlayerClip(url)).toBe('Clip link copied');
        expect(writeText).toHaveBeenCalledWith(url);
    } finally {
        vi.unstubAllGlobals();
    }
});
