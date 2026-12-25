import { describe, expect, it, vi } from 'vitest';
import { playerActions, playerHighlightPreviews, teamScorePreviews, sharePlayerClip } from '../../js/player-replay.js';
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
        expect(rows.map(row => row.id)).toEqual(['live', 'second', 'first', 'save']);
        expect(await rows[1].replay).toBeNull();
        expect((await rows[0].replay).play).toContain('action=live');
    });
    it('keeps a finalized save when only a teammate scored live and never borrows that link', async () => {
        const { input, deps } = await fixture();
        input.finalized = [finalized[2]];
        deps.database.getLiveEvents = async () => [{ ...goal, id: 'other', playerId: 'lee', createdAt: startedAtMs + 60000 }];
        const rows = await playerActions(input, deps);
        expect(rows.map(row => row.id)).toEqual(['save']);
        expect(await rows[0].replay).toBeNull();
        expect(deps.authorize).not.toHaveBeenCalled();
    });
    it.each(['UNDO', 'REMOVE'])('reconciles %s before highlighting and keeps the complete overlay revision', async verb => {
        const { input, deps } = await fixture();
        const score = { ...goal, type: 'stat', statKey: 'pts', period: 'Q1', gameClockMs: 120000, value: 2 };
        const live = [
            { ...score, id: 'basket', createdAt: startedAtMs + 60000 },
            { ...score, id: 'cancel', value: -2, description: verb + ' basket', createdAt: startedAtMs + 61000 },
            { ...score, id: 'rebound', assistPlayerId: null, statKey: 'reb', value: 1, createdAt: startedAtMs + 62000 }
        ];
        deps.database.getLiveEvents = async () => live;
        input.finalized = [{ ...live[2], id: 'finish-log-000001', gameTime: '02:00' }];
        const rows = await playerActions(input, deps);
        expect(rows.map(row => row.id)).toEqual(['rebound']);
        expect(rows[0].highlightRole).toBeNull();
        expect((await rows[0].replay).play).toContain('action=rebound');
        expect(await playerActions({ ...input, playerId: 'sam' }, deps)).toHaveLength(0);
    });
    it('does not reverse the latest basket when an earlier basket was removed', async () => {
        const { input, deps } = await fixture();
        const score = { ...goal, type: 'stat', statKey: 'pts', period: 'Q1', value: 2 };
        deps.database.getLiveEvents = async () => [
            { ...score, id: 'old', gameClockMs: 10000, createdAt: startedAtMs + 60000 },
            { ...score, id: 'kept', gameClockMs: 20000, createdAt: startedAtMs + 70000 },
            { ...score, id: 'cancel', value: -2, description: 'REMOVE basket', createdAt: startedAtMs + 80000 }
        ];
        input.finalized = [{ ...score, id: 'finish-log-000001', gameTime: '00:20' }];
        const rows = await playerActions(input, deps);
        expect(rows.map(row => row.id)).toEqual(['kept']);
        expect((await rows[0].replay).play).toContain('action=kept');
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
    it.each([['completed', true], ['live', false]])('asks for the full history only when the game is %s', async (status, completed) => {
        const { input, deps } = await fixture();
        deps.database.getLiveEvents = vi.fn(async () => []);
        await playerActions({ ...input, game: { ...input.game, status, liveStatus: status } }, deps);
        expect(deps.database.getLiveEvents).toHaveBeenCalledWith('t', input.game.id, { completed });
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

it('prioritizes scoring and defense before other plays and skips gaps and duplicates', async () => {
    const replay = Promise.resolve({ play: 'play', share: 'share', poster: 'poster' });
    const goal = { id: 'goal', type: 'goal', timestampMs: 10, highlightRole: 'Scorer', replay };
    const previews = await playerHighlightPreviews([
        { gameId: 'one', events: [goal, goal, { ...goal, id: 'gap', replay: Promise.resolve(null) }] },
        { gameId: 'two', events: [
            { ...goal, timestampMs: 20, highlightRole: 'Assist' },
            { id: 'save', type: 'Save', timestampMs: 90, replay },
            { id: 'block', statKey: 'BLK', timestampMs: 9, replay },
            { id: 'steal', statKey: 'steals', timestampMs: 8, replay },
            { id: 'board', statKey: 'REB', timestampMs: 80, replay },
            { ...goal, id: 'unrecorded', replay: undefined }
        ] }
    ]);
    expect(previews.map(clip => clip.role)).toEqual(['Assist', 'Goal', 'Block', 'Steal', 'Save', 'Rebound']);
    expect(previews[1]).toMatchObject({ play: 'play', share: 'share', poster: 'poster' });
});

describe('team scoring gallery', () => {
    it('resolves a team timeline once, including unassigned scores but excluding opponent and non-score events', async () => {
        const { input, deps } = await fixture();
        const game = { ...input.game, date: new Date(startedAtMs), status: 'completed', opponent: 'Owls' };
        const events = [
            ...finalized,
            { ...goal, id: 'team', playerId: null, timestamp: startedAtMs + 90000 },
            { ...goal, id: 'opponent', isOpponent: true, timestamp: startedAtMs + 120000 },
            { ...goal, id: 'wrong', teamId: 'away', timestamp: startedAtMs + 150000 }
        ];
        deps.database.getGameEvents = vi.fn(async () => events);
        const clips = await teamScorePreviews({ ...input, games: [game, game,
            { ...game, id: 'practice', type: 'practice' }, { ...game, id: 'future', status: 'scheduled' },
            { ...game, id: 'missing', hasRecordedReplay: false }
        ] }, deps);
        expect(clips.map(clip => new URL(clip.play).searchParams.get('action'))).toEqual(['second', 'first', 'team', 'other']);
        expect(deps.database.getGameEvents).toHaveBeenCalledTimes(1);
        expect(deps.authorize).toHaveBeenCalledTimes(1);
        expect(deps.sync).not.toHaveBeenCalled();
        expect(clips[0].play).toContain('actionMode=play');
        expect(clips[0].share).toContain('actionMode=clip');
        expect(clips[0].share).toContain('actionRev=');
        expect(clips[0].share).toContain('replayRev=');
    });

    it('uses the authoritative live scores, drops undone baskets and skips recordings with gaps', async () => {
        const { input, deps, timing } = await fixture();
        const game = { ...input.game, status: 'completed' };
        const score = { type: 'stat', playerId: 'p', statKey: 'pts', isOpponent: false, value: 2 };
        deps.database.getLiveEvents = async () => [
            { ...score, id: 'removed', createdAt: startedAtMs + 30000 },
            { ...score, id: 'undo', value: -2, description: 'UNDO basket', createdAt: startedAtMs + 31000 },
            { ...score, id: 'kept', createdAt: startedAtMs + 60000 }
        ];
        const clips = await teamScorePreviews({ ...input, games: [game] }, deps);
        expect(clips).toHaveLength(1);
        expect(clips[0].play).toContain('action=kept');
        timing.endedAtMs = startedAtMs + 3700000;
        expect(await teamScorePreviews({ ...input, games: [game] }, deps)).toEqual([]);
    });
});
