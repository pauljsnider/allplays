import { resolveAuthorizedReplayPlayback } from './game-replay-playback.js?v=8';
import { resolveGameReplayPlaybackSource } from './game-replay-video.js?v=3';
import { buildReplayActionUrl, createOverlayReplayActions, isTrackedReplayScore } from './live-game-overlay-actions.js?v=8';
import { createOverlayState, filterOverlayReplayStreams, formatOverlayClock, reconcileOverlayLiveEvents } from './live-game-overlay-model.js?v=40';
import { buildReplaySessionState } from './live-game-replay.js?v=3';
import * as stateTools from './live-game-state.js?v=101';
import { loadReplayActionSource } from './replay-action-source.js?v=10';
import { replayVideoKey, syncReplayTiming } from './replay-tap-timing.js?v=4';
import { shareOrCopy } from './utils.js?v=443429';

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
    const actions = createOverlayReplayActions({ ...source, game: { ...game, replayTiming }, activeVideoKey });
    return actions && { ...actions, poster: `https://i.ytimg.com/vi/${playback.videoId}/mqdefault.jpg` };
}

function links(actions, ids, action, href) {
    const clip = actions?.resolveEvent(action);
    if (clip?.status !== 'estimated' || !Number.isFinite(clip.startSec) || !Number.isFinite(clip.endSec) ||
        clip.startSec < 0 || clip.endSec <= clip.startSec) return null;
    const params = { ...ids, action, actionRev: actions.actionRev, replayRev: actions.revision };
    const play = buildReplayActionUrl(href, params);
    const share = buildReplayActionUrl(href, { ...params, mode: 'clip' });
    return play && share ? { play, share, poster: actions.poster } : null;
}

// Reconcile only the display list. The overlay hashes the entire sequence,
// including removals, so the source used for timing must stay untouched.
function activeLiveEvents(events, finalized) {
    const pending = new Map();
    const canceled = new Set();
    for (const event of events) {
        if (event.type !== 'stat' || !event.playerId || event.isOpponent) continue;
        const key = JSON.stringify([event.playerId, String(event.statKey).toLowerCase(), Math.abs(event.value)]);
        const stack = pending.get(key) || [];
        if (event.value > 0) {
            stack.push(event);
            pending.set(key, stack);
        } else if (event.value < 0 && /^(UNDO|REMOVE)\b/i.test(event.description)) {
            canceled.add(event);
            // REMOVE can target an older entry. Keep plays corroborated by
            // the final log and withhold ambiguous live clips.
            if (/^REMOVE\b/i.test(event.description) && stack.length > 1) {
                const surviving = new Set(finalized.filter(row => /^finish-log-\d+$/.test(row.id)).map(finishKey).filter(Boolean));
                const missing = stack.filter(row => !surviving.has(finishKey(row)));
                if (missing.length === 1) {
                    canceled.add(missing[0]);
                    stack.splice(stack.indexOf(missing[0]), 1);
                } else {
                    for (const row of stack.splice(0)) canceled.add(row);
                }
            } else if (stack.length) {
                canceled.add(stack.pop());
            }
        }
    }
    return events.filter(event => !canceled.has(event));
}

// Finish writes use ordinal IDs for copies of live taps. Consume at most one
// matching copy per live row, never transfer a replay link across IDs.
function finishKey(event) {
    const clock = event.gameTime || event.clock || (Number.isFinite(event.gameClockMs) ? formatOverlayClock(event.gameClockMs) : '');
    if (!event.playerId || !clock || !event.period) return null;
    return JSON.stringify([event.playerId, event.period, String(clock).replace(/^0+(?=\d)/, ''),
        event.type, String(event.statKey || '').toLowerCase(), event.value, !!event.isOpponent]);
}

function playerHistory(source, finalized, playerId) {
    if (source.sourceKind !== 'live') return source.events;
    const live = activeLiveEvents(source.events, finalized);
    const ids = new Set(source.events.map(event => event.id));
    const copies = new Map();
    for (const event of live) {
        const key = finishKey(event);
        if (key && credit(event, playerId)) copies.set(key, (copies.get(key) || 0) + 1);
    }
    const extras = finalized.filter(event => {
        if (!credit(event, playerId) || ids.has(event.id)) return false;
        const key = finishKey(event);
        if (!/^finish-log-\d+$/.test(event.id) || !copies.get(key)) return true;
        copies.set(key, copies.get(key) - 1);
        return false;
    });
    return live.concat(extras);
}

// Matches the Firestore rule that allows unbounded live event reads.
function isCompletedGame(game) {
    return [game.status, game.liveStatus].some(status => ['completed', 'final'].includes(status));
}

function hasRecording(game) {
    return game.hasRecordedReplay === true ||
        (game.hasRecordedReplay !== false && resolveGameReplayPlaybackSource(game).state === 'playable');
}

