import { fingerprintReplayActions, isTrackedReplayScore } from '../../js/live-game-overlay-actions.js';
import { describe, expect, it } from 'vitest';
import {
    applyOverlayEvents,
    applyOverlayGame,
    createOverlayDemoFixture,
    createOverlayState,
    filterOverlayReplayStreams,
    formatOverlayChatMessageHtml,
    formatOverlayClock,
    getControllableReplayEmbedUrl,
    getControllableYouTubeEmbedUrl,
    getOverlayEventTone,
    getOverlayLineup,
    getOverlayLiveClockMs,
    getOverlayReplayDurationMs,
    getOverlayReplayStartAt,
    getSafeOverlayProviderUrl,
    hasCompletedReplayLifecycle,
    normalizeOverlayEvent,
    parseYouTubeReplayTelemetry,
    reconcileOverlayLiveEvents,
    resolvePublicProjectionVideoOptions,
    replaceOverlayChat
} from '../../js/live-game-overlay-model.js';
import {
    applyResetEventState,
    applyViewerEventToState,
    collectVisibleLiveEventsSequentially
} from '../../js/live-game-state.js';

const stateTools = {
    applyResetEventState,
    applyViewerEventToState,
    collectVisibleLiveEventsSequentially
};

describe('manual score sides in the overlay', () => {
    const scoreUpdate = (id, previousHomeScore, previousAwayScore, homeScore, awayScore, extra = {}) => ({
        id: `app-live-${id}`, type: 'score_update',
        previousHomeScore, previousAwayScore, homeScore, awayScore, createdAt: id, ...extra
    });

    it.each([
        [0, 0, 0, 1, 'away'], [0, 1, 1, 1, 'home'],
        [1, 1, 1, 0, 'away'], [1, 0, 0, 0, 'home']
    ])('shows %i–%i to %i–%i as a %s adjustment', (prevHome, prevAway, home, away, side) => {
        const raw = scoreUpdate(1, prevHome, prevAway, home, away, { isOpponent: side === 'home' });
        expect(getOverlayEventTone(raw)).toBe(`${side}-score`);
        expect(normalizeOverlayEvent(raw)).toMatchObject({
            manualScoreSide: side, label: 'SCORE', isOpponent: side === 'home'
        });
    });

    it.each([
        ['both totals changed', { homeScore: 4, awayScore: 7, isOpponent: true }, null],
        ['neither total changed', { homeScore: 3, awayScore: 8, isOpponent: false }, null],
        ['missing total', { awayScore: undefined }, null],
        ['null total', { awayScore: null }, null],
        ['non-finite total', { awayScore: Infinity, isOpponent: true }, 'away'],
        ['unknown previous score', { previousHomeScore: null, isOpponent: false }, 'home'],
        ['non-boolean flag', { previousAwayScore: undefined, isOpponent: 'true' }, null],
        ['numeric text', { homeScore: '3' }, null]
    ])('handles %s without guessing from the description', (_name, overrides, side) => {
        const description = 'Home scored';
        const event = normalizeOverlayEvent(scoreUpdate(1, 3, 8, 3, 7, { description, ...overrides }));
        const expected = { manualScoreSide: side, tone: `${side ?? 'neutral'}-score`, label: 'SCORE', description };
        expect(event).toMatchObject(expected);
        expect(normalizeOverlayEvent(event)).toMatchObject(expected);
    });

    it.each(['venue', 'team-opponent'])('preserves sides through rebuild and delayed delivery in %s storage', (scoreOrientation) => {
        const orient = (home, away) => scoreOrientation === 'venue' ? [home, away] : [away, home];
        const [homeScore, awayScore] = orient(3, 8);
        const game = { isHome: false, scoreOrientation, homeScore, awayScore };
        const away = scoreUpdate(1, 3, 8, 3, 7);
        const home = scoreUpdate(2, 3, 7, 4, 7);
        const neutral = scoreUpdate(3, 4, 7, 4, 7);
        const initial = createOverlayState({ game, events: [home, away, neutral] });
        const display = (state) => state.events.map(event => [event.id, event.manualScoreSide, event.tone]);
        const expected = [
            [neutral.id, null, 'neutral-score'],
            [home.id, 'home', 'home-score'],
            [away.id, 'away', 'away-score']
        ];
        expect(display(initial)).toEqual(expected);
        expect([initial.events[2].homeScore, initial.events[2].awayScore]).toEqual(orient(3, 7));

        const incremental = createOverlayState({ game });
        applyOverlayEvents(incremental, [away]);
        expect([incremental.homeScore, incremental.awayScore]).toEqual(orient(3, 7));
        applyOverlayEvents(incremental, [home, neutral, away]);
        expect(display(incremental)).toEqual(expected);

        const reconciled = createOverlayState({ game });
        reconcileOverlayLiveEvents(reconciled, [home], stateTools);
        for (const events of [[neutral, home, away, home], initial.events]) {
            reconcileOverlayLiveEvents(reconciled, events, stateTools);
            expect(display(reconciled)).toEqual(expected);
            expect([reconciled.homeScore, reconciled.awayScore]).toEqual(orient(4, 7));
            expect(reconciled.stats).toEqual({});
        }
        expect([incremental.homeScore, incremental.awayScore]).toEqual(orient(4, 7));
    });

    it('preserves replay revisions, tracker credit and fallback descriptions in completed history', async () => {
        const goal = { id: 'goal', type: 'goal', statKey: 'goals', value: 1, playerId: 'p1',
            isOpponent: false, homeScore: 1, awayScore: 0, createdAt: 1, description: 'Tracked goal' };
        const manual = scoreUpdate(2, 1, 0, 2, 1);
        const clock = { id: 'clock', type: 'clock_pause', createdAt: 3 };
        const state = createOverlayState({ game: { status: 'completed' } });
        reconcileOverlayLiveEvents(state, [goal, manual, clock], stateTools);

        const [clockRow, manualRow, goalRow] = state.events;
        expect(clockRow).toMatchObject({ tone: 'system', label: '' });
        expect(goalRow).toMatchObject({ tone: 'home-score', label: 'GOAL', playerId: 'p1' });
        expect(manualRow).toMatchObject({ tone: 'neutral-score', label: 'SCORE', description: 'Score recorded' });
        expect(state.events.filter(event => isTrackedReplayScore(event)).map(event => event.id)).toEqual(['goal']);
        expect(state.stats).toEqual({ p1: { goals: 1 } });
        expect([state.homeScore, state.awayScore]).toEqual([2, 1]);
        const legacyRows = [clock, { ...manual, description: 'Score recorded' }, goal].map(event => ({
            ...event, period: '', createdAtMs: event.createdAt, serverCreatedAtMs: event.createdAt,
            description: event.description ?? 'Game update'
        }));
        expect(await fingerprintReplayActions(state.events)).toBe(await fingerprintReplayActions(legacyRows));
    });
});

