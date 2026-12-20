import { resolveAuthorizedReplayPlayback } from './game-replay-playback.js?v=5';
import { resolveGameReplayPlaybackSource } from './game-replay-video.js?v=3';
import { buildReplayActionUrl, createOverlayReplayActions, isTrackedReplayScore } from './live-game-overlay-actions.js?v=5';
import { createOverlayState, filterOverlayReplayStreams, formatOverlayClock, reconcileOverlayLiveEvents } from './live-game-overlay-model.js?v=34';
import { buildReplaySessionState } from './live-game-replay.js?v=3';
import * as stateTools from './live-game-state.js?v=66';
import { loadReplayActionSource } from './replay-action-source.js?v=1';
import { replayVideoKey, syncReplayTiming } from './replay-tap-timing.js?v=1';
import { shareOrCopy } from './utils.js?v=443394';

export async function sharePlayerClip(url) {
    const { status } = await shareOrCopy({ title: 'Game clip', url, clipboardText: url });
    return { copied: 'Clip link copied', shared: 'Clip shared', failed: 'Unable to copy clip link' }[status] || '';
}

function credit(event, playerId) {
    if (!playerId || event.isOpponent === true || (event.type === 'football_score' && event.teamSide === 'away')) return null;
    if ([event.playerId || event.playerID, event.scorerId, event.scorerPlayerId].includes(playerId)) return 'Scorer';
    if ([event.assistPlayerId, event.assisterId, event.assistId, event.assistedByPlayerId,
        event.assist?.playerId, event.assistedBy?.playerId].includes(playerId) ||
        [event.assistPlayerIds, event.assists].some(list => Array.isArray(list) &&
            list.some(item => (item?.playerId || item?.id || item) === playerId))) return 'Assist';
    if ([event.players, event.playerIds].some(list => Array.isArray(list) &&
        list.some(item => (item?.playerId || item?.id || item) === playerId))) return 'Participant';
    return null;
}

async function resolveGame(source, ids, deps) {
    const { game, actionRev } = source;
    if (!actionRev || game.replayAlignment) return null;
    const playback = await (deps.authorize || resolveAuthorizedReplayPlayback)(ids);
    if (!playback?.hasVideo || !playback.videoId) return null;
    const activeVideoKey = await replayVideoKey(playback.videoId);
    if (!activeVideoKey) return null;
    let replayTiming = game.replayTiming;
    if (replayTiming?.videoKey !== activeVideoKey || replayTiming.status !== 'ready') {
        replayTiming = await (deps.sync || syncReplayTiming)(ids);
    }
    return createOverlayReplayActions({ ...source, game: { ...game, replayTiming }, activeVideoKey });
}

function links(actions, ids, action, href) {
    const clip = actions?.resolveEvent(action);
    if (clip?.status !== 'estimated' || !Number.isFinite(clip.startSec) || !Number.isFinite(clip.endSec) ||
        clip.startSec < 0 || clip.endSec <= clip.startSec) return null;
    const params = { ...ids, action, actionRev: actions.actionRev, replayRev: actions.revision };
    const play = buildReplayActionUrl(href, params);
    const share = buildReplayActionUrl(href, { ...params, mode: 'clip' });
    return play && share ? { play, share } : null;
}

// Each page load keeps one promise per game, shared across all actions and highlights.
export async function playerActions({ teamId, game, team, configs, playerId, finalized, href }, deps = {}) {
    const gameId = game.id;
    const ids = { teamId, gameId };
    const config = stateTools.resolveLiveStatConfig({ configs, game, team }) || game.statConfig || team?.statConfig;
    const video = game.hasRecordedReplay === true ||
        (game.hasRecordedReplay !== false && resolveGameReplayPlaybackSource(game).state === 'playable');
    let source = { events: finalized, sourceKind: 'finalized' };
    let persisted = finalized;
    if (video) {
        const database = deps.database || await import('./db.js?v=4433218');
        const raw = await database.getLiveEvents(teamId, gameId).catch(() => []);
        const epoch = filterOverlayReplayStreams({ replayEvents: raw, fallbackResetAt: game.liveResetAt });
        const session = buildReplaySessionState({ ...ids, game, replayEvents: epoch.replayEvents });
        const state = createOverlayState({ team: team || {}, game: { ...game, liveResetAt: null } });
        reconcileOverlayLiveEvents(state, session.replayEvents, stateTools);
        source = await loadReplayActionSource({
            ...ids, game, config, liveEvents: [...state.events].reverse(),
            database: { getGameEvents: async () => finalized.slice(0, 200) }
        });
        if (source.sourceKind === 'live') persisted = epoch.replayEvents;
        // Truncation disables links, but the legacy page can still list older actions.
        if (source.truncated) source.events = finalized;
    }
    // Overlay normalization can generate display IDs. Only unique stored IDs may link.
    const counts = new Map();
    for (const { id } of persisted) {
        if (typeof id === 'string' && id) counts.set(id, (counts.get(id) || 0) + 1);
    }
    const seen = new Set();
    let resolution;
    const rows = [];
    for (const event of source.events) {
        const role = credit(event, playerId);
        if (!role || !counts.has(event.id) || seen.has(event.id)) continue;
        seen.add(event.id);
        const score = role !== 'Participant' && event.type !== 'football_score' &&
            isTrackedReplayScore(event, teamId, config, source);
        const row = {
            ...event, replay: undefined, highlightRole: score ? role : null,
            gameTime: event.gameTime || event.clock || (Number.isFinite(event.gameClockMs) ? formatOverlayClock(event.gameClockMs) : '')
        };
        if (video) {
            resolution ||= resolveGame(source, ids, deps).catch(() => null);
            row.replay = resolution.then(actions => counts.get(event.id) === 1 ? links(actions, ids, event.id, href) : null);
        }
        rows.push(row);
    }
    return rows;
}
