import { normalizeOverlayEvent } from './live-game-overlay-model.js?v=34';
import { fingerprintReplayActions, isTrackedReplayScore } from './live-game-overlay-actions.js?v=5';

// The overlay and player pages must fingerprint the same ordered, unfiltered list.
export async function loadReplayActionSource({ database, game, teamId, gameId, config, liveEvents }) {
    const isTeamScore = event => isTrackedReplayScore(event, teamId, config, { sourceKind });
    let events = liveEvents;
    let sourceKind = 'live';
    let truncated = false;
    // Some historical games have only a start marker in liveEvents.
    // Read the same authorized finalized collection used by the report;
    // never mix ordinal events into live playback state or double-count.
    if ((game?.replayAlignment?.sourceKind === 'finalized' || (!game?.replayAlignment && !events.some(isTeamScore))) &&
        typeof database.getGameEvents === 'function') {
        try {
            const finalized = await database.getGameEvents(teamId, gameId, { limit: 200 });
            if (Array.isArray(finalized) && finalized.length) {
                sourceKind = 'finalized';
                truncated = finalized.length >= 200;
                events = finalized.slice().reverse().map((event, index) => {
                    const clock = String(event.gameTime || '').match(/^(\d+):([0-5]\d)$/);
                    return normalizeOverlayEvent({
                        ...event, description: event.description || event.text,
                        gameClockMs: Number.isFinite(event.gameClockMs) ? event.gameClockMs :
                            clock ? (Number(clock[1]) * 60 + Number(clock[2])) * 1000 : undefined
                    }, index);
                });
            }
        } catch { /* the normal timeline and video remain independently available */ }
    }
    let actionRev = null;
    try { if (!truncated) actionRev = await fingerprintReplayActions(events); }
    catch { /* ordinary playback remains available */ }
    return { events, actionRev, game, sourceKind, truncated, scores: events.filter(isTeamScore) };
}
