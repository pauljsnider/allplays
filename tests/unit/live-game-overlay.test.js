import { JSDOM } from 'jsdom';
import { basketballPlayDisplay } from '../../js/live-basketball-play.js';
import { rosterPlayerHref, setLinkedText } from '../../js/live-game-overlay-links.js';
import { releaseVersion } from '../helpers/browser-release.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createOverlayState, formatOverlayClock, getOverlayLineup, normalizeOverlayEvent } from '../../js/live-game-overlay-model.js';
import { completeAuthNavigation } from '../../apps/app/src/lib/authNextRoute.ts';

const html = readFileSync(new URL('../../live-game-overlay.html', import.meta.url), 'utf8');
const redirect = readFileSync(new URL('../../live-game-overlay-poc.html', import.meta.url), 'utf8');
const currentLiveGame = readFileSync(new URL('../../live-game.html', import.meta.url), 'utf8');
const currentLiveGameSource = readFileSync(new URL('../../js/live-game.js', import.meta.url), 'utf8');
const source = readFileSync(new URL('../../js/live-game-overlay.js', import.meta.url), 'utf8');
const modelSource = readFileSync(new URL('../../js/live-game-overlay-model.js', import.meta.url), 'utf8');
const videoSource = readFileSync(new URL('../../js/live-game-video.js', import.meta.url), 'utf8');
const chatSource = readFileSync(new URL('../../js/live-game-chat.js', import.meta.url), 'utf8');
const liveStateSource = readFileSync(new URL('../../js/live-game-state.js', import.meta.url), 'utf8');
const trackerSource = readFileSync(new URL('../../track-live.html', import.meta.url), 'utf8');
const legacyTrackerSource = readFileSync(new URL('../../js/live-tracker.js', import.meta.url), 'utf8');
const appTrackerSource = readFileSync(new URL('../../apps/app/src/lib/scheduleService.ts', import.meta.url), 'utf8');

it('uses a neutral home team name in the initial overlay markup', () => {
    expect(html).toMatch(/id="home-team-name"[^>]*>–<\/div>/);
});

function extractFunction(sourceText, name) {
    const start = sourceText.indexOf(`function ${name}(`);
    const signatureEnd = sourceText.indexOf('\n', start);
    const bodyStart = sourceText.lastIndexOf('{', signatureEnd);
    let depth = 0;

    for (let index = bodyStart; index < sourceText.length; index += 1) {
        if (sourceText[index] === '{') depth += 1;
        if (sourceText[index] === '}') depth -= 1;
        if (depth === 0) return sourceText.slice(start, index + 1);
    }

    throw new Error(`Unable to extract ${name}`);
}

describe('live overlay lineup empty states', () => {
    const unavailable = 'Lineup information is unavailable.';
    const noOnField = 'No on-field lineup has been posted yet.';
    const noBench = 'No bench lineup has been posted yet.';
    const emptyLineup = { onCourt: [], bench: [] };

    function render(game, optionalPlayersStatus, mode = {}) {
        const uiState = { game: createOverlayState({ game }), optionalPlayersStatus, ...mode };
        const lists = {};
        new Function('uiState', 'elements', 'getOverlayLineup', 'renderLineupList', 'shouldExcludePlayingTime', `
            ${extractFunction(source, 'renderLineup')}
            renderLineup();
        `)(uiState, { onFieldList: 'onCourt', benchList: 'bench' }, getOverlayLineup,
            (group, rows, emptyText) => { lists[group] = rows.length ? rows.map(row => row.name) : emptyText; },
            () => false);
        return lists;
    }

    it.each(['pending', 'failed'])('does not confirm absence when roster status is %s', status => {
        expect(render({ liveLineup: emptyLineup }, status)).toEqual({ onCourt: unavailable, bench: unavailable });
    });

    it('does not confirm absence from a public projection even if both arrays are present', () => {
        expect(render({ isPublicProjection: true, liveLineup: emptyLineup }, 'ready'))
            .toEqual({ onCourt: unavailable, bench: unavailable });
    });

    it('does not treat missing data or a non-array value as empty', () => {
        expect(render({}, 'ready')).toEqual({ onCourt: unavailable, bench: unavailable });
        expect(render({ liveLineup: { onCourt: [], bench: null } }, 'ready'))
            .toEqual({ onCourt: noOnField, bench: unavailable });
        expect(render({ liveLineup: { bench: [] } }, 'ready')).toEqual({ onCourt: unavailable, bench: noBench });
    });

    it('confirms explicit emptiness independently and leaves lineup rows in place', () => {
        expect(render({ liveLineup: emptyLineup }, 'ready')).toEqual({ onCourt: noOnField, bench: noBench });
        expect(render({ liveLineup: { onCourt: ['fixture-1'], bench: [] } }, 'ready'))
            .toEqual({ onCourt: ['Player 1'], bench: noBench });
    });

    it.each(['isDemo', 'isReplay'])('keeps existing empty text in %s mode', mode => {
        expect(render({}, 'pending', { [mode]: true })).toEqual({ onCourt: noOnField, bench: noBench });
    });
});