describe('live game overlay model', () => {
    it('uses a dash for an unknown managed team name and preserves known names', () => {
        expect(createOverlayState({ game: { opponent: 'Sporting Blue' } }).homeName).toBe('–');
        expect(createOverlayState({ game: { opponent: 'Sporting Blue', isHome: false } }).awayName).toBe('–');
        expect(createOverlayState({ game: { homeTeamName: 'Game Falcons' } }).homeName).toBe('Game Falcons');
        expect(createOverlayState({ team: { name: 'QA Falcons' } }).homeName).toBe('QA Falcons');
    });

    it('uses the ordered statsheet completion lifecycle without accepting contradictions', () => {
        expect(hasCompletedReplayLifecycle({ status: 'completed', liveStatus: 'scheduled' })).toBe(true);
        expect(hasCompletedReplayLifecycle({ status: 'completed', liveStatus: 'final' })).toBe(true);
        expect(hasCompletedReplayLifecycle({ liveStatus: 'completed' })).toBe(true);
        expect(hasCompletedReplayLifecycle({ status: 'scheduled', liveStatus: 'completed' })).toBe(false);
        expect(hasCompletedReplayLifecycle({ status: 'completed', liveStatus: 'live' })).toBe(false);
        expect(hasCompletedReplayLifecycle({ status: 'completed', liveStatus: 'cancelled' })).toBe(false);
        expect(hasCompletedReplayLifecycle({ status: ' FINAL ', liveStatus: 'scheduled' })).toBe(false);
        expect(hasCompletedReplayLifecycle({ status: 'FINAL', liveStatus: 'scheduled' })).toBe(false);
        expect(hasCompletedReplayLifecycle({ type: 'practice', status: 'completed', liveStatus: 'scheduled' })).toBe(false);
        expect(hasCompletedReplayLifecycle({ status: 'completed', liveStatus: 'scheduled', isCancelled: true })).toBe(false);
        expect(hasCompletedReplayLifecycle({ status: 'completed', liveStatus: 'scheduled', deleted: true })).toBe(false);
    });

    it('formats a bounded broadcast clock', () => {
        expect(formatOverlayClock(0)).toBe('0:00');
        expect(formatOverlayClock(65_999)).toBe('1:05');
        expect(formatOverlayClock(-5_000)).toBe('0:00');
        expect(formatOverlayClock('not-a-clock')).toBe('0:00');
    });

    it('interpolates a running live clock between authoritative snapshots only', () => {
        const base = {
            snapshotClockMs: 690_000,
            snapshotAtMs: 1_000_000,
            nowMs: 1_002_500,
            clockRunning: true
        };

        expect(getOverlayLiveClockMs(base)).toBe(692_500);
        expect(getOverlayLiveClockMs({ ...base, clockRunning: false })).toBe(690_000);
        expect(getOverlayLiveClockMs({ ...base, isReplay: true })).toBe(690_000);
        expect(getOverlayLiveClockMs({ ...base, isCompleted: true })).toBe(690_000);
        expect(getOverlayLiveClockMs({ ...base, nowMs: 999_000 })).toBe(690_000);
        expect(getOverlayLiveClockMs({ ...base, snapshotAtMs: 0 })).toBe(690_000);
    });

    it('exposes only absolute HTTP(S) provider links', () => {
        expect(getSafeOverlayProviderUrl('https://www.youtube.com/watch?v=PK1HyC37doc'))
            .toBe('https://www.youtube.com/watch?v=PK1HyC37doc');
        expect(getSafeOverlayProviderUrl('http://localhost:8000/replay.mp4'))
            .toBe('http://localhost:8000/replay.mp4');
        expect(getSafeOverlayProviderUrl('javascript:alert(1)')).toBeNull();
        expect(getSafeOverlayProviderUrl('data:text/html,unsafe')).toBeNull();
        expect(getSafeOverlayProviderUrl('/relative-replay.mp4')).toBeNull();
        expect(getSafeOverlayProviderUrl('not a url')).toBeNull();
    });

    it('turns only explicitly public projected game video links into playable options', () => {
        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            status: 'completed',
            liveStatus: 'scheduled',
            videoUrl: 'https://www.youtube.com/live/PK1HyC37doc?si=share-token'
        })).toMatchObject({
            mode: 'embed',
            isRecordedReplay: true,
            isPublicProjectionVideo: true,
            sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc?autoplay=1&mute=1',
            publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
            publicLabel: 'Watch on YouTube ↗'
        });
        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            status: 'live',
            videoUrl: 'https://www.youtube.com/live/PK1HyC37doc?si=share-token'
        })).toMatchObject({
            mode: 'embed',
            isRecordedReplay: false,
            isPublicProjectionVideo: true,
            sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc?autoplay=1&mute=1'
        });
        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            liveStatus: 'live',
            videoUrl: 'https://twitch.tv/viperslive'
        }, { parentHost: 'allplays.ai' })).toMatchObject({
            mode: 'embed',
            sourceUrl: 'https://player.twitch.tv/?channel=viperslive&parent=allplays.ai&autoplay=true&muted=true',
            publicLabel: 'Watch on Twitch ↗'
        });
        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            status: 'scheduled',
            liveStatus: 'live',
            videoUrl: 'https://www.youtube.com/embed/live_stream?channel=UCa9ghvbup6VQmnDOdqwYpqQ'
        })).toMatchObject({
            mode: 'embed',
            sourceUrl: 'https://www.youtube.com/embed/live_stream?channel=UCa9ghvbup6VQmnDOdqwYpqQ&autoplay=1&mute=1'
        });
        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            status: 'completed',
            videoUrl: 'https://twitch.tv/videos/123456789'
        }, { parentHost: 'allplays.ai' })).toMatchObject({
            mode: 'embed',
            sourceUrl: 'https://player.twitch.tv/?video=123456789&parent=allplays.ai&autoplay=true&muted=true'
        });
        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            status: 'final',
            videoUrl: 'https://media.example.test/game.mp4'
        })).toMatchObject({
            mode: 'recorded',
            sourceUrl: 'https://media.example.test/game.mp4'
        });
        expect(resolvePublicProjectionVideoOptions({ videoUrl: 'https://media.example.test/private.mp4' })).toBeNull();
        expect(resolvePublicProjectionVideoOptions({ isPublicProjection: true, videoUrl: 'javascript:alert(1)' })).toBeNull();
        expect(resolvePublicProjectionVideoOptions({ isPublicProjection: true, videoUrl: 'https://youtube.com/not-a-video' })).toBeNull();
        expect(resolvePublicProjectionVideoOptions({ isPublicProjection: true, videoUrl: 'https://www.youtube.com:443/watch?v=PK1HyC37doc' })).toBeNull();
    });

    it('fails closed for projected replay URLs outside a consistent final lifecycle', () => {
        const replayUrl = 'https://www.youtube.com/watch?v=PK1HyC37doc';
        for (const lifecycle of [
            { status: 'scheduled' },
            { status: 'cancelled' },
            { status: 'completed', liveStatus: 'live' },
            { status: 'completed', liveStatus: 'cancelled' },
            { status: 'scheduled', liveStatus: 'completed' }
        ]) {
            expect(resolvePublicProjectionVideoOptions({
                isPublicProjection: true,
                videoUrl: replayUrl,
                ...lifecycle
            })).toBeNull();
        }

        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            status: 'completed',
            videoUrl: 'https://www.youtube.com/embed/live_stream?channel=UCa9ghvbup6VQmnDOdqwYpqQ'
        })).toBeNull();
        expect(resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            status: 'completed',
            videoUrl: 'https://twitch.tv/viperslive'
        }, { parentHost: 'allplays.ai' })).toBeNull();
    });

    it('allows only compatible active-live lifecycle pairs in public projections', () => {
        const liveUrl = 'https://www.youtube.com/embed/live_stream?channel=UCa9ghvbup6VQmnDOdqwYpqQ';
        const resolve = (lifecycle) => resolvePublicProjectionVideoOptions({
            isPublicProjection: true,
            videoUrl: liveUrl,
            ...lifecycle
        });

        expect(resolve({ status: 'scheduled', liveStatus: 'live' })?.hasVideo).toBe(true);
        expect(resolve({ liveStatus: 'live' })?.hasVideo).toBe(true);
        for (const status of ['completed', 'cancelled', 'postponed', 'unexpected']) {
            expect(resolve({ status, liveStatus: 'live' })).toBeNull();
        }
    });

    it('formats live and replay chat like the canonical viewer without allowing stored markup', () => {
        const html = formatOverlayChatMessageHtml(
            '*Update* @all plays see https://allplays.ai/game.html and `ready` <img src=x onerror=alert(1)>'
        );

        expect(html).toContain('<strong>Update</strong>');
        expect(html).toContain('<span class="chat-mention">@ALL PLAYS</span>');
        expect(html).toContain('class="chat-link"');
        expect(html).toContain('<code class="chat-code">ready</code>');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(html).not.toContain('<img');
        expect(formatOverlayChatMessageHtml('javascript:alert(1)')).not.toContain('<a ');
    });

    it('builds a replay duration from plays, saved conversation, reactions, and recorded media', () => {
        expect(getOverlayReplayDurationMs({
            replayEvents: [{ gameClockMs: 90_000 }],
            replayChat: [{ createdAt: 101_000 }],
            replayReactions: [{ createdAt: { toMillis: () => 160_000 } }],
            replayStartAt: 100_000,
            videoDurationMs: 120_000
        })).toBe(120_000);
        expect(getOverlayReplayDurationMs({
            replayEvents: [{ gameClockMs: -1 }],
            replayChat: [{ createdAt: 'invalid' }],
            replayStartAt: 100_000
        })).toBe(0);
    });

    it('anchors replay conversation to the game clock when tracking begins mid-game', () => {
        const replayStartAt = getOverlayReplayStartAt({
            replayEvents: [{
                id: 'resumed-event',
                gameClockMs: 20 * 60 * 1000,
                createdAt: 1_300_000
            }],
            replayChat: [{ id: 'later-chat', createdAt: 1_360_000 }]
        });

        expect(replayStartAt).toBe(100_000);
        expect(getOverlayReplayDurationMs({
            replayEvents: [{ gameClockMs: 20 * 60 * 1000 }],
            replayChat: [{ createdAt: 1_360_000 }],
            replayStartAt
        })).toBe(21 * 60 * 1000);
    });

    it('uses only the latest reset epoch for replay events, conversation, and duration', () => {
        const replayEvents = [
            { id: 'stale-goal', type: 'goal', gameClockMs: 45 * 60 * 1000, createdAt: 100_000 },
            { id: 'old-reset', type: 'reset', gameClockMs: 0, createdAt: 120_000 },
            { id: 'stale-after-old-reset', type: 'goal', gameClockMs: 10 * 60 * 1000, createdAt: 130_000 },
            { id: 'latest-reset', type: 'reset', gameClockMs: 0, createdAt: 200_000 },
            { id: 'fresh-goal', type: 'goal', gameClockMs: 30_000, createdAt: 230_000 }
        ];
        const replayChat = [
            { id: 'stale-chat', createdAt: 150_000 },
            { id: 'fresh-chat', createdAt: 220_000 }
        ];
        const replayReactions = [
            { id: 'stale-reaction', createdAt: 190_000 },
            { id: 'fresh-reaction', createdAt: 225_000 }
        ];
        const latestEpoch = filterOverlayReplayStreams({ replayEvents, replayChat, replayReactions });

        expect(latestEpoch.resetBoundaryMs).toBe(200_000);
        expect(latestEpoch.replayEvents.map((event) => event.id)).toEqual(['latest-reset', 'fresh-goal']);
        expect(latestEpoch.replayChat.map((message) => message.id)).toEqual(['fresh-chat']);
        expect(latestEpoch.replayReactions.map((reaction) => reaction.id)).toEqual(['fresh-reaction']);

        const replayStartAt = getOverlayReplayStartAt({ replayEvents, replayChat, replayReactions });
        expect(replayStartAt).toBe(200_000);
        expect(getOverlayReplayDurationMs({
            replayEvents,
            replayChat,
            replayReactions,
            replayStartAt
        })).toBe(30_000);
    });

    it('uses server timestamps for reset membership when the tracker clock is skewed', () => {
        const latestEpoch = filterOverlayReplayStreams({
            fallbackResetAt: 200_000,
            replayEvents: [
                { id: 'stale-device-ahead', type: 'goal', createdAt: 190_000, clientCreatedAt: 250_000 },
                { id: 'fresh-device-behind', type: 'goal', createdAt: 210_000, clientCreatedAt: 150_000 }
            ],
            replayChat: [
                { id: 'stale-chat', createdAt: 199_999 },
                { id: 'fresh-chat', createdAt: 200_001 }
            ]
        });

        expect(latestEpoch.replayEvents.map((event) => event.id)).toEqual(['fresh-device-behind']);
        expect(latestEpoch.replayChat.map((message) => message.id)).toEqual(['fresh-chat']);
        expect(getOverlayReplayStartAt({
            fallbackResetAt: 200_000,
            replayEvents: latestEpoch.replayEvents,
            replayChat: latestEpoch.replayChat
        })).toBe(200_000);
    });

    it('prefers the game reset timestamp while reset-event publication finishes later', () => {
        const latestEpoch = filterOverlayReplayStreams({
            fallbackResetAt: 200_000,
            replayEvents: [
                { id: 'reset-event', type: 'reset', createdAt: 220_000 },
                { id: 'fresh-goal', type: 'goal', createdAt: 230_000 }
            ],
            replayChat: [{ id: 'during-reset-cleanup', createdAt: 210_000 }],
            replayReactions: [{ id: 'after-reset', createdAt: 215_000 }]
        });

        expect(latestEpoch.resetBoundaryMs).toBe(200_000);
        expect(latestEpoch.replayChat.map((message) => message.id)).toEqual(['during-reset-cleanup']);
        expect(latestEpoch.replayReactions.map((reaction) => reaction.id)).toEqual(['after-reset']);
    });

    it('enables the YouTube player API for replay without rewriting other providers or invalid URLs', () => {
        const source = getControllableReplayEmbedUrl(
            'https://www.youtube.com/embed/PK1HyC37doc?autoplay=1&mute=1',
            'http://localhost:8000'
        );
        const url = new URL(source);

        expect(url.searchParams.get('autoplay')).toBe('0');
        expect(url.searchParams.get('mute')).toBe('1');
        expect(url.searchParams.get('enablejsapi')).toBe('1');
        expect(url.searchParams.get('playsinline')).toBe('1');
        expect(url.searchParams.get('origin')).toBe('http://localhost:8000');
        expect(getControllableReplayEmbedUrl('https://player.twitch.tv/?channel=vipers', 'http://localhost:8000'))
            .toBe('https://player.twitch.tv/?channel=vipers');
        expect(getControllableReplayEmbedUrl('not a url', 'http://localhost:8000')).toBe('not a url');
        const liveSource = new URL(getControllableYouTubeEmbedUrl(
            'https://www.youtube.com/embed/PK1HyC37doc?autoplay=1&mute=1',
            'http://localhost:8000'
        ));
        expect(liveSource.searchParams.get('autoplay')).toBe('1');
        expect(liveSource.searchParams.get('enablejsapi')).toBe('1');
        expect(liveSource.searchParams.get('origin')).toBe('http://localhost:8000');
    });

    it('accepts bounded YouTube replay telemetry and rejects unrelated player messages', () => {
        expect(parseYouTubeReplayTelemetry(JSON.stringify({
            event: 'infoDelivery',
            info: { currentTime: 32.5, duration: 120, playerState: 2, playbackRate: 1.5 }
        }))).toEqual({
            currentTimeMs: 32_500,
            durationMs: 120_000,
            playerState: 2,
            playbackRate: 1.5
        });
        expect(parseYouTubeReplayTelemetry({ event: 'infoDelivery', info: { currentTime: 0 } })).toEqual({
            currentTimeMs: 0,
            durationMs: null,
            playerState: null,
            playbackRate: null
        });
        expect(parseYouTubeReplayTelemetry('{bad json')).toBeNull();
        expect(parseYouTubeReplayTelemetry({ event: 'onStateChange', info: { currentTime: 12 } })).toBeNull();
        expect(parseYouTubeReplayTelemetry({ event: 'infoDelivery', info: { currentTime: null } })).toBeNull();
        expect(parseYouTubeReplayTelemetry({ event: 'infoDelivery', info: { currentTime: -1 } })).toBeNull();
    });

    it('normalizes game context and applies passive game-document updates', () => {
        const state = createOverlayState({
            team: { name: 'Vipers' },
            game: {
                opponentTeamName: 'Union KC',
                homeScore: 1,
                awayScore: 0,
                period: 'H1',
                liveClockMs: 1_200_000,
                liveStatus: 'live',
                liveLineup: { onCourt: ['p1'], bench: ['p2'] }
            },
            players: [
                { id: 'p1', name: 'Alex', number: 4 },
                { id: 'p2', name: 'Jordan', number: 7 }
            ]
        });

        applyOverlayGame(state, {
            opponent: 'Sporting Blue',
            homeScore: 2,
            awayScore: 1,
            period: 'H2',
            gameClockMs: 350_000,
            liveStatus: 'completed'
        });

        expect(state).toMatchObject({
            homeName: 'Vipers',
            awayName: 'Sporting Blue',
            homeScore: 2,
            awayScore: 1,
            period: 'H2',
            gameClockMs: 350_000,
            liveStatus: 'completed'
        });
        expect(getOverlayLineup(state, 'onCourt').map((player) => player.name)).toEqual(['Alex']);
        expect(getOverlayLineup(state, 'bench').map((player) => player.name)).toEqual(['Jordan']);
    });

    it('preserves lineup positions while optional roster details are unavailable', () => {
        const state = createOverlayState({
            game: { liveLineup: { onCourt: ['missing-1'], bench: ['missing-2'] } }
        });

        expect(getOverlayLineup(state, 'onCourt')).toEqual([expect.objectContaining({
            id: 'missing-1',
            name: 'Player 1',
            position: 'Roster details unavailable'
        })]);
        expect(getOverlayLineup(state, 'bench')).toEqual([expect.objectContaining({
            id: 'missing-2',
            name: 'Player 1',
            position: 'Roster details unavailable'
        })]);
    });

    it('uses the canonical live viewer count and preserves event-authoritative score during document refreshes', () => {
        const state = createOverlayState({
            game: {
                homeScore: 4,
                awayScore: 2,
                liveClockMs: 690_000,
                viewerCount: 3,
                liveViewerCount: 27,
                opponentStats: { away9: { name: 'Riley', goals: 1 } },
                liveResetAt: { toMillis: () => 12_345 }
            }
        });

        applyOverlayGame(state, {
            homeScore: 0,
            awayScore: 0,
            liveClockMs: 0,
            liveViewerCount: 31,
            liveLineup: { onCourt: ['p1'], bench: [] }
        }, { preserveEventState: true });

        expect(state).toMatchObject({
            homeScore: 4,
            awayScore: 2,
            gameClockMs: 690_000,
            viewerCount: 31,
            lastResetAt: 12_345,
            onCourt: [],
            opponentStats: { away9: { name: 'Riley', goals: 1 } }
        });
    });

    it.each(['event first', 'document first', 'initial load'])(
        'keeps document clock changes and event scores together (%s)', (order) => {
            const pause = {
                liveClockMs: 9_000, liveClockRunning: false, liveClockUpdatedAt: new Date(2_000)
            };
            const state = createOverlayState({
                game: { liveStatus: 'live', ...(order === 'initial load' ? pause : {}) }
            });
            const play = {
                id: 'basket', type: 'stat', playerId: 'p1', statKey: 'pts', value: 2,
                homeScore: 2, awayScore: 0, gameClockMs: 5_000, liveClockRunning: true,
                period: 'H2', onCourt: ['p1'], createdAt: 1_500
            };
            const rebuild = (events = [play]) => reconcileOverlayLiveEvents(
                state, events, stateTools, { useDocumentClock: true }
            );
            const refresh = (clock) => applyOverlayGame(state, clock, { preserveEventState: true });
            const expectClock = (gameClockMs, clockRunning, clockSnapshotAt) => {
                expect(state).toMatchObject({
                    gameClockMs, clockRunning, clockSnapshotAt,
                    homeScore: 2, awayScore: 0, period: 'H2', stats: { p1: { pts: 2 } }
                });
            };

            if (order === 'event first') rebuild();
            if (order !== 'initial load') refresh(pause);
            if (order === 'event first') expectClock(9_000, false, 2_000);
            rebuild();
            rebuild();
            expectClock(9_000, false, 2_000);

            refresh({ ...pause, liveClockRunning: true, liveClockUpdatedAt: 3_000 });
            expectClock(9_000, true, 3_000);
            for (const stale of [
                pause,
                { liveClockMs: 100, liveClockRunning: false },
                { liveClockMs: 100, liveClockUpdatedAt: 4_000 },
                { liveClockMs: -1, liveClockRunning: false, liveClockUpdatedAt: 4_000 }
            ]) {
                refresh({ ...stale, homeScore: 0, period: 'H1', liveLineup: { onCourt: ['stale'] } });
                rebuild();
                expectClock(9_000, true, 3_000);
                expect(state.onCourt).not.toContain('stale');
            }

            const trackerPause = { id: 'pause', type: 'clock_pause', gameClockMs: 16_000, createdAt: 3_500 };
            refresh({ liveClockMs: 15_000, liveClockRunning: true, liveClockUpdatedAt: 3_500 });
            rebuild([play, trackerPause]);
            expectClock(16_000, false, 3_500);

            refresh({ liveStatus: 'completed', liveClockMs: 17_000, liveClockRunning: true, liveClockUpdatedAt: 4_000 });
            rebuild([play, trackerPause]);
            expectClock(17_000, false, 4_000);
            reconcileOverlayLiveEvents(state, [play, trackerPause], stateTools);
            expectClock(16_000, false, 3_500);
        }
    );

    it.each([true, false])('a play that samples elapsed time does not stop the running clock (play first: %s)', (playFirst) => {
        const state = createOverlayState({ game: { liveStatus: 'live' } });
        const play = { id: 'basket', type: 'score_update', homeScore: 2, gameClockMs: 5_000, createdAt: 6_000 };
        const rebuild = () => reconcileOverlayLiveEvents(state, [play], stateTools, { useDocumentClock: true });
        if (playFirst) rebuild();
        applyOverlayGame(state, {
            liveClockMs: 0, liveClockRunning: true, liveClockUpdatedAt: 1_000
        }, { preserveEventState: playFirst });
        if (!playFirst) rebuild();
        expect(state).toMatchObject({ homeScore: 2, gameClockMs: 5_000, clockRunning: true, clockSnapshotAt: 6_000 });
        rebuild();
        expect(state).toMatchObject({ homeScore: 2, gameClockMs: 5_000, clockRunning: true, clockSnapshotAt: 6_000 });
    });

    it('discards prior document clock authority at reset and accepts a saved zero', () => {
        const state = createOverlayState({
            game: { liveStatus: 'live', liveClockMs: 9_000, liveClockRunning: true, liveClockUpdatedAt: 2_000 }
        });
        const rebuild = (events) => reconcileOverlayLiveEvents(
            state, events, stateTools, { useDocumentClock: true }
        );
        const reset = { id: 'reset', type: 'reset', gameClockMs: 0, createdAt: 3_000 };
        rebuild([reset]);
        applyOverlayGame(state, {
            liveClockMs: 9_000, liveClockRunning: true, liveClockUpdatedAt: 2_500
        }, { preserveEventState: true });
        rebuild([reset]);
        expect(state).toMatchObject({ gameClockMs: 0, clockRunning: false, clockSnapshotAt: 3_000 });
        applyOverlayGame(state, {
            liveResetAt: 3_000, liveClockMs: 0, liveClockRunning: true, liveClockUpdatedAt: 4_000
        }, { preserveEventState: true });
        rebuild([reset]);
        expect(state).toMatchObject({ gameClockMs: 0, clockRunning: true, clockSnapshotAt: 4_000 });
    });

    it('keeps the event baseline stable when a stale game projection arrives before a correction', () => {
        const state = createOverlayState({
            game: {
                homeScore: 3,
                awayScore: 1,
                period: 'H2',
                liveClockMs: 690_000,
                liveLineup: { onCourt: ['p1'], bench: ['p2'] },
                liveStatus: 'live'
            }
        });
        const goal = {
            id: 'goal-1', type: 'goal', description: 'Current goal',
            homeScore: 4, awayScore: 1, period: 'H2', gameClockMs: 700_000, createdAt: 1_000
        };

        reconcileOverlayLiveEvents(state, [goal], stateTools);
        applyOverlayGame(state, {
            homeScore: 1,
            awayScore: 0,
            period: 'H1',
            liveClockMs: 300_000,
            liveLineup: { onCourt: ['stale'], bench: [] },
            liveViewerCount: 22
        }, { preserveEventState: true });
        reconcileOverlayLiveEvents(state, [{
            id: 'lineup-2', type: 'lineup', onCourt: ['p2'], bench: ['p1'], createdAt: 2_000
        }], stateTools);

        expect(state).toMatchObject({
            homeScore: 3,
            awayScore: 1,
            period: 'H2',
            gameClockMs: 690_000,
            viewerCount: 22,
            onCourt: ['p2'],
            bench: ['p1']
        });
        expect(state.liveBaseline).toMatchObject({
            homeScore: 3,
            awayScore: 1,
            period: 'H2',
            gameClockMs: 690_000
        });
    });

    it('deduplicates event snapshots while applying absolute score and player stats', () => {
        const state = createOverlayState({
            team: { name: 'Vipers' },
            game: { opponent: 'Union KC', liveStatus: 'live' },
            players: [{ id: 'p11', name: 'Bennett Kurtz', number: '11' }]
        });
        const goal = {
            id: 'goal-1',
            type: 'goal',
            description: 'Kurtz scores',
            playerId: 'p11',
            statKey: 'goals',
            value: 1,
            homeScore: 1,
            awayScore: 0,
            period: 'H1',
            gameClockMs: 420_000,
            createdAt: 1000
        };

        applyOverlayEvents(state, [goal]);
        applyOverlayEvents(state, [goal]);

        expect(state.homeScore).toBe(1);
        expect(state.awayScore).toBe(0);
        expect(state.stats.p11.goals).toBe(1);
        expect(state.events).toHaveLength(1);
        expect(state.latestEvent).toMatchObject({ id: 'goal-1', tone: 'home-score', label: 'GOAL' });
    });

    it('keeps provider-side events distinct and resets overlay history safely', () => {
        const state = createOverlayState({ game: {}, events: [{ id: 'old', description: 'Old play', createdAt: 1 }] });
        applyOverlayEvents(state, [{ id: 'reset', type: 'reset', description: 'Game reset', createdAt: 2 }]);
        applyOverlayEvents(state, [{ id: 'away', type: 'goal', isOpponent: true, awayScore: 1, createdAt: 3 }]);

        expect(getOverlayEventTone({ type: 'clock_pause' })).toBe('system');
        expect(getOverlayEventTone({ type: 'undo' })).toBe('system');
        expect(getOverlayEventTone({ type: 'log_remove' })).toBe('system');
        expect(getOverlayEventTone({ type: 'goal', isOpponent: true })).toBe('away-score');
        expect(state.events.map((event) => event.id)).toEqual(['away', 'reset']);
        expect(state.awayScore).toBe(1);
    });

    it('labels point values while preserving neutral system-event presentation', () => {
        const state = createOverlayState({
            game: {},
            events: [
                { id: 'three', type: 'stat', statKey: 'pts', value: 3, homeScore: 3, createdAt: 1 },
                { id: 'undo', type: 'undo', description: 'Undo score', createdAt: 2 }
            ]
        });

        expect(state.events.find((event) => event.id === 'three')).toMatchObject({
            tone: 'home-score',
            label: '+3'
        });
        expect(state.events.find((event) => event.id === 'undo')).toMatchObject({
            tone: 'system',
            label: ''
        });
    });

    it('reconciles the complete ordered tracker snapshot without dropping non-play state events', () => {
        const state = createOverlayState({
            team: { name: 'Vipers' },
            game: {
                opponent: 'Union KC',
                homeScore: 0,
                awayScore: 0,
                period: 'H1',
                liveClockMs: 0,
                liveStatus: 'live',
                liveLineup: { onCourt: ['p1'], bench: ['p2'] }
            },
            players: [
                { id: 'p1', name: 'Alex', number: '4' },
                { id: 'p2', name: 'Jordan', number: '7' }
            ]
        });
        const events = [
            { id: 'lineup', type: 'lineup', onCourt: ['p2'], bench: ['p1'], createdAt: 100 },
            { id: 'start', type: 'clock_start', description: 'Game started', homeScore: 0, awayScore: 0, period: 'H1', gameClockMs: 1_000, createdAt: 200 },
            { id: 'sync', type: 'clock_sync', homeScore: 0, awayScore: 0, period: 'H1', gameClockMs: 5_000, createdAt: 300 },
            { id: 'home-stat', type: 'stat', description: 'Alex scores', playerId: 'p1', playerName: 'Alex', statKey: 'pts', value: 2, homeScore: 2, awayScore: 0, gameClockMs: 6_000, createdAt: 400 },
            { id: 'home-stat-undo', type: 'stat', description: 'Alex score reversed', playerId: 'p1', playerName: 'Alex', statKey: 'pts', value: -1, homeScore: 1, awayScore: 0, gameClockMs: 6_500, createdAt: 450 },
            { id: 'away-stat', type: 'stat', description: 'Away foul', playerId: 'opp1', opponentPlayerName: 'Away Player', statKey: 'fouls', value: 1, isOpponent: true, homeScore: 2, awayScore: 0, gameClockMs: 7_000, createdAt: 500 },
            { id: 'goal', type: 'goal', description: 'Goal', playerId: 'p1', statKey: 'goals', value: 1, homeScore: 3, awayScore: 0, gameClockMs: 8_000, createdAt: 600 },
            { id: 'score-update', type: 'score_update', description: 'Manual score', homeScore: 4, awayScore: 1, gameClockMs: 9_000, createdAt: 700 },
            { id: 'period', type: 'period_change', description: 'Second half', period: 'H2', homeScore: 4, awayScore: 1, gameClockMs: 10_000, createdAt: 800 },
            { id: 'volleyball', type: 'volleyball', description: 'Side out', homeScore: 5, awayScore: 1, gameClockMs: 11_000, createdAt: 900 },
            { id: 'baseball', type: 'baseball', description: 'Run scored', homeScore: 6, awayScore: 1, gameClockMs: 12_000, createdAt: 1_000 },
            { id: 'football-play', type: 'football_play', description: 'Pass complete', homeScore: 6, awayScore: 1, gameClockMs: 13_000, createdAt: 1_100 },
            { id: 'football-score', type: 'football_score', description: 'Touchdown', homeScore: 12, awayScore: 1, gameClockMs: 14_000, createdAt: 1_200 },
            { id: 'note', type: 'note', description: 'Great defensive shape', homeScore: 12, awayScore: 1, gameClockMs: 15_000, createdAt: 1_300 },
            { id: 'substitution', type: 'substitution', description: 'Jordan for Alex', onCourt: ['p2'], bench: ['p1'], homeScore: 12, awayScore: 1, gameClockMs: 16_000, createdAt: 1_400 },
            { id: 'undo', type: 'undo', description: 'Undo score', homeScore: 11, awayScore: 1, gameClockMs: 17_000, createdAt: 1_500 },
            { id: 'log-remove', type: 'log_remove', description: 'Removed play', homeScore: 11, awayScore: 1, gameClockMs: 18_000, createdAt: 1_600 },
            { id: 'pause', type: 'clock_pause', description: 'Game paused', homeScore: 11, awayScore: 1, gameClockMs: 19_000, createdAt: 1_700 }
        ];

        const result = reconcileOverlayLiveEvents(state, [...events].reverse(), stateTools);

        expect(result.processedEventIds).toEqual(events.map((event) => event.id));
        expect(state).toMatchObject({
            homeScore: 11,
            awayScore: 1,
            period: 'H2',
            gameClockMs: 19_000,
            clockRunning: false,
            onCourt: ['p2'],
            bench: ['p1']
        });
        expect(state.stats.p1).toMatchObject({ pts: 1, goals: 1 });
        expect(state.opponentStats.opp1).toMatchObject({ name: 'Away Player', fouls: 1 });
        expect(state.events.map((event) => event.id)).toEqual([
            'pause', 'log-remove', 'undo', 'substitution', 'note', 'football-score', 'football-play',
            'baseball', 'volleyball', 'period', 'score-update', 'goal', 'away-stat', 'home-stat-undo', 'home-stat', 'start'
        ]);
        expect(state.eventIds.size).toBe(events.length);
    });

    it('rebuilds opponent stat keys from live events while preserving baseline-only stats', () => {
        const state = createOverlayState({
            game: {
                homeScore: 2,
                awayScore: 1,
                liveStatus: 'live',
                opponentStats: {
                    away8: {
                        name: 'Jordan Vale',
                        number: '8',
                        goals: 1,
                        shots: 0,
                        assists: 2
                    }
                }
            }
        });
        const historicalGoal = {
            id: 'away-goal', type: 'goal', description: 'Jordan scores',
            playerId: 'away8', opponentPlayerName: 'Jordan Vale', opponentPlayerNumber: '8',
            statKey: 'goals', value: 1, isOpponent: true,
            homeScore: 2, awayScore: 1, createdAt: 1_000
        };
        const liveShot = {
            id: 'away-shot', type: 'stat', description: 'Jordan shoots',
            playerId: 'away8', opponentPlayerName: 'Jordan Vale', opponentPlayerNumber: '8',
            statKey: 'shots', value: 1, isOpponent: true,
            homeScore: 2, awayScore: 1, createdAt: 2_000
        };

        reconcileOverlayLiveEvents(state, [historicalGoal, liveShot], stateTools);

        expect(state.opponentStats.away8).toMatchObject({
            name: 'Jordan Vale',
            number: '8',
            goals: 1,
            shots: 1,
            assists: 2
        });

        reconcileOverlayLiveEvents(state, [historicalGoal, liveShot, {
            ...liveShot,
            id: 'away-shot-undo',
            description: 'Jordan shot reversed',
            value: -1,
            createdAt: 3_000
        }], stateTools);

        expect(state.opponentStats.away8).toMatchObject({ goals: 1, shots: 0, assists: 2 });
    });

    it('keeps an unrecognized future play event visible while applying its common state fields', () => {
        const state = createOverlayState({ game: { homeScore: 0, awayScore: 0, liveStatus: 'live' } });

        reconcileOverlayLiveEvents(state, [{
            id: 'future-event', type: 'timeout_awarded', description: 'Timeout awarded',
            homeScore: 2, awayScore: 1, period: 'Q3', gameClockMs: 42_000, createdAt: 1_000
        }], stateTools);

        expect(state).toMatchObject({ homeScore: 2, awayScore: 1, period: 'Q3', gameClockMs: 42_000 });
        expect(state.events.map((event) => event.id)).toEqual(['future-event']);
    });

    it('rebuilds from the complete snapshot so a late offline event cannot regress current state', () => {
        const state = createOverlayState({
            game: { homeScore: 0, awayScore: 0, liveStatus: 'live' }
        });
        const current = {
            id: 'current', type: 'score_update', description: 'Current score',
            homeScore: 2, awayScore: 0, gameClockMs: 20_000, createdAt: 2_000
        };
        reconcileOverlayLiveEvents(state, [current], stateTools);

        const lateOffline = {
            id: 'late-offline', type: 'score_update', description: 'Queued earlier score',
            homeScore: 1, awayScore: 0, gameClockMs: 10_000,
            clientCreatedAt: new Date(1_000).toISOString(), createdAt: 3_000
        };
        reconcileOverlayLiveEvents(state, [current, lateOffline], stateTools);

        expect(state.homeScore).toBe(2);
        expect(state.gameClockMs).toBe(20_000);
        expect(state.latestEvent.id).toBe('current');
        expect(state.events.map((event) => event.id)).toEqual(['current', 'late-offline']);
    });

    it('replays reset boundaries deterministically after reconnect and ignores duplicate ids', () => {
        const state = createOverlayState({
            game: { homeScore: 8, awayScore: 4, liveStatus: 'live' },
            players: [{ id: 'p1', name: 'Alex' }]
        });
        const duplicateGoal = {
            id: 'fresh-goal', type: 'goal', description: 'Fresh goal', playerId: 'p1', statKey: 'goals',
            value: 1, homeScore: 1, awayScore: 0, gameClockMs: 5_000, createdAt: 3_000
        };

        reconcileOverlayLiveEvents(state, [
            { id: 'stale-goal', type: 'goal', description: 'Stale goal', playerId: 'p1', statKey: 'goals', value: 1, homeScore: 8, awayScore: 4, createdAt: 1_000 },
            { id: 'reset', type: 'reset', description: 'Reset', homeScore: 0, awayScore: 0, gameClockMs: 0, createdAt: 2_000 },
            duplicateGoal,
            { ...duplicateGoal }
        ], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.awayScore).toBe(0);
        expect(state.stats.p1.goals).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['fresh-goal']);
        expect(Array.from(state.eventIds)).toEqual(['stale-goal', 'reset', 'fresh-goal']);

        reconcileOverlayLiveEvents(state, [{
            id: 'delayed-stale', type: 'score_update', description: 'Pre-reset delayed event',
            homeScore: 7, awayScore: 4, gameClockMs: 15_000,
            clientCreatedAt: new Date(4_000).toISOString(), createdAt: 1_500
        }], stateTools);
        expect(state.homeScore).toBe(1);
        expect(state.awayScore).toBe(0);
        expect(state.gameClockMs).toBe(5_000);
        expect(state.events.map((event) => event.id)).toEqual([]);
    });

    it('uses server timestamps for live reset membership while retaining client ordering', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000,
                liveResetEventId: 'first-reset'
            }
        });

        reconcileOverlayLiveEvents(state, [
            {
                id: 'stale-device-ahead',
                type: 'goal',
                description: 'Stale goal',
                homeScore: 9,
                awayScore: 0,
                clientCreatedAt: new Date(2_500).toISOString(),
                createdAt: 1_900
            },
            {
                id: 'fresh-device-behind',
                type: 'goal',
                description: 'Fresh goal',
                homeScore: 1,
                awayScore: 0,
                clientCreatedAt: new Date(1_500).toISOString(),
                createdAt: 2_100
            }
        ], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['fresh-device-behind']);
    });

    it('applies a reset marker before server-confirmed events from the new epoch', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000
            }
        });

        reconcileOverlayLiveEvents(state, [
            {
                id: 'fresh-device-behind',
                type: 'goal',
                description: 'Fresh goal',
                homeScore: 1,
                awayScore: 0,
                clientCreatedAt: new Date(1_000).toISOString(),
                createdAt: 2_100
            },
            {
                id: 'reset-marker',
                type: 'reset',
                description: 'Game reset',
                homeScore: 0,
                awayScore: 0,
                clientCreatedAt: new Date(2_500).toISOString(),
                createdAt: 2_000
            }
        ], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.awayScore).toBe(0);
        expect(state.events.map((event) => event.id)).toEqual(['fresh-device-behind']);
    });

    it('promotes a lone newer reset marker on the first snapshot', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000
            }
        });
        const secondReset = {
            id: 'second-reset',
            type: 'reset',
            homeScore: 0,
            awayScore: 0,
            createdAt: 3_000
        };

        reconcileOverlayLiveEvents(state, [
            {
                id: 'between-resets',
                type: 'goal',
                description: 'Stale goal between resets',
                homeScore: 7,
                awayScore: 0,
                createdAt: 2_700
            },
            secondReset
        ], stateTools);

        expect(state.homeScore).toBe(0);
        expect(state.events).toEqual([]);
        expect(state.lastResetAt).toBe(3_000);
        expect(state.lastResetEventId).toBe('second-reset');

        reconcileOverlayLiveEvents(state, [{
            id: 'second-epoch-goal',
            type: 'goal',
            description: 'Goal after second reset',
            homeScore: 1,
            awayScore: 0,
            createdAt: 3_100
        }], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['second-epoch-goal']);
    });

    it('treats an unseen reset marker as a newer epoch before its game update arrives', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000
            }
        });
        const firstReset = {
            id: 'first-reset',
            type: 'reset',
            homeScore: 0,
            awayScore: 0,
            clientCreatedAt: new Date(2_500).toISOString(),
            createdAt: 2_000
        };

        reconcileOverlayLiveEvents(state, [
            firstReset,
            {
                id: 'first-epoch-goal',
                type: 'goal',
                description: 'Goal after first reset',
                homeScore: 1,
                awayScore: 0,
                clientCreatedAt: new Date(1_000).toISOString(),
                createdAt: 2_100
            }
        ], stateTools);
        expect(state.homeScore).toBe(1);

        reconcileOverlayLiveEvents(state, [
            firstReset,
            {
                id: 'between-resets',
                type: 'goal',
                description: 'Stale goal between resets',
                homeScore: 7,
                awayScore: 0,
                clientCreatedAt: new Date(3_500).toISOString(),
                createdAt: 2_700
            },
            {
                id: 'second-reset',
                type: 'reset',
                homeScore: 0,
                awayScore: 0,
                clientCreatedAt: new Date(3_600).toISOString(),
                createdAt: 3_000
            },
            {
                id: 'second-epoch-goal',
                type: 'goal',
                description: 'Goal after second reset',
                homeScore: 1,
                awayScore: 0,
                clientCreatedAt: new Date(1_500).toISOString(),
                createdAt: 3_100
            }
        ], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['second-epoch-goal']);
        expect(state.lastResetAt).toBe(3_000);
    });

    it('associates a later reset marker with a game boundary that arrived first', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000
            }
        });
        const firstReset = {
            id: 'first-reset',
            type: 'reset',
            homeScore: 0,
            awayScore: 0,
            createdAt: 2_200
        };
        reconcileOverlayLiveEvents(state, [firstReset], stateTools);

        state.lastResetAt = 4_000;
        applyOverlayGame(state, {
            homeScore: 0,
            awayScore: 0,
            liveResetAt: 4_000,
            liveResetEventId: 'second-reset'
        });
        reconcileOverlayLiveEvents(state, [
            firstReset,
            {
                id: 'second-epoch-goal',
                type: 'goal',
                description: 'Goal after game reset',
                homeScore: 1,
                awayScore: 0,
                clientCreatedAt: new Date(1_000).toISOString(),
                createdAt: 4_100
            },
            {
                id: 'second-reset',
                type: 'reset',
                homeScore: 0,
                awayScore: 0,
                clientCreatedAt: new Date(4_500).toISOString(),
                createdAt: 3_800
            }
        ], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['second-epoch-goal']);
        expect(state.lastResetEventBoundaryMs).toBe(3_800);
        expect(state.lastAcknowledgedGameResetBoundaryMs).toBe(4_000);
    });

    it('accepts a delayed marker after a markerless game-boundary snapshot', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000,
                liveResetEventId: 'first-reset'
            }
        });
        reconcileOverlayLiveEvents(state, [], stateTools);

        applyOverlayGame(state, {
            homeScore: 0,
            awayScore: 0,
            liveResetAt: 4_000,
            liveResetEventId: 'delayed-reset-marker'
        });
        reconcileOverlayLiveEvents(state, [], stateTools);
        expect(state.lastResetEventBoundaryMs).toBe(4_000);
        expect(state.pendingGameResetBoundaryMs).toBe(4_000);

        reconcileOverlayLiveEvents(state, [{
            id: 'delayed-reset-marker',
            type: 'reset',
            homeScore: 0,
            awayScore: 0,
            createdAt: 3_800
        }, {
            id: 'post-reset-goal',
            type: 'goal',
            description: 'Goal after delayed reset marker',
            homeScore: 1,
            awayScore: 0,
            createdAt: 4_100
        }], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['post-reset-goal']);
        expect(state.lastResetEventBoundaryMs).toBe(3_800);
        expect(state.pendingGameResetBoundaryMs).toBe(0);
    });

    it('preserves post-marker plays when the corresponding game boundary arrives later', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000,
                liveResetEventId: 'first-reset'
            }
        });
        reconcileOverlayLiveEvents(state, [], stateTools);
        const secondReset = {
            id: 'second-reset',
            type: 'reset',
            homeScore: 0,
            awayScore: 0,
            createdAt: 3_000
        };
        const postResetGoal = {
            id: 'post-reset-goal',
            type: 'goal',
            description: 'Goal after reset marker',
            homeScore: 1,
            awayScore: 0,
            createdAt: 3_050
        };

        reconcileOverlayLiveEvents(state, [secondReset, postResetGoal], stateTools);
        expect(state.homeScore).toBe(1);
        expect(state.lastResetEventBoundaryMs).toBe(3_000);

        state.lastResetAt = 3_100;
        applyOverlayGame(state, {
            homeScore: 0,
            awayScore: 0,
            liveResetAt: 3_100,
            liveResetEventId: 'second-reset'
        });
        reconcileOverlayLiveEvents(state, [secondReset, postResetGoal], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['post-reset-goal']);
        expect(state.lastResetEventBoundaryMs).toBe(3_000);
        expect(state.lastAcknowledgedGameResetBoundaryMs).toBe(3_100);
    });

    it('uses reset identity to distinguish a later markerless reset from an acknowledgement', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000,
                liveResetEventId: 'reset-zero'
            }
        });
        reconcileOverlayLiveEvents(state, [], stateTools);

        reconcileOverlayLiveEvents(state, [{
            id: 'reset-one',
            type: 'reset',
            homeScore: 0,
            awayScore: 0,
            createdAt: 3_000
        }, {
            id: 'between-resets',
            type: 'goal',
            description: 'Goal after reset one',
            homeScore: 1,
            awayScore: 0,
            createdAt: 3_100
        }], stateTools);
        expect(state.homeScore).toBe(1);
        expect(state.lastResetEventId).toBe('reset-one');

        // Reset one's game update failed. Reset two then failed to publish its
        // marker but did update the game with its distinct reserved identity.
        applyOverlayGame(state, {
            homeScore: 0,
            awayScore: 0,
            liveResetAt: 4_000,
            liveResetEventId: 'reset-two'
        });
        reconcileOverlayLiveEvents(state, [{
            id: 'reset-one',
            type: 'reset',
            homeScore: 0,
            awayScore: 0,
            createdAt: 3_000
        }, {
            id: 'between-resets',
            type: 'goal',
            description: 'Goal after reset one',
            homeScore: 1,
            awayScore: 0,
            createdAt: 3_100
        }], stateTools);

        expect(state.homeScore).toBe(0);
        expect(state.events).toEqual([]);
        expect(state.lastResetEventBoundaryMs).toBe(4_000);
        expect(state.lastAcknowledgedGameResetEventId).toBe('reset-two');
    });

    it('acknowledges a markerless game boundary before the next reset', () => {
        const state = createOverlayState({
            game: {
                homeScore: 0,
                awayScore: 0,
                liveStatus: 'live',
                liveResetAt: 2_000
            }
        });
        reconcileOverlayLiveEvents(state, [], stateTools);

        state.lastResetAt = 4_000;
        applyOverlayGame(state, {
            homeScore: 0,
            awayScore: 0,
            liveResetAt: 4_000
        });
        reconcileOverlayLiveEvents(state, [], stateTools);
        expect(state.lastResetEventBoundaryMs).toBe(4_000);
        expect(state.lastAcknowledgedGameResetBoundaryMs).toBe(4_000);

        reconcileOverlayLiveEvents(state, [
            {
                id: 'between-resets',
                type: 'goal',
                description: 'Stale goal between resets',
                homeScore: 7,
                awayScore: 0,
                createdAt: 4_500
            },
            {
                id: 'next-reset',
                type: 'reset',
                homeScore: 0,
                awayScore: 0,
                createdAt: 5_000
            },
            {
                id: 'next-epoch-goal',
                type: 'goal',
                description: 'Goal after next reset',
                homeScore: 1,
                awayScore: 0,
                createdAt: 5_100
            }
        ], stateTools);

        expect(state.homeScore).toBe(1);
        expect(state.events.map((event) => event.id)).toEqual(['next-epoch-goal']);
        expect(state.lastResetAt).toBe(5_000);
    });

    it('sorts replacement chat and supplies a realistic local fixture', () => {
        const state = createOverlayState();
        replaceOverlayChat(state, [
            { id: 'older', senderName: 'One', text: 'Earlier', createdAt: 10 },
            { id: 'newer', senderName: 'ALL PLAYS', text: 'Latest', createdAt: 20 }
        ]);
        const fixture = createOverlayDemoFixture(100_000);

        expect(state.chatMessages.map((message) => message.id)).toEqual(['newer', 'older']);
        expect(state.chatMessages[0].ai).toBe(false);
        replaceOverlayChat(state, [{ id: 'trusted-fixture', senderName: 'ALL PLAYS', text: 'Fixture', ai: true }]);
        expect(state.chatMessages[0].ai).toBe(false);
        expect(fixture.game.liveStatus).toBe('live');
        expect(fixture.events.length).toBeGreaterThanOrEqual(4);
        expect(fixture.players.length).toBeGreaterThanOrEqual(6);
    });
});

