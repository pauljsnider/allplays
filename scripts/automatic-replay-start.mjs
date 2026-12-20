import { createReplayAlignment } from '../js/replay-alignment.js';

const strongMarker = marker => marker && ['capture', 'camera_clock'].includes(marker.source) &&
    Number.isFinite(marker.wallSec) && Number.isFinite(marker.mediaSec) &&
    Number.isFinite(marker.uncertaintySec) && marker.uncertaintySec >= 0;

const unavailable = (reason) => ({ seekSec: null, status: 'unknown', reason });

/**
 * Deterministic input adapter. Capture evidence must come from the recorder or
 * a clock-only extraction, never footage marked by scoring or kickoff review.
 * The start occurrence must use the same calibrated UTC timebase, not an upload,
 * scheduled game time or Firestore server-write timestamp.
 */
export function createAutomaticReplayTimeline({ game, revision, recording, events, actions = [], epoch, initialPeriod,
    chronologyComplete = false } = {}) {
    const fail = reason => ({
        resolveGameStart: () => unavailable(reason),
        resolveEvent: () => unavailable(reason)
    });
    if (!chronologyComplete || !epoch || initialPeriod == null || !Array.isArray(events)) {
        return fail('initial_epoch_not_proven');
    }
    const epochEvents = events.filter(event => event?.epoch === epoch);
    if (!epochEvents.length || epochEvents.some(event => !Number.isSafeInteger(event.sequence) || event.sequence < 0)) {
        return fail('chronology_missing');
    }
    const rows = [...epochEvents].sort((a, b) => a.sequence - b.sequence);
    if (rows.some((row, index) => index > 0 && rows[index - 1].sequence === row.sequence)) {
        return fail('ambiguous_event_order');
    }
    const starts = rows.filter(row => row.type === 'clock_start' && row.startKind === 'initial');
    if (starts.length !== 1) return fail('initial_start_missing_or_ambiguous');
    const [start] = starts;
    if (start.period !== initialPeriod || start.gameClockMs !== 0 || typeof start.id !== 'string' || !start.id ||
        rows.some(row => row.sequence < start.sequence &&
            (row.type === 'clock_start' || row.type === 'clock_resume' ||
                (Number.isFinite(row.gameClockMs) && row.gameClockMs > 0)))) {
        return fail('not_initial_start');
    }
    if (!['tracker_capture', 'recorder_trigger'].includes(start.occurrenceSource) ||
        !Number.isFinite(start.occurredAtUtcMs) || start.occurredAtUtcMs < 1000000000000 ||
        !Number.isFinite(start.uncertaintyMs) || start.uncertaintyMs < 0) {
        return fail('start_occurrence_missing');
    }
    const segments = recording?.segments;
    if (!Array.isArray(segments) || !segments.some(segment =>
        Array.isArray(segment?.markers) && segment.markers.filter(strongMarker).length >= 2)) {
        return fail('paired_capture_evidence_missing');
    }
    const verifiedClockTypes = new Set(['clock_start', 'clock_resume', 'clock_pause', 'clock_sync', 'period_change']);
    const clockCues = rows.flatMap(row => {
        // Null markers form barriers in the shared adjacent-pair builder.
        // Row order and run identity cannot bridge an unproven correction.
        if (!verifiedClockTypes.has(row.type)) return [];
        if (!['tracker_capture', 'recorder_trigger'].includes(row.occurrenceSource) ||
            !Number.isFinite(row.occurredAtUtcMs) || row.occurredAtUtcMs < 1000000000000 ||
            !Number.isFinite(row.uncertaintyMs) || row.uncertaintyMs < 0 ||
            !Number.isFinite(row.gameClockMs) || row.gameClockMs < 0 ||
            typeof row.running !== 'boolean' || ![-1, 1].includes(row.direction) || !row.runId) return [null];
        return [{ epoch, period: row.period, runId: row.runId, wallSec: row.occurredAtUtcMs / 1000,
            clockSec: row.gameClockMs / 1000, uncertaintySec: row.uncertaintyMs / 1000,
            running: row.running, direction: row.direction }];
    });
    const second = start.occurredAtUtcMs / 1000;
    const radius = start.uncertaintyMs / 1000;
    const trustedActions = actions.filter(action => action?.epoch === epoch && action.id !== start.id).map(action => {
        const trustedOccurrence = ['tracker_capture', 'recorder_trigger'].includes(action.occurrenceSource) &&
            Number.isFinite(action.occurredAtUtcMs) && action.occurredAtUtcMs >= 1000000000000 &&
            Number.isFinite(action.uncertaintyMs) && action.uncertaintyMs >= 0;
        const trustedTap = action.tapSource === 'local_tracker' && Array.isArray(action.tapWallRange) &&
            action.tapWallRange.every(value => Number.isFinite(value) && value >= 1000000000);
        return {
            id: action.id, epoch, period: action.period, runId: action.runId,
            clockSec: Number.isFinite(action.gameClockMs) ? action.gameClockMs / 1000 : undefined,
            batchEntered: action.batchEntered === true, staleClock: action.staleClock === true,
            ...(trustedOccurrence ? { occurredWallRange: [
                (action.occurredAtUtcMs - action.uncertaintyMs) / 1000,
                (action.occurredAtUtcMs + action.uncertaintyMs) / 1000
            ] } : {}),
            ...(trustedTap ? { tapWallRange: action.tapWallRange, tapLagRangeSec: action.tapLagRangeSec } : {})
        };
    });
    const resolver = createReplayAlignment({ game, revision, recording, clockCues, events: [
        { id: start.id, isGameStart: true, occurredWallRange: [second - radius, second + radius] },
        ...trustedActions
    ] });
    return {
        resolveGameStart: () => {
            const result = resolver.resolveGameStart();
            return { ...result, reason: result.status === 'estimated' ? null : 'no_supported_precise_media_start' };
        },
        resolveEvent: resolver.resolveEvent
    };
}

export function resolveAutomaticReplayStart(inputs) {
    return createAutomaticReplayTimeline(inputs).resolveGameStart();
}
