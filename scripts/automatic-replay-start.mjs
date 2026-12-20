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
export function resolveAutomaticReplayStart({ game, revision, recording, events, epoch, initialPeriod,
    chronologyComplete = false } = {}) {
    if (!chronologyComplete || !epoch || initialPeriod == null || !Array.isArray(events)) {
        return unavailable('initial_epoch_not_proven');
    }
    const epochEvents = events.filter(event => event?.epoch === epoch);
    if (!epochEvents.length || epochEvents.some(event => !Number.isSafeInteger(event.sequence) || event.sequence < 0)) {
        return unavailable('chronology_missing');
    }
    const rows = [...epochEvents].sort((a, b) => a.sequence - b.sequence);
    if (rows.some((row, index) => index > 0 && rows[index - 1].sequence === row.sequence)) {
        return unavailable('ambiguous_event_order');
    }
    const starts = rows.filter(row => row.type === 'clock_start' && row.startKind === 'initial');
    if (starts.length !== 1) return unavailable('initial_start_missing_or_ambiguous');
    const [start] = starts;
    if (start.period !== initialPeriod || start.gameClockMs !== 0 || typeof start.id !== 'string' || !start.id ||
        rows.some(row => row.sequence < start.sequence &&
            (row.type === 'clock_start' || row.type === 'clock_resume' ||
                (Number.isFinite(row.gameClockMs) && row.gameClockMs > 0)))) {
        return unavailable('not_initial_start');
    }
    if (!['tracker_capture', 'recorder_trigger'].includes(start.occurrenceSource) ||
        !Number.isFinite(start.occurredAtUtcMs) || start.occurredAtUtcMs < 1000000000000 ||
        !Number.isFinite(start.uncertaintyMs) || start.uncertaintyMs < 0) {
        return unavailable('start_occurrence_missing');
    }
    const segments = recording?.segments;
    if (!Array.isArray(segments) || !segments.some(segment =>
        Array.isArray(segment?.markers) && segment.markers.filter(strongMarker).length >= 2)) {
        return unavailable('paired_capture_evidence_missing');
    }
    const second = start.occurredAtUtcMs / 1000;
    const radius = start.uncertaintyMs / 1000;
    const resolver = createReplayAlignment({ game, revision, recording, events: [{
        id: start.id, isGameStart: true, occurredWallRange: [second - radius, second + radius]
    }] });
    const result = resolver.resolveGameStart();
    return { ...result, reason: result.status === 'estimated' ? null : 'no_supported_precise_media_start' };
}