async function prepareReplay({ teamId, game, team, configs, finalized, liveEvents }, deps) {
    const gameId = game.id;
    const ids = { teamId, gameId };
    const config = stateTools.resolveLiveStatConfig({ configs, game, team }) || game.statConfig || team?.statConfig;
    const video = hasRecording(game);
    let source = { events: finalized, sourceKind: 'finalized' };
    let persisted = finalized;
    if (video) {
        const database = deps.database;
        const raw = liveEvents ?? await database.getLiveEvents(teamId, gameId, { completed: isCompletedGame(game) }).catch(() => []);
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
    return { source, ids, config, video, counts };
}

// Each page load keeps one promise per game, shared across all actions and highlights.
export async function playerActions({ teamId, game, team, configs, playerId, finalized, href }, deps = {}) {
    const { source, ids, config, video, counts } = await prepareReplay({ teamId, game, team, configs, finalized }, deps);
    const fallbackRows = new Set(source.sourceKind === 'live' ? finalized : []);
    const seen = new Set();
    let resolution;
    const rows = [];
    for (const event of playerHistory(source, finalized, playerId)) {
        const role = credit(event, playerId);
        if (!role || typeof event.id !== 'string' || !event.id || seen.has(event.id)) continue;
        const indexed = counts.has(event.id);
        if (!indexed && !fallbackRows.has(event)) continue;
        seen.add(event.id);
        const score = role !== 'Participant' && event.type !== 'football_score' &&
            isTrackedReplayScore(event, teamId, config, source);
        const row = {
            ...event, replay: undefined, highlightRole: score ? role : null,
            gameTime: event.gameTime || event.clock || (Number.isFinite(event.gameClockMs) ? formatOverlayClock(event.gameClockMs) : '')
        };
        if (video && !indexed) {
            row.replay = Promise.resolve(null);
        } else if (video) {
            resolution ||= resolveGame(source, ids, deps).catch(() => null);
            row.replay = resolution.then(actions => counts.get(event.id) === 1 ? links(actions, ids, event.id, href) : null);
        }
        rows.push(row);
    }
    return rows;
}

// Reuse the action promises so the gallery never requests playback or timing again.
export async function playerHighlightPreviews(games) {
    const candidates = games.flatMap(({ gameId, gameLabel, gameDate, events }) =>
        events.filter(event => event.replay).map(async event => {
            const links = await event.replay;
            if (!links) return null;
            const stat = String(event.statKey || event.stat || event.type || '').trim();
            const defense = /^(blk|block)s?$/i.test(stat) ? 'Block' : /^(stl|steal)s?$/i.test(stat) ? 'Steal' : null;
            const role = !event.highlightRole ? defense || (/^reb(ound)?s?$/i.test(stat) ? 'Rebound' : stat || 'Play') :
                event.highlightRole === 'Assist' ? 'Assist' :
                event.type === 'goal' || /^goals?$/i.test(stat) ? 'Goal' :
                /^(pts|points)$/i.test(stat) ? 'Basket' : 'Score';
            return {
                ...links, role, gameLabel, gameDate, preferred: Boolean(event.highlightRole || defense),
                key: JSON.stringify([gameId, event.id]),
                clock: [event.period, event.clock || event.gameTime].filter(Boolean).join(' '),
                time: event.timestampMs || event.createdAtMs || event.timestamp?.toMillis?.() ||
                    event.timestamp?.seconds * 1000 || Number(event.timestamp) || 0
            };
        })
    );
    const playable = (await Promise.all(candidates)).filter(Boolean)
        .sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.time - a.time);
    return [...new Map(playable.map(item => [item.key, item])).values()];
}

// Use the overlay's complete source for revision binding. Filter only the display rows,
// so an assist, a copied finish log or a second roster entry cannot duplicate a score.
export async function teamScorePreviews({ teamId, team, games, configs, href, isCurrent = () => true }, deps) {
    const results = [];
    const recorded = [...new Map(games.filter(game => game.id && game.type !== 'practice' &&
        isCompletedGame(game) &&
        !game.replayAlignment && hasRecording(game)).map(game => [game.id, game])).values()];
    async function loadScores(game) {
        const [finalized, liveEvents] = await Promise.all([
            deps.database.getGameEvents(teamId, game.id, { limit: 200 }),
            deps.database.getLiveEvents(teamId, game.id, { completed: isCompletedGame(game) })
        ]);
        if (!isCurrent()) return;
        const { source, ids, counts, config } = await prepareReplay({ teamId, game, team, configs, finalized, liveEvents }, deps);
        if (source.truncated || !isCurrent()) return;
        const active = source.sourceKind === 'live' ? activeLiveEvents(source.events, finalized) : source.events;
        const scores = active.filter(event => counts.get(event.id) === 1 &&
            (!event.teamId || event.teamId === teamId) && isTrackedReplayScore(event, teamId, config, source));
        if (!scores.length) return;
        const actions = await resolveGame(source, ids, deps);
        if (!actions || !isCurrent()) return;
        const date = game.date?.toDate?.() || new Date(game.date);
        results.push({
            gameId: game.id,
            gameLabel: `vs. ${game.opponent || 'Opponent'}`,
            gameDate: Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '',
            events: scores.map(event => ({
                ...event, highlightRole: 'Scorer', replay: links(actions, ids, event.id, href),
                gameTime: event.gameTime || (Number.isFinite(event.gameClockMs) ? formatOverlayClock(event.gameClockMs) : '')
            }))
        });
    }
    // Bound concurrent Firestore pagination and first-view timing calls.
    let failed = 0;
    for (let i = 0; i < recorded.length && isCurrent(); i += 3) {
        const batch = await Promise.allSettled(recorded.slice(i, i + 3).map(loadScores));
        failed += batch.filter(row => row.status === 'rejected').length;
    }
    if (failed && failed === recorded.length) throw new Error('Unable to load team highlights');
    return playerHighlightPreviews(results);
}
