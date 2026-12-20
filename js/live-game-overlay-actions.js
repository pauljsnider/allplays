import { createReplayAlignment } from './replay-alignment.js?v=1';
import { createTapReplayTiming } from './replay-tap-timing.js?v=1';

const ACTION_ID = /^[A-Za-z0-9_-]{1,160}$/;
const REVISION = /^[a-f0-9]{64}$/;
const playable = result => ['confirmed', 'estimated'].includes(result?.status);

export function isTrackedReplayScore(event, teamId, statConfig = {}, { sourceKind = 'live' } = {}) {
    if (!event || event.isOpponent === true) return false;
    const type = String(event.type || '').toLowerCase();
    if (type === 'football_score') {
        // The football tracker uses possession side relative to the tracked
        // team. Live rows carry points; finalized logs carry value.
        if (event.teamSide === 'away') return false;
        // Some older finalizers defaulted isOpponent to false even for
        // opposing scores and discarded the tracker possession token.
        const tracked = event.teamSide === 'home' || (!!teamId && event.teamId === teamId) ||
            (sourceKind === 'live' && event.isOpponent === false);
        return tracked && Number(event.points ?? event.value) > 0;
    }
    const tracked = event.isOpponent === false || (!!teamId && event.teamId === teamId);
    if (!tracked) return false;
    const key = String(event.statKey || '').toLowerCase();
    if (type === 'goal') return event.value == null || Number(event.value) > 0;
    const configured = String(statConfig?.scoringColumn || '').trim().toLowerCase();
    const validConfigured = configured && Array.isArray(statConfig.columns) &&
        statConfig.columns.some(column => String(column || '').trim().toLowerCase() === configured);
    return type === 'stat' && (validConfigured ? key === configured : ['pts', 'points', 'goals'].includes(key)) &&
        Number(event.value) > 0;
}

export async function fingerprintReplayActions(events, cryptoProvider = globalThis.crypto) {
    if (!cryptoProvider?.subtle) return null;
    // Hash the whole authorized, ordered sequence, not only ordinal IDs.
    // Never emit names, descriptions, or raw timing metadata in the URL.
    const entries = events.map(e => [
        e.id, e.type, e.period, e.gameClockMs, e.createdAtMs, e.serverCreatedAtMs,
        e.statKey, e.value, e.isOpponent, e.teamId, e.playerId, e.playerName,
        ...(e.type === 'football_score' ? [e.points, e.teamSide] : []),
        e.description, e.homeScore, e.awayScore
    ]);
    const bytes = await cryptoProvider.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(entries)));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

export function readReplayActionRequest(params) {
    if (params.action === undefined && params.actionMode === undefined && params.actionRev === undefined &&
        params.replayRev === undefined) return null;
    if (!ACTION_ID.test(params.action || '') || !REVISION.test(params.actionRev || '') ||
        !REVISION.test(params.replayRev || '') || !['play', 'clip'].includes(params.actionMode)) return { invalid: true };
    return { id: params.action, mode: params.actionMode, actionRev: params.actionRev, replayRev: params.replayRev };
}

export function buildReplayActionUrl(href, { teamId, gameId, action, actionRev, replayRev, mode = 'play' }) {
    const normalized = readReplayActionRequest({ action, actionMode: mode, actionRev, replayRev });
    if (!teamId || !gameId || !normalized || normalized.invalid) return null;
    // Link directly to the canonical overlay, not an intermediate redirect.
    const url = new URL('./live-game-overlay.html', href);
    url.search = new URLSearchParams({ teamId, gameId, replay: 'true', action,
        actionMode: mode, actionRev, replayRev }).toString();
    return url.toString();
}

function createTapTimingActions({ game, events, actionRev, activeVideoKey }) {
    const timing = game?.replayTiming;
    // Only a ready record for this exact video may drive seeks and clips.
    if (!actionRev || !activeVideoKey || timing?.status !== 'ready' || timing.videoKey !== activeVideoKey ||
        !REVISION.test(timing.revision || '')) return null;
    const resolver = createTapReplayTiming({
        events: events.filter(event => ACTION_ID.test(event.id || '')), timing
    });
    return { revision: timing.revision, actionRev, gameStartSec: resolver.gameStartSec,
        resolveEvent: resolver.resolveEvent };
}

export function createOverlayReplayActions({ game, events, actionRev, activeVideoId, activeVideoKey,
    sourceKind = 'live' }) {
    const evidence = game?.replayAlignment;
    // Stream start + tracker tap times: one offset for the whole recording.
    if (!evidence && game?.replayTiming) return createTapTimingActions({ game, events, actionRev, activeVideoKey });
    if (!actionRev || !activeVideoId || evidence?.eventListRevision !== actionRev ||
        (evidence?.sourceKind ?? 'live') !== sourceKind ||
        !REVISION.test(evidence?.revision || '') || evidence.recording?.videoId !== activeVideoId) return null;
    const evidenceById = new Map();
    for (const entry of Array.isArray(evidence.events) ? evidence.events : []) {
        if (ACTION_ID.test(entry?.id || '')) {
            evidenceById.set(entry.id, evidenceById.has(entry.id) ? null : entry);
        }
    }
    const resolver = createReplayAlignment({
        game, revision: evidence.revision, recording: evidence.recording,
        events: events.filter(event => ACTION_ID.test(event.id || '')).map(event => {
            const timing = evidenceById.get(event.id);
            return {
                id: event.id, period: event.period, epoch: timing?.epoch, runId: timing?.runId,
                clockSec: Number.isFinite(event.gameClockMs) ? event.gameClockMs / 1000 : undefined,
                direction: timing?.direction, occurredWallRange: timing?.occurredWallRange,
                tapWallRange: timing?.tapWallRange, tapLagRangeSec: timing?.tapLagRangeSec,
                staleClock: timing?.staleClock, batchEntered: timing?.batchEntered,
                confirmedMediaRange: timing?.confirmedMediaRange,
                confirmedRevision: timing?.confirmedRevision, confirmedVideoId: timing?.confirmedVideoId,
                isGameStart: timing?.isGameStart === true
            };
        }),
        clockCues: Array.isArray(evidence.clockCues) ? evidence.clockCues : [],
        minuteObservations: Array.isArray(evidence.minuteObservations) ? evidence.minuteObservations : []
    });
    if (resolver.resolveEvent('').videoId !== activeVideoId) return null;
    return {
        revision: evidence.revision, actionRev,
        gameStartSec: resolver.resolveGameStart().seekSec,
        resolveEvent: resolver.resolveEvent
    };
}

export function resolveReplayActionRequest(request, actions) {
    if (!request) return { status: 'none' };
    if (request.invalid || !actions || request.actionRev !== actions.actionRev ||
        request.replayRev !== actions.revision) return { status: 'unavailable' };
    const result = actions.resolveEvent(request.id);
    if (!playable(result) || !Number.isFinite(result.startSec) || !Number.isFinite(result.endSec) ||
        result.startSec < 0 || result.endSec <= result.startSec) return { status: 'unavailable' };
    return { status: 'ready', id: request.id, mode: request.mode,
        startMs: result.startSec * 1000, endMs: result.endSec * 1000 };
}
