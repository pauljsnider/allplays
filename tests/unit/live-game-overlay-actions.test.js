import { describe, expect, it } from 'vitest';
import {
    buildReplayActionUrl, createOverlayReplayActions, fingerprintReplayActions, isTrackedReplayScore,
    readReplayActionRequest, resolveReplayActionRequest
} from '../../js/live-game-overlay-actions.js';

const actionRev = 'a'.repeat(64);
const revision = 'b'.repeat(64);
const videoId = 'abcdefghijk';
const events = [{ id: 'start' }, { id: 'score' }, { id: 'save' }, { id: 'unverified' }];
const game = { replayVideo: { provider: 'youtube', status: 'ready', videoId },
    replayAlignment: { eventListRevision: actionRev, revision,
        recording: { videoId, revision, durationSec: 600 },
        events: [{ id: 'start', isGameStart: true, confirmedMediaRange: [115, 115] },
            { id: 'score', confirmedMediaRange: [220, 222] },
            { id: 'save', confirmedMediaRange: [425, 425] }].map(event => ({
                ...event, confirmedRevision: revision, confirmedVideoId: videoId
            })) }
};
const create = (overrides = {}) => createOverlayReplayActions({ game, events, actionRev, activeVideoId: videoId, ...overrides });

describe('replay page action index', () => {
    it('separates actual start, scoring and non-scoring actions and declines missing footage', () => {
        const actions = create();
        expect(actions.gameStartSec).toBe(115);
        expect(actions.resolveEvent('score')).toMatchObject({ status: 'confirmed', startSec: 212, endSec: 229 });
        expect(actions.resolveEvent('save')).toMatchObject({ status: 'confirmed', startSec: 417, endSec: 432 });
        expect(actions.resolveEvent('unverified').status).toBe('unknown');
        const resumeOnly = { ...game, replayAlignment: { ...game.replayAlignment, events: [{
            ...game.replayAlignment.events[0], isGameStart: false
        }] } };
        expect(create({ game: resumeOnly }).gameStartSec).toBeNull();
    });

    it('honors recorded tracking side, goals and configured made-basket columns', () => {
        expect(isTrackedReplayScore({ type: 'goal', isOpponent: false, teamId: 'tracked' }, 'tracked')).toBe(true);
        expect(isTrackedReplayScore({ type: 'goal', isOpponent: true, teamId: 'tracked' }, 'tracked')).toBe(false);
        expect(isTrackedReplayScore({ type: 'score_update', isOpponent: false }, 'tracked')).toBe(false);
        expect(isTrackedReplayScore({ type: 'stat', isOpponent: false, statKey: 'pts', value: -2 }, 'tracked')).toBe(false);
        expect(isTrackedReplayScore({ type: 'stat', isOpponent: false, statKey: 'Buckets', value: 2 }, 'tracked',
            { scoringColumn: 'BUCKETS', columns: ['Buckets'] })).toBe(true);
    });

    it('uses positive points for live football and the tracker side for finalized logs', () => {
        expect(isTrackedReplayScore({ type: 'football_score', isOpponent: false, points: 6 }, 'tracked')).toBe(true);
        expect(isTrackedReplayScore({ type: 'football_score', teamSide: 'home', value: 3 }, 'tracked',
            undefined, { sourceKind: 'finalized' })).toBe(true);
        expect(isTrackedReplayScore({ id: 'finish-log-000002', type: 'football_score', isOpponent: false,
            value: 3, playerId: null, statKey: null }, 'tracked', undefined, { sourceKind: 'finalized' })).toBe(false);
        expect(isTrackedReplayScore({ type: 'football_score', isOpponent: false, teamSide: 'away', value: 2 }, 'tracked')).toBe(false);
        expect(isTrackedReplayScore({ type: 'football_score', isOpponent: false, points: -3 }, 'tracked')).toBe(false);
    });

    it('round trips full and bounded links without names, times, or inherited clip parameters', () => {
        for (const mode of ['play', 'clip']) {
            const url = new URL(buildReplayActionUrl('https://allplays.ai/live-game-overlay.html?clipEnd=555#hint', {
                teamId: 'team', gameId: 'game', action: 'save', actionRev, replayRev: revision, mode
            }));
            const params = Object.fromEntries(url.searchParams);
            expect(url.pathname).toBe('/live-game-overlay.html');
            expect(url.hash).toBe('');
            expect(params.clipEnd).toBeUndefined();
            const request = readReplayActionRequest(params);
            expect(resolveReplayActionRequest(request, create())).toMatchObject({
                status: 'ready', mode, id: 'save', startMs: 417000, endMs: 432000
            });
        }
    });

    it('requires the exact saved list revision when a positional action ID is recycled', async () => {
        const before = await fingerprintReplayActions([
            { id: 'finish-log-000001', description: 'First action' },
            { id: 'finish-log-000002', description: 'Intended action' },
            { id: 'finish-log-000003', description: 'Another action' }
        ]);
        const after = await fingerprintReplayActions([
            { id: 'finish-log-000001', description: 'Intended action' },
            { id: 'finish-log-000002', description: 'Another action' }
        ]);
        expect(before).not.toEqual(after);
        expect(resolveReplayActionRequest({ id: 'finish-log-000002', mode: 'clip', actionRev: before,
            replayRev: revision }, { actionRev: after, revision, resolveEvent: () => {
            throw new Error('must not look up recycled action ID');
        } })).toEqual({ status: 'unavailable' });
    });

    it('keeps finalized evidence on its explicitly chosen source', () => {
        const finalized = { ...game, replayAlignment: { ...game.replayAlignment, sourceKind: 'finalized' } };
        expect(create({ game: finalized })).toBeNull();
        expect(create({ game: finalized, sourceKind: 'finalized' }).gameStartSec).toBe(115);
    });

    it('does not resolve when video access, asset identity, list revision, or timing is unavailable', () => {
        expect(create({ activeVideoId: null })).toBeNull();
        expect(create({ activeVideoId: 'zzzzzzzzzzz' })).toBeNull();
        expect(create({ actionRev: 'c'.repeat(64) })).toBeNull();
        expect(resolveReplayActionRequest({
            id: 'unverified', mode: 'clip', actionRev, replayRev: revision
        }, create())).toEqual({ status: 'unavailable' });
    });
});