function processLiveEventSnapshots(snapshots) {
    const processNewEventsSource = extractFunction(currentLiveGameSource, 'processNewEvents');
    const retainActiveLiveEventWindowSource = extractFunction(currentLiveGameSource, 'retainActiveLiveEventWindow');
    const runSnapshots = new Function('collectVisibleLiveEventsSequentially', 'applyViewerEventToState', `
        return (snapshots) => {
            const state = { events: [], eventIds: new Set(), lastResetAt: 0 };
            const ACTIVE_LIVE_EVENTS_LIMIT = 20;
            const rerenderPlayFeed = () => {};
            const syncViewerClock = () => {};
            ${processNewEventsSource}
            ${retainActiveLiveEventWindowSource}
            snapshots.forEach((events) => {
                processNewEvents(events);
                retainActiveLiveEventWindow();
            });
            return state.events;
        };
    `)(
        (events, { seenIds }) => events.filter((event) => !seenIds.has(event.id)),
        (state, event) => ({
            state: { ...state, events: [...state.events, event] },
            shouldRenderLineup: false,
            shouldRenderScoreboard: false,
            shouldRenderPlayByPlay: false,
            shouldRenderStats: false,
            shouldCelebrateScore: false,
            shouldCelebrateEvent: false
        })
    );

    return runSnapshots(snapshots);
}

