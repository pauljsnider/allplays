import { resolveGameReplayPlaybackSource } from './game-replay-video.js?v=3';

export const REPLAY_ALIGNMENT_VERSION = 1;

const valid = Number.isFinite;
const finiteRange = value => Array.isArray(value) && value.length === 2 &&
    value.every(valid) && value[0] <= value[1];
const overlaps = (a, b) => a[0] <= b[1] && b[0] <= a[1];
const union = (a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];
const midpoint = ([a, b]) => a + (b - a) / 2;
const median = values => {
    const ordered = [...values].sort((a, b) => a - b);
    return midpoint([ordered[Math.floor((ordered.length - 1) / 2)], ordered[Math.floor(ordered.length / 2)]]);
};

function validateMediaGeometry(segments, durationSec) {
    if (!valid(durationSec) || durationSec <= 0 || !Array.isArray(segments) ||
        segments.some(s => !s || !finiteRange([s.startSec, s.endSec]) || s.startSec < 0 ||
            s.endSec <= s.startSec || s.endSec > durationSec)) return null;
    const ordered = [...segments].sort((a, b) => a.startSec - b.startSec);
    return ordered.some((s, i) => i > 0 && ordered[i - 1].endSec > s.startSec) ? null : ordered;
}

/**
 * Independently bounded recording segments. All wall values are UTC seconds.
 * Caller supplies non-scoring capture markers from the same asset revision and
 * explicitly separates verified reconnects/edits; no interpolation over gaps.
 * A YouTube live start is only a prior, not a frame timestamp.
 */
export function calibrateReplayRecording({ segments = [], broadcastStartUtcSec, durationSec } = {}) {
    const ordered = validateMediaGeometry(segments, durationSec);
    if (!ordered) return [];
    if (!ordered.length) {
        return valid(broadcastStartUtcSec) ? [{
            startSec: 0, endSec: durationSec, origin: broadcastStartUtcSec,
            error: 30, trusted: false
        }] : [];
    }
    return ordered.flatMap(({ startSec, endSec, markers = [] }) => {
        const observations = (Array.isArray(markers) ? markers : []).filter(m => m && valid(m.wallSec) && valid(m.mediaSec) &&
            m.mediaSec >= startSec && m.mediaSec <= endSec && valid(m.uncertaintySec) &&
            m.uncertaintySec >= 0 &&
            ['capture', 'camera_clock'].includes(m.source));
        if (!observations.length) return [];
        const offsets = observations.map(m => m.wallSec - m.mediaSec);
        const origin = median(offsets);
        const error = Math.max(...observations.map((m, i) => Math.abs(offsets[i] - origin) + m.uncertaintySec));
        const mediaMin = Math.min(...observations.map(m => m.mediaSec));
        const mediaMax = Math.max(...observations.map(m => m.mediaSec));
        // Sparse markers may support a search, not extrapolated narrow confidence.
        return [{ startSec, endSec, origin, error: Math.max(1, error), mediaMin, mediaMax,
            trusted: mediaMax > mediaMin && error <= 2 }];
    });
}

/**
 * Rebuild explicit, same-epoch game-clock spans. Provide normalized reliable
 * start/resume/pause/period-end/correction cues, in occurrence order. A writer's
 * createdAt is not by itself a trusted wall timestamp. No unmatched last span.
 */
export function buildReplayClockSpans(cues = []) {
    const spans = [];
    for (let i = 1; i < cues.length; i += 1) {
        const a = cues[i - 1];
        const b = cues[i];
        if (a?.period == null || a.period !== b?.period || a.epoch == null || a.epoch !== b.epoch ||
            (a.runId != null && b.runId != null && a.runId !== b.runId) ||
            ![a.clockSec, b.clockSec, a.wallSec, b.wallSec].every(valid) || a.wallSec >= b.wallSec ||
            !valid(a.uncertaintySec) || a.uncertaintySec < 0 ||
            !valid(b.uncertaintySec) || b.uncertaintySec < 0 ||
            typeof a.running !== 'boolean') continue;
        const rate = a.running ? a.direction : 0;
        if (![0, -1, 1].includes(rate) || (a.running && rate === 0)) continue;
        const predicted = a.clockSec + rate * (b.wallSec - a.wallSec);
        // A frozen or corrected clock is not a running span.
        if (Math.abs(predicted - b.clockSec) > 1 + a.uncertaintySec + b.uncertaintySec) continue;
        spans.push({ period: a.period, epoch: a.epoch, runId: a.runId,
            wallStart: a.wallSec, wallEnd: b.wallSec, clockStart: a.clockSec,
            rate, error: Math.max(1, a.uncertaintySec, b.uncertaintySec) });
    }
    return spans;
}