it.each([true, false])('keeps live and replay names, scores and photos aligned (home=%s)', (isHome) => {
    const team = { name: 'Managed', photoUrl: '/managed.png' };
    const game = {
        id: 'synthetic', isHome, opponent: '\u2003\u202f', opponentTeamName: ' Linked ',
        homeTeamName: isHome ? 'Wrong side' : ' Venue Rival ',
        awayTeamName: isHome ? ' Venue Rival ' : 'Wrong side',
        opponentTeamPhoto: '/rival.png', homeScore: isHome ? 42 : 38, awayScore: isHome ? 38 : 42,
        status: 'live', liveStatus: 'live'
    };
    const expected = opponent => ({
        homeName: isHome ? 'Managed' : opponent, awayName: isHome ? opponent : 'Managed',
        homePhoto: isHome ? '/managed.png' : '/rival.png', awayPhoto: isHome ? '/rival.png' : '/managed.png',
        homeScore: game.homeScore, awayScore: game.awayScore
    });
    const live = createOverlayState({ team, game });
    expect(live).toMatchObject(expected('Linked'));
    const replay = { ...game, status: 'completed', liveStatus: 'completed' };
    expect(createOverlayState({ team, game: replay })).toMatchObject(expected('Linked'));
    applyOverlayGame(live, { ...replay, opponent: ' Next ' });
    expect(live).toMatchObject(expected('Next'));
    expect(createOverlayState({ team, game: { ...replay, opponentTeamName: '\t' } })).toMatchObject(expected('Venue Rival'));
    expect(createOverlayState({ team, game: { ...replay, opponentTeamName: '', homeTeamName: '', awayTeamName: '' } })).toMatchObject(expected('Opponent'));
    expect(createOverlayState({ team, game: { ...replay, opponent: 'TBD', isPublicProjection: true } })).toMatchObject(expected('TBD'));
});