describe('live game overlay page', () => {
    it.each([
        [[3000, 2000], 3000, true],
        [[2100, 2000], 2100, true],
        [[2001, 2000], 2001, true],
        [[3000, 2000], 2000, false],
        [[3000, 2000], 2500, false],
        [[3000, 2000], 2800, false],
        [[2100, 2000], 2080, false],
        [[2000, 2000], 2000, false],
        [[630000, 690000], 630000, true],
        [[630000, 690000], 690000, false]
    ])('distinguishes old seek acknowledgements from current playback (%j, %s)', (targets, elapsedMs, stale) => {
        const uiState = { recentMediaSeekTargets: targets.map(targetMs => ({ targetMs, atMs: Date.now() })) };
        const check = new Function('uiState', `
            ${extractFunction(source, 'isStaleMediaSeekEcho')}
            return isStaleMediaSeekEcho;
        `)(uiState);
        expect(check(elapsedMs)).toBe(stale);
    });

    it.each(['recorded', 'youtube'].flatMap(videoMode => [1, 50].map(replaySpeed => ({ videoMode, replaySpeed }))))('corrects $videoMode media past the highlight end (speed=$replaySpeed)', ({ videoMode, replaySpeed }) => {
        const uiState = {
            isReplay: true, replaySession: {}, replaySpeed, replayPlaying: replaySpeed > 2,
            replayClip: { status: 'active' }, replayElapsedMs: 2000, videoMode
        };
        const syncReplayMedia = vi.fn();
        const sync = new Function('uiState', 'elements', 'replayBounds', 'isStaleMediaSeekEcho',
            'resetReplayToElapsed', 'pauseReplay', 'syncReplayMedia', `
            ${extractFunction(source, 'syncReplayFromMediaTime')}
            return syncReplayFromMediaTime;
        `)(uiState, { recordedVideo: { currentTime: 7, paused: true } },
            () => ({ startMs: 2000, endMs: 4000 }), () => false,
            (time) => { uiState.replayElapsedMs = time; }, () => { uiState.replayPlaying = false; }, syncReplayMedia);

        sync(7000, {});
        expect(uiState.replayElapsedMs).toBe(4000);
        expect(syncReplayMedia).toHaveBeenCalledWith({ seek: true, play: false });
        expect(uiState.replayPlaying).toBe(false);
    });

    it.each(['recorded', 'youtube'])('seeks %s media back inside the highlight when provider controls seek before its start', (videoMode) => {
        const uiState = {
            isReplay: true, replaySession: {}, replaySpeed: 1, replayPlaying: false,
            replayClip: { status: 'active' }, replayElapsedMs: 2000, videoMode
        };
        const elements = { recordedVideo: { currentTime: 0, paused: true } };
        const sendYouTubeCommand = vi.fn();
        const sync = new Function('uiState', 'elements', 'replayBounds', 'isStaleMediaSeekEcho',
            'rememberMediaSeek', 'sendYouTubeCommand', 'resetReplayToElapsed', 'pauseReplay', 'syncReplayMedia', `
            ${extractFunction(source, 'syncReplayFromMediaTime')}
            return syncReplayFromMediaTime;
        `)(uiState, elements, () => ({ startMs: 2000, endMs: 4000 }), () => false,
            vi.fn(), sendYouTubeCommand, (time) => { uiState.replayElapsedMs = time; }, vi.fn(), vi.fn());

        sync(0, {});
        expect(uiState.replayElapsedMs).toBe(2000);
        if (videoMode === 'recorded') expect(elements.recordedVideo.currentTime).toBe(2);
        else expect(sendYouTubeCommand).toHaveBeenCalledWith('seekTo', [2, true]);
        expect(uiState.replayPlaying).toBe(false);
    });

    it.each([
        [{ uid: 'viewer-1', displayName: 'Alexandra Long Account Name' }, 'Old nickname', 'Alexandra Long Account Name'],
        [{ uid: 'viewer-2', displayName: 'Taylor Account' }, 'Old nickname', 'Taylor Account'],
        [{ uid: 'viewer-3' }, 'Other account nickname', 'Fan'],
        [{ uid: 'viewer-4', displayName: 'ALL PLAYS' }, 'Old nickname', 'Fan'],
        [null, 'Guest Riley', 'Guest Riley']
    ])('uses the current account identity before guest names (%j)', (chatUser, anonName, expected) => {
        const resolveName = new Function('uiState', `
            ${extractFunction(source, 'isReservedChatDisplayName')}
            ${extractFunction(source, 'getChatSenderName')}
            return getChatSenderName();
        `);
        expect(resolveName({ chatUser, anonName })).toBe(expected);
    });

    it('keeps exactly the newest 20 events from overlapping live snapshots in chronological order', () => {
        const events = Array.from({ length: 25 }, (_, index) => ({
            id: `event-${index + 1}`,
            type: 'stat',
            createdAt: index + 1
        }));

        const retainedEvents = processLiveEventSnapshots([
            events.slice(0, 20),
            events.slice(5, 25)
        ]);

        expect(retainedEvents).toHaveLength(20);
        expect(retainedEvents.map((event) => event.id)).toEqual(
            events.slice(5, 25).map((event) => event.id)
        );
        expect(currentLiveGameSource).toContain('getLiveEvents(state.teamId, state.gameId)');
    });

    it('ships as a separate no-index broadcast canvas with accessible overlay regions', () => {
        expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
        expect(html).toContain('id="broadcast-stage"');
        expect(html).toContain('id="overlay-video"');
        expect(html).toContain('id="score-bug"');
        expect(html).toContain('id="plays-panel"');
        expect(html).toContain('id="insights-panel"');
        expect(html).toContain('id="reactions-overlay"');
        expect(html).toContain('id="replay-controls"');
        expect(html).toContain('id="replay-progress"');
        expect(html).toContain('data-replay-speed="4"');
        expect(html).toContain('data-replay-speed="50"');
        expect(html).toContain('aria-live="polite"');
        expect(html).toContain('id="chat-form"');
        expect(html).toContain('id="chat-input"');
        expect(html).toContain('maxlength="2000"');
        expect(html).toContain('id="chat-sign-in"');
        expect(html).toContain('id="mention-menu"');
        expect(html).toContain('id="mention-allplays"');
        expect(html).toContain('id="anon-change-btn"');
        expect(html).toContain('id="ai-thinking"');
        expect(html).toContain('id="chat-badge"');
        expect(html).toContain('data-chat-reaction="fire"');
        expect(html).toContain('id="replay-scan-status"');
        expect(html).toContain('Video catches up when paused');
        expect(html).toContain('class="replay-play-glyph"');
        expect(html).toContain('class="replay-pause-glyph"');
        expect(html).toContain('data-replay-action="play"');
        expect(html).toContain('id="share-game"');
        expect(html).toContain('id="watch-replay"');
        expect(html).toContain('id="watch-replay-menu"');
        expect(html).toContain('aria-label="Watch Replay"');
        expect(html).toContain('>Watch Replay <span aria-hidden="true">→</span></a>');
        expect(html).toContain('id="scoreboard-toggle"');
        expect(html).toContain('id="scoreboard-menu-toggle"');
        expect(html).toContain('id="mute-toggle"');
        expect(html).toContain('id="fullscreen-toggle"');
        expect(html).toContain('id="game-actions-menu"');
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).not.toContain('id="classic-view-link"');
        expect(html).toContain('id="match-report-link"');
        expect(html).toContain('id="game-details-link"');
        expect(html).toContain('id="replay-access-gate"');
        expect(html).toContain('id="announcer-toggle"');
        expect(html).toContain('id="opponent-tab"');
        expect(html).toContain('id="home-team-photo"');
        expect(html).toContain('id="away-team-photo"');
        expect(html).toContain('data-score-hidden="false"');
        expect(html).toMatch(/\.panel-tab\s*\{[^}]*min-width:\s*44px;/);
        expect(html).toContain(`js/live-game-overlay.js?v=${releaseVersion('js/live-game-overlay.js')}`);
    });

    it('does not present placeholder score or waiting copy as the loaded game state', () => {
        expect(html).toContain('<span id="home-score" class="team-score">–</span>');
        expect(html).toContain('<span id="away-score" class="team-score">–</span>');
        expect(html).toContain('<span id="period" class="period-label">–</span>');
        expect(html).toContain('id="game-clock" class="game-clock" datetime="PT0M0S">--:--</time>');
        expect(html).toContain('<strong id="video-fallback-title">Waiting for the game feed</strong>');

        const elements = {
            videoFallback: { hidden: true },
            videoFallbackTitle: { textContent: 'Waiting for the game feed' },
            videoFallbackCopy: { textContent: '' }
        };
        const showVideoFallback = new Function('elements', 'resetVideoElements', 'refreshReplayClip', `
            ${extractFunction(source, 'showVideoFallback')}
            return showVideoFallback;
        `)(elements, () => {}, () => {});

        showVideoFallback('The scoreboard, plays, and chat stay live here.', 'No stream for this game yet');
        expect(elements.videoFallback.hidden).toBe(false);
        expect(elements.videoFallbackTitle.textContent).toBe('No stream for this game yet');
        expect(elements.videoFallbackCopy.textContent).toBe('The scoreboard, plays, and chat stay live here.');
        expect(source).toContain("'No stream for this game yet'");
        expect(source).toContain('check back at game time');
    });

    it('keeps the local demo isolated while wiring canonical subscriptions and authenticated chat posting', () => {
        expect(source).toContain("params.demo === '1'");
        expect(source).toContain("params.replay === 'true'");
        expect(source).toContain('startDemoReplayMode');
        expect(source).toContain(`return import('./db.js?v=${releaseVersion('js/db.js')}')`);
        expect(source).toContain(`import('./live-game-state.js?v=${releaseVersion('js/live-game-state.js')}')`);
        expect(source).toContain('stateTools.applyResetEventState');
        expect(source).toContain('reconcileOverlayLiveEvents');
        expect(source).toContain("from './live-game-overlay-model.js?v=40'");
        expect(source).toContain("import('./live-game-video.js?v=443322')");
        expect(source).not.toContain('loadPublicGameResetIdentity');
        expect(source).toContain('resolvePublicProjectionVideoOptions');
        expect(source).toContain('getSafeOverlayProviderUrl(publicUrl)');
        expect(modelSource).toContain('stateTools.applyViewerEventToState');
        expect(modelSource).toContain('stateTools.collectVisibleLiveEventsSequentially');
        expect(source).toContain('stateTools.shouldResetViewerFromGameDoc');
        expect(source).toContain('database.subscribeGame');
        expect(source).toContain('database.subscribeLiveEvents');
        expect(source).toContain('database.subscribeLiveChat');
        expect(source).toContain('database.subscribeReactions');
        expect(source).toContain('getOverlayLiveClockMs');
        expect(source).toContain('syncLiveClockAnchor');
        expect(source).toContain(`import('./auth.js?v=${releaseVersion('js/auth.js')}')`);
        expect(source).toContain("import('./live-game-chat.js?v=4')");
        expect(currentLiveGameSource).toContain("from './live-game-overlay-model.js?v=40'");
        expect(currentLiveGameSource).toContain("from './live-game-video.js?v=443322'");
        expect(currentLiveGameSource).toContain("from './live-game-chat.js?v=4'");
        expect(modelSource).toContain("from './game-replay-video.js?v=3'");
        expect(videoSource).toContain("from './game-replay-video.js?v=3'");
        expect(chatSource).toContain("from './game-replay-video.js?v=3'");
        expect(source).toContain("from './safe-image-url.js?v=1'");
        expect(source).toContain('database.postLiveChatMessage');
        expect(source).toContain('database.sendReaction');
        expect(source).toContain('uiState.chatUser.uid');
        expect(source).toContain('resolveSafeProfilePhotoWriteUrl');
        expect(source).toContain('createSafeImageElement');
        expect(source).toContain('formatOverlayChatMessageHtml');
        expect(source).toContain('generateAiResponse');
        expect(source).toContain("import('./firebase-ai.js?v=1')");
        expect(source).toContain('handleMentionInput');
        expect(source).toContain('ensureChatDisplayName');
        expect(source).not.toContain('liveChatDisplayName:');
        expect(source).toContain('updateChatUnread');
        expect(source).toContain('text.length > 2000');
        expect(source).toContain('Date.now() - uiState.lastChatSentAt < 1500');
        expect(source).toContain('Message failed to send. Score and video remain connected.');
        expect(source).toContain('database.getLiveEvents');
        expect(source).toContain('database.getLiveChatHistory');
        expect(source).toContain('database.getLiveReactions');
        expect(source).toContain('buildReplaySessionState');
        expect(source).toContain('collectReplayEventWindow');
        expect(source).toContain('collectReplayStreamWindow');
        expect(source).toContain('getReplayElapsedMs');
        expect(source).toContain('seekReplay');
        expect(source).toContain('syncReplayMedia');
        expect(source).toContain('handleYouTubeReplayMessage');
        expect(source).toContain('parseYouTubeReplayTelemetry');
        expect(source).not.toContain('updateGame(');
        expect(source).not.toContain('trackViewerPresence(');
        expect(source).toContain('sendChatReaction');
        expect(source).toContain("from './game-share-links.js?v=2'");
        expect(source).toContain(`from './utils.js?v=${releaseVersion('js/utils.js')}'`);
        expect(source).toContain("from './live-game-announcer.js?v=2'");
        expect(source).toContain("import('./team-entitlements.js?v=14')");
        expect(source).toContain('isRecordedReplayTeamPassGateEnabled');
        expect(source).toContain('getTeamEntitlementStatus');
        expect(source).toContain('showReplayAccessGate');
        expect(source).toContain('options.isRecordedReplay === true');
        expect(source).toContain("uiState.videoMuted ? 'mute' : 'unMute'");
        expect(source).toContain('requestFullscreen');
        expect(source).toContain('buildGameWatchShareUrl');
        expect(source).toContain('toggleScoreboardVisibility');
        expect(source).not.toContain('elements.classicViewLink');
        expect(source).toContain("setConnectionIssue('replay'");
        expect(source).toContain('connectionIssues: new Map()');
        expect(source).toContain("state.events.slice(pageStart, pageStart + pageSize)");
        expect(source).toContain('renderTeamPhoto');
        expect(source).toContain('image.dataset.source === safeUrl');
    });

    it('keeps every current tracker live-event family in the overlay parity inventory', () => {
        const eventInventory = [
            ['lineup', [trackerSource, legacyTrackerSource]],
            ['clock_start', [trackerSource, legacyTrackerSource]],
            ['clock_pause', [trackerSource, legacyTrackerSource]],
            ['clock_sync', [trackerSource, legacyTrackerSource]],
            ['period_change', [trackerSource, legacyTrackerSource]],
            ['stat', [trackerSource, legacyTrackerSource, appTrackerSource]],
            ['goal', [trackerSource]],
            ['volleyball', [trackerSource]],
            ['baseball', [trackerSource]],
            ['football_play', [trackerSource]],
            ['football_score', [trackerSource]],
            ['note', [trackerSource, legacyTrackerSource]],
            ['substitution', [legacyTrackerSource]],
            ['undo', [trackerSource, legacyTrackerSource]],
            ['log_remove', [legacyTrackerSource]],
            ['reset', [trackerSource]],
            ['score_update', [appTrackerSource]]
        ];

        eventInventory.forEach(([eventType, producers]) => {
            producers.forEach((producer) => expect(producer).toContain(`type: '${eventType}'`));
        });
        expect(liveStateSource).toContain("event?.type === 'lineup'");
        expect(liveStateSource).toContain("event?.type === 'clock_sync'");
        expect(modelSource).toContain("event.type === 'clock_start'");
        expect(modelSource).toContain("event.type === 'clock_pause'");
        expect(modelSource).toContain("event.type === 'reset'");
        expect(modelSource).toContain('stateTools.applyViewerEventToState');
    });

    it('provides focus, panel, keyboard, demo, and reciprocal viewer navigation', () => {
        expect(html).toContain('id="focus-toggle"');
        expect(html).toContain('id="demo-lab"');
        expect(html).toContain('data-action="home-goal"');
        expect(source).toContain("event.key.toLowerCase() === 'f'");
        expect(source).toContain('togglePanel');
        expect(source).toContain('usesCompactPanelLayout');
        expect(html).toContain('data-panel-layout="wide"');
        expect(html).toContain('data-panel-open="false"');
        expect(html).toContain('@media (min-width: 901px) and (max-width: 1320px)');
        expect(currentLiveGame).toContain('id="overlay-view-link"');
        expect(currentLiveGame).toContain('id="overlay-view-link-label"');
        expect(currentLiveGame).toContain('<span id="overlay-view-link-label">Watch Live</span>');
        expect(currentLiveGameSource).toContain("overlayViewLink: q('#overlay-view-link')");
        expect(currentLiveGameSource).toContain('els.overlayViewLink.href = `live-game-overlay.html?teamId=');
        expect(currentLiveGameSource).toContain("? 'Game replay video'");
        expect(currentLiveGameSource).toContain(": 'Live stream';");
        expect(currentLiveGameSource).toContain("hasReplayPlayback ? 'Watch Replay' : 'Watch Live'");
        expect(currentLiveGameSource).toContain("els.overlayViewLink.classList.toggle('hidden', !hasReplayPlayback && !hasLivePlayback)");
    });

    it('keeps the former preview URL as a query-preserving compatibility redirect', () => {
        expect(redirect).toContain("new URL('live-game-overlay.html', window.location.href)");
        expect(redirect).toContain('destination.search = window.location.search');
        expect(redirect).toContain('destination.hash = window.location.hash');
    });
});