/**
 * Legacy fallback within one independently identified *running* span. Each
 * truncated wall minute supplies [minute - clock, minute + 60 - clock).
 * Score rows are never accepted; limiting each wall minute to one vote avoids
 * treating a page of repeated observations as independent evidence.
 */
function fitMinuteOffsets(rows, { period, epoch, runId, id, direction }) {
    if (period == null || epoch == null || runId == null || ![-1, 1].includes(direction)) return [];
    const unique = new Map();
    for (const row of rows) {
        if (row.id === id || row.scoring !== false || row.running !== true || row.period !== period ||
            row.epoch !== epoch || row.runId !== runId || !valid(row.clockSec) ||
            !Number.isInteger(row.minuteStartUtcSec) || row.minuteStartUtcSec % 60 !== 0) continue;
        const begin = row.minuteStartUtcSec - direction * row.clockSec;
        unique.set(JSON.stringify([row.minuteStartUtcSec, begin]), {
            begin, end: begin + 60, minute: row.minuteStartUtcSec
        });
    }
    const endpoints = [...unique.values()].flatMap(row => [
        { time: row.begin, minute: row.minute, delta: 1 },
        { time: row.end, minute: row.minute, delta: -1 }
    ]).sort((a, b) => a.time - b.time);
    const active = new Map();
    let best = 1;
    let windows = [];
    for (let i = 0; i < endpoints.length;) {
        const time = endpoints[i].time;
        while (i < endpoints.length && endpoints[i].time === time) {
            const { minute, delta } = endpoints[i++];
            const count = (active.get(minute) || 0) + delta;
            if (count) active.set(minute, count);
            else active.delete(minute);
        }
        if (i >= endpoints.length || active.size < 2 || active.size < best) continue;
        if (active.size > best) {
            best = active.size;
            windows = [];
        }
        windows.push([time, endpoints[i].time]);
    }
    return windows;
}

function clockWindows(event, spans, observations) {
    if (!valid(event.clockSec) || event.period == null || event.epoch == null ||
        event.staleClock === true) return { windows: [], explicit: false };
    const explicit = spans.flatMap(s => {
        if (s.period !== event.period || s.epoch !== event.epoch ||
            (event.runId != null && s.runId !== event.runId)) return [];
        if (s.rate === 0) return Math.abs(s.clockStart - event.clockSec) <= s.error ?
            [[s.wallStart - s.error, s.wallEnd + s.error]] : [];
        const wall = s.wallStart + (event.clockSec - s.clockStart) / s.rate;
        return wall >= s.wallStart && wall <= s.wallEnd ? [[wall - s.error, wall + s.error]] : [];
    });
    if (explicit.length) return { windows: explicit, explicit: true };
    return { explicit: false, windows: fitMinuteOffsets(observations, event).map(([a, b]) => [
        a + event.direction * event.clockSec, b + event.direction * event.clockSec
    ]) };
}

function eventWindow(event, spans, observations) {
    if (finiteRange(event.occurredWallRange)) {
        return { range: event.occurredWallRange, method: 'occurrence', warnings: [], canEstimate: true };
    }
    if (event.batchEntered === true) return null;
    const raw = finiteRange(event.tapWallRange) ? event.tapWallRange : null;
    const { windows, explicit } = clockWindows(event, spans, observations);
    const clock = windows.length ? windows.reduce(union) : null;
    if (!clock && !raw) return null;
    const conflict = clock && raw && !overlaps(clock, raw);
    const compatible = windows.filter(w => raw && overlaps(w, raw));
    const unique = compatible.length === 1;
    // A wide clock range includes nonunique pauses and minute-only history;
    // it cannot upgrade a precise tap to a precise physical-play estimate.
    const paired = explicit && unique && compatible[0][1] - compatible[0][0] <= 4;
    const range = compatible.length && !conflict ?
        [Math.max(raw[0], compatible.reduce(union)[0]), Math.min(raw[1], compatible.reduce(union)[1])] :
        (clock && raw ? union(clock, raw) : clock || raw);
    const bounded = finiteRange(event.tapLagRangeSec) && event.tapLagRangeSec[0] >= 0;
    const [minLag, maxLag] = bounded ? event.tapLagRangeSec : [0, 30];
    return { range: [range[0] - maxLag, range[1] - minLag],
        method: 'tap_timing', canEstimate: !!(paired && bounded && !conflict),
        warnings: [
            ...(!bounded ? ['uncalibrated_entry_lag'] : []),
            ...(conflict ? ['clock_tap_disagreement'] : []),
            ...(windows.length > 1 && !unique ? ['nonunique_clock'] : []),
            ...(event.staleClock ? ['stale_game_clock'] : [])
        ] };
}

