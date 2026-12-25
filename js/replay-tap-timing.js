// Replay timing from one offset: video position = tap wall time - stream start.
//
// Every AllPlays tracker tap stores Date.now() in milliseconds. A YouTube live
// replay starts at the stream's actual start time, so a single subtraction
// places any tap in the video for the whole game, halftime included. The
// scorekeeper taps after the play happens (measured +1s to +19s on the Nov 21
// and Dec 19 reference games), so playback starts LEAD_SEC before the tap.

export const TAP_TIMING_VERSION = 1;
export const TAP_LEAD_SEC = 25;
export const TAP_TAIL_SEC = 5;
export const GAME_START_LEAD_SEC = 5;
// A recording whose wall span and media duration disagree by more than this
// has a gap or trim, so one offset no longer holds for the whole video.
const RECORDING_GAP_TOLERANCE_SEC = 30;

const valid = Number.isFinite;
const SYSTEM_TYPES = new Set(['clock_start', 'clock_stop', 'clock_pause', 'clock_resume', 'clock_sync',
    'period_change', 'lineup', 'game_log', 'system']);

function tapMs(event) {
    return valid(event?.createdAtMs) && event.createdAtMs > 1e12 ? event.createdAtMs : null;
}

function isGameStartEvent(event) {
    const type = String(event?.type || '').toLowerCase();
    const text = String(event?.description || event?.text || '').trim().toLowerCase();
    return type === 'clock_start' || text === 'game started';
}

/**
 * timing: { startedAtMs, endedAtMs?, durationSec } for the linked replay video.
 * events: normalized overlay events (createdAtMs is the tracker tap time).
 */
export function createTapReplayTiming({ events = [], timing } = {}) {
    const startedAtMs = timing?.startedAtMs;
    const durationSec = timing?.durationSec;
    const usable = valid(startedAtMs) && startedAtMs > 1e12 && valid(durationSec) && durationSec > 0;
    const wallSpanSec = usable && valid(timing.endedAtMs) ? (timing.endedAtMs - startedAtMs) / 1000 : null;
    const hasGap = wallSpanSec !== null && Math.abs(wallSpanSec - durationSec) > RECORDING_GAP_TOLERANCE_SEC;

    // The finalizer falls back to one Date.now() when a tap time was lost.
    // Several scoring rows sharing an exact millisecond are not real taps.
    const sameMsCount = new Map();
    for (const event of events) {
        const ms = tapMs(event);
        if (ms !== null && !SYSTEM_TYPES.has(String(event.type || '').toLowerCase())) {
            sameMsCount.set(ms, (sameMsCount.get(ms) || 0) + 1);
        }
    }
    const byId = new Map();
    for (const event of events) {
        if (event?.id != null) byId.set(event.id, byId.has(event.id) ? null : event);
    }

    function resolveEvent(eventId, { leadSec = TAP_LEAD_SEC, tailSec = TAP_TAIL_SEC } = {}) {
        const base = { eventVideoSec: null, earliestSec: null, latestSec: null, startSec: null, endSec: null,
            status: 'unknown', method: 'tap_offset', warnings: [], alignmentVersion: TAP_TIMING_VERSION };
        const event = byId.get(eventId);
        const ms = tapMs(event);
        if (!usable || ms === null) return base;
        if ((sameMsCount.get(ms) || 0) >= 3) return { ...base, warnings: ['missing_tap_time'] };
        const tapSec = (ms - startedAtMs) / 1000;
        if (tapSec < 0 || tapSec > durationSec) return { ...base, status: 'not_recorded' };
        const earliestSec = Math.max(0, tapSec - leadSec);
        if (hasGap) {
            return { ...base, status: 'search_window', warnings: ['recording_gap'], earliestSec, latestSec: tapSec };
        }
        return { ...base, status: 'estimated', earliestSec, latestSec: tapSec, eventVideoSec: tapSec,
            startSec: earliestSec, endSec: Math.min(durationSec, tapSec + tailSec) };
    }

    const start = events.filter(isGameStartEvent)
        .map(event => ({ event, ms: tapMs(event) }))
        .filter(row => row.ms !== null)
        .sort((a, b) => a.ms - b.ms)[0];
    const startSec = usable && start ? (start.ms - startedAtMs) / 1000 : null;
    // A gap or trim breaks the single offset: do not auto-seek to kickoff.
    const gameStartSec = !hasGap && startSec !== null && startSec >= 0 && startSec < durationSec
        ? Math.max(0, startSec - GAME_START_LEAD_SEC) : null;

    return { resolveEvent, gameStartSec };
}

/**
 * Binds stored timing to a video without storing the (possibly private)
 * video ID on the game document. Must match functions/replay-tap-timing-core.cjs.
 */
export async function replayVideoKey(videoId, cryptoProvider = globalThis.crypto) {
    if (typeof videoId !== 'string' || !videoId || !cryptoProvider?.subtle) return null;
    const bytes = await cryptoProvider.subtle.digest('SHA-256', new TextEncoder().encode(`youtube:${videoId}`));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

/** Ask the server for stream-start timing of the game's current replay. */
export async function syncReplayTiming({ teamId, gameId }, deps = {}) {
    try {
        const firebase = deps.firebase || await import('./firebase.js?v=4433197');
        const call = firebase.httpsCallable(firebase.functions, 'syncGameReplayTiming', { timeout: 15000 });
        const { data } = await call({ teamId, gameId });
        return data?.state === 'ready' && data.replayTiming ? data.replayTiming : null;
    } catch {
        return null;
    }
}