describe('overlay responsive state', () => {
    it.each([
        [568, 320, false, true], [844, 390, false, true], [932, 430, false, true],
        [390, 844, false, true], [1280, 720, false, false], [1440, 900, false, false],
        [1024, 768, true, true], [1440, 900, true, false]
    ])('chooses the correct panel layout at %ix%i replay=%s', (width, height, isReplay, compact) => {
        const window = { matchMedia(query) {
            const maxWidth = query.match(/max-width: (\d+)px/);
            const maxHeight = query.match(/max-height: (\d+)px/);
            return { matches: (!maxWidth || width <= Number(maxWidth[1])) &&
                (!maxHeight || height <= Number(maxHeight[1])) &&
                (!query.includes('orientation: landscape') || width > height) };
        } };
        const layout = new Function('window', 'uiState', `
            ${extractFunction(source, 'usesLandscapeLayout')}
            ${extractFunction(source, 'usesCompactPanelLayout')}
            return usesCompactPanelLayout();
        `)(window, { isReplay });
        expect(layout).toBe(compact);
    });

    it('tracks keyboard viewport changes and restores the full stage without touching playback state', () => {
        const input = {};
        const properties = {};
        const elements = { chatInput: input, body: { dataset: {}, style: {
            setProperty: (name, value) => { properties[name] = value; }
        } } };
        const window = { innerHeight: 390, visualViewport: { height: 210, offsetTop: 12 } };
        const document = { activeElement: input };
        const update = new Function('window', 'document', 'elements', 'usesLandscapeLayout', `
            ${extractFunction(source, 'updateVisibleViewport')}
            return updateVisibleViewport;
        `)(window, document, elements, () => true);
        update();
        expect(elements.body.dataset.keyboard).toBe('true');
        expect(properties).toEqual({ '--visible-height': '210px', '--visible-top': '12px' });
        window.visualViewport = { height: 390, offsetTop: 0 };
        update();
        expect(elements.body.dataset.keyboard).toBe('false');
        expect(properties['--visible-height']).toBe('390px');
        window.visualViewport = null;
        update();
        expect(properties['--visible-top']).toBe('0px');
    });
});