/**
 * Read-only service for authorized callers. Pass the already permission-checked
 * game; this does not fetch or widen access to Firestore. Asset evidence must
 * match video id AND the caller's revision (including trim/replacement).
 * For playback start call with the canonical game-start eventId, not kickoff.
 */
export function createReplayAlignment({
    game, revision, recording = {}, events = [], clockCues = [], minuteObservations = []
} = {}) {
    const source = resolveGameReplayPlaybackSource(game);
    const videoId = source.state === 'playable' && source.provider === 'youtube' ? source.videoId : null;
    const bound = !!videoId && !!revision && recording.videoId === videoId && recording.revision === revision;
    const segments = bound ? calibrateReplayRecording(recording) : [];
    const spans = buildReplayClockSpans(clockCues);
    const eventById = new Map();
    for (const event of events) {
        if (event?.id != null) eventById.set(event.id, eventById.has(event.id) ? null : event);
    }

    function resolveEvent(eventId, { leadSec = 8, tailSec = 7 } = {}) {
        const base = { videoId: videoId || null, eventVideoSec: null, earliestSec: null, latestSec: null,
            startSec: null, endSec: null, status: 'unknown', method: 'none', warnings: [],
            alignmentVersion: REPLAY_ALIGNMENT_VERSION };
        const event = eventById.get(eventId);
        if (!bound || !event || !valid(leadSec) || leadSec < 0 || !valid(tailSec) || tailSec < 0) return base;

        const clip = (range, segment, status, method, warnings) => ({
            ...base, earliestSec: range[0], latestSec: range[1], status, method, warnings,
            eventVideoSec: status === 'search_window' ? null : midpoint(range),
            startSec: Math.max(segment.startSec, range[0] - leadSec),
            endSec: Math.min(segment.endSec, range[1] + tailSec)
        });
        if (finiteRange(event.confirmedMediaRange) && event.confirmedRevision === revision &&
            event.confirmedVideoId === videoId &&
            event.confirmedMediaRange[0] >= 0 && valid(recording.durationSec) &&
            event.confirmedMediaRange[1] <= recording.durationSec) {
            // The authoritative mark already lives on the media clock. Missing
            // UTC calibration does not erase otherwise valid media coverage.
            const geometry = validateMediaGeometry(
                recording.segments === undefined ? [] : recording.segments, recording.durationSec
            );
            const coverage = geometry?.length === 0 ? [{ startSec: 0, endSec: recording.durationSec }] : geometry;
            const s = coverage?.find(s => event.confirmedMediaRange[0] >= s.startSec &&
                event.confirmedMediaRange[1] <= s.endSec);
            if (s) return clip(event.confirmedMediaRange, s, 'confirmed', 'authoritative_media_mark', []);
        }
        const estimate = eventWindow(event, spans, minuteObservations);
        if (!estimate || !segments.length) return base;
        const matches = segments.flatMap(s => {
            const media = [estimate.range[0] - s.origin - s.error, estimate.range[1] - s.origin + s.error];
            return overlaps(media, [s.startSec, s.endSec]) ? [{ media, s }] : [];
        });
        if (!matches.length) {
            const complete = recording.coverageComplete === true &&
                segments.length === recording.segments?.length &&
                segments.every(s => s.trusted && s.mediaMin === s.startSec && s.mediaMax === s.endSec);
            return { ...base, status: complete && estimate.method === 'occurrence' ? 'not_recorded' : 'unknown',
                warnings: ['outside_recording_coverage'] };
        }
        if (matches.length !== 1) return { ...base, warnings: ['ambiguous_recording_segment'] };
        const [{ media, s }] = matches;
        if (media[0] < s.startSec || media[1] > s.endSec) {
            return { ...base, warnings: ['partial_recording_overlap'] };
        }
        const calibrated = s.trusted && media[0] >= s.mediaMin && media[1] <= s.mediaMax;
        const narrow = media[1] - media[0] <= 5;
        const status = calibrated && narrow && estimate.canEstimate ? 'estimated' : 'search_window';
        const warnings = [...estimate.warnings, ...(!calibrated ? ['weak_recording_calibration'] : [])];
        if (status === 'search_window') {
            // Expose a seekable range for review, not fabricated exact bounds.
            return { ...base, status, warnings, method: estimate.method,
                earliestSec: media[0], latestSec: media[1] };
        }
        return clip(media, s, status, estimate.method, warnings);
    }

    function resolveGameStart() {
        const starts = events.filter(event => event?.isGameStart === true);
        const result = resolveEvent(starts.length === 1 ? starts[0].id : null, { leadSec: 0, tailSec: 0 });
        return { ...result, seekSec: ['estimated', 'confirmed'].includes(result.status) ? result.eventVideoSec : null };
    }

    return { resolveEvent, resolveGameStart };
}