it('returns from landscape sign-in to the exact overlay document, query and fragment', async () => {
    const viewerPath = '/live-game-overlay.html?teamId=team-1&gameId=game-1&view=live%20game#chat';
    const location = new URL(viewerPath, 'https://allplays.ai');
    const signInUrl = new Function('window', `
        ${extractFunction(source, 'getChatSignInUrl')}
        return getChatSignInUrl();
    `)({ location });
    const next = new URLSearchParams(signInUrl.split('?')[1]).get('next');
    expect(next).toBe(viewerPath);
    const navigate = vi.fn();
    const locationObject = { hash: '#/auth', replace: vi.fn(), reload: vi.fn() };
    await expect(completeAuthNavigation(next, navigate, { locationObject })).resolves.toBe('document');
    expect(locationObject.replace).toHaveBeenCalledWith(viewerPath);
    expect(navigate).not.toHaveBeenCalled();
    expect(locationObject.reload).not.toHaveBeenCalled();
});

describe('replay dock contract', () => {
    const page = readFileSync(new URL('../../live-game-overlay.html', import.meta.url), 'utf8');
    const script = readFileSync(new URL('../../js/live-game-overlay.js', import.meta.url), 'utf8');

    it('keeps every existing control present and unique', () => {
        for (const id of [
            'replay-controls', 'replay-play', 'replay-restart', 'replay-progress', 'replay-current', 'replay-duration',
            'landscape-speed', 'replay-clip', 'replay-clip-label', 'replay-full-game', 'replay-action-notice',
            'replay-scan-status', 'hero-event', 'score-bug', 'home-score', 'away-score', 'game-clock', 'period', 'chat-badge',
            'plays-panel', 'insights-panel', 'event-list', 'replay-highlights-list', 'replay-all-actions-list',
            'live-status', 'viewer-count', 'watch-replay', 'open-stream', 'share-game', 'mute-toggle', 'game-actions-toggle',
            'share-game-menu', 'scoreboard-menu-toggle', 'watch-replay-menu', 'match-report-link', 'game-details-link',
            'provider-menu-link', 'focus-toggle', 'scoreboard-toggle', 'fullscreen-toggle'
        ]) expect(page.split(`id="${id}"`).length - 1, id).toBe(1);
        expect([...page.matchAll(/data-replay-speed="(\d+)"/g)].map((match) => match[1])).toEqual(['1', '2', '3', '4', '10', '20', '50']);
        expect([...page.matchAll(/data-panel="(\w+)"/g)].map((match) => match[1])).toEqual(['plays', 'insights', 'chat']);
    });

    it('limits dock styling to replay outside short landscape', () => {
        expect(page).toContain('.overlay-dock { display: contents; }');
        const css = page.slice(page.indexOf('/* Replay dock:'), page.indexOf('@media (prefers-reduced-motion: reduce) {'));
        const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
            .filter((line) => /^\s*[.#b]\S*.*[,{]/.test(line) && /(body|#|^\s*\.)/.test(line) && !/^\s*[a-z-]+:/.test(line));
        expect(selectors.length).toBeGreaterThan(40);
        for (const line of selectors.filter((line) => !/^\s*\.dock-button/.test(line))) {
            expect(line).toContain('data-replay="true"');
            expect(line).toContain(':not([data-landscape="true"])');
        }
    });

    it('leaves modified and failed jumps to the browser', () => {
        const handler = script.slice(script.indexOf("jump.addEventListener('click'"), script.indexOf('controls.appendChild(jump)'));
        for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) expect(handler).toContain(key);
        expect(handler).toContain('if (jumpToActionInPlace(jump, event.id)) click.preventDefault();');
    });
});

describe('basketball play cards', () => {
    it('renders venue and signed points without changing attribution or numeric score slots', () => {
        const document = new JSDOM('').window.document;
        const buildCard = new Function('document', 'uiState', 'basketballPlayDisplay', 'formatOverlayClock',
            'rosterPlayerHref', 'setLinkedText', `
                ${extractFunction(source, 'createTextElement')}
                ${extractFunction(source, 'trackedPlayerHref')}
                ${extractFunction(source, 'eventPresentation')}
                ${extractFunction(source, 'updateEventCardPresentation')}
                ${extractFunction(source, 'setEventText')}
                ${extractFunction(source, 'renderEventCard')}
                return renderEventCard;
            `);
        for (const game of [{ isHome: false, scoreOrientation: 'venue' }, { isHome: false, scoreOrientation: 'team-opponent' },
            { isHome: true }, { isHome: null }, {}]) {
            const uiState = {
                teamId: 'fixture-team',
                game: { game: { ...game, homeScore: 7, awayScore: 12, sport: ' ' },
                    team: { sport: ' Basketball ' }, playerMap: new Map([['p0', {}]]) }
            };
            const render = buildCard(document, uiState, basketballPlayDisplay, formatOverlayClock, rosterPlayerHref,
                (element, text, href) => setLinkedText(element, text, href, document));
            for (const ownership of [{}, { isOpponent: true }, { isOpponent: true, opponentPlayerName: 'Fixture Rival' }]) {
                const side = Boolean(ownership.isOpponent) !== (game.isHome === false) ? 'Away' : 'Home';
                for (const [key, value, label] of [
                    ['REB', 1, ''], ['PtS', -1, 'Undo -1'], ['pOiNtS', '-2', 'Undo -2'],
                    ['pts', 1, '+1'], ['pts', '2', '+2'], ['pts', 3, '+3'],
                    ...[0, '0', undefined, '', 'invalid', Infinity].map(value => ['pts', value, 'SCORE'])
                ]) {
                    const event = Object.freeze(normalizeOverlayEvent({
                        id: 'fixture-event', type: 'stat', statKey: key, value, description: 'Fixture play',
                        playerId: 'p0', playerNumber: '0', homeScore: 7, awayScore: 12,
                        ...(ownership.isOpponent ? {} : { playerName: 'Fixture Player' }), ...ownership
                    }));
                    const card = render(event);
                    expect(card.querySelector('.event-side-tag').textContent).toBe(side);
                    expect(card.dataset.tone).toBe(side.toLowerCase() + (label ? '-score' : ''));
                    expect(card.querySelector('.event-label')?.textContent || '').toBe(label);
                    expect(card.querySelector('.event-description').textContent).toBe(event.description);
                    expect(card.querySelector('.event-player a')?.getAttribute('href') ?? null).toBe(
                        ownership.isOpponent ? null : 'player.html#teamId=fixture-team&playerId=p0'
                    );
                    if (!ownership.isOpponent) expect(card.querySelector('.event-player').textContent).toBe('#0 Fixture Player');
                }
            }

            for (const event of [
                { type: 'score_update', scoreSide: 'home' }, { type: 'score_update', scoreSide: 'away' },
                { type: 'score_update' }, { type: 'clock_pause' }, { type: 'undo' }, { type: 'log_remove' },
                { type: 'substitution', isOpponent: true }, { type: 'goal', isOpponent: true, statKey: 'goals' }
            ]) {
                const row = normalizeOverlayEvent(event);
                const before = render(row).outerHTML;
                expect(render(row).dataset.tone).toBe(row.tone);
                const basketball = uiState.game.team.sport;
                uiState.game.team.sport = 'soccer';
                expect(render(row).outerHTML).toBe(before);
                uiState.game.team.sport = basketball;
            }
        }
    });
});
