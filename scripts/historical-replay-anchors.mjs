import { resolveGameReplayPlaybackSource } from '../js/game-replay-video.js';

const unavailable = (reason) => ({ status: 'unknown', eventVideoSec: null, reason });
const finite = Number.isFinite;

// Canonical rows are projected by the read-only evidence adapter, not by
// the person labeling footage. "score" denotes a positive scoring stat;
// "other_action" requires an explicitly verified non-scoring action type.
const scoringStats = new Set(['pts', 'points', 'goal', 'goals']);
const excludedTypes = new Set(['correction', 'undo', 'delete', 'duplicate']);

function matchesCanonicalSemantics(anchor, row) {
    if (!row || row.period !== anchor.period || row.epoch !== anchor.epoch ||
        row.runId !== anchor.runId || row.clockSec !== anchor.clockSec ||
        row.corrected || row.duplicate || excludedTypes.has(row.type)) return false;
    const stat = typeof row.statKey === 'string' ? row.statKey.trim().toLowerCase() : '';
    const isScore = row.type === 'stat' && scoringStats.has(stat) && finite(row.delta) && row.delta > 0;
    if (anchor.evidenceKind === 'score') return isScore;
    return anchor.evidenceKind === 'other_action' && row.type === 'stat' && !!stat &&
        !scoringStats.has(stat) && finite(row.delta) && row.delta > 0 &&
        anchor.observedAction === stat;
}

/**
 * Recover a search interval for a legacy action from independently located
 * events in the same uninterrupted phase. This is not kickoff evidence.
 * Do not use a held-out event (or an alias at the same clock) as an anchor.
 */
export function resolveHistoricalReplayAction(action, {
    game, revision, recording, anchors = [], canonicalEvents = [], phase
} = {}) {
    const source = resolveGameReplayPlaybackSource(game);
    if (source.state !== 'playable' || source.provider !== 'youtube' || !revision ||
        !recording || recording.videoId !== source.videoId || recording.revision !== revision ||
        !finite(recording.durationSec) || recording.durationSec <= 0) return unavailable('asset_not_verified');
    if (!action?.id || action.period == null || !action.epoch || !action.runId || !finite(action.clockSec) ||
        action.staleClock || action.batchEntered || action.isGameStart || !phase ||
        phase.period !== action.period || phase.epoch !== action.epoch || phase.runId !== action.runId ||
        phase.clockMode !== 'elapsed' || phase.frozen || !finite(phase.mediaStartSec) || !finite(phase.mediaEndSec) ||
        phase.mediaStartSec < 0 || phase.mediaEndSec > recording.durationSec ||
        phase.mediaStartSec >= phase.mediaEndSec) return unavailable('phase_unavailable');
    const canonicalById = new Map();
    for (const row of canonicalEvents) {
        if (!row?.id) continue;
        canonicalById.set(row.id, canonicalById.has(row.id) ? null : row);
    }
    const samples = anchors.filter(a => a?.id && a.id !== action.id && a.independentlyLocated === true &&
        matchesCanonicalSemantics(a, canonicalById.get(a.id)) &&
        a.period === action.period && a.epoch === action.epoch && a.runId === action.runId &&
        a.videoId === source.videoId && a.revision === revision &&
        finite(a.clockSec) && a.clockSec !== action.clockSec && finite(a.mediaSec) &&
        a.mediaSec >= phase.mediaStartSec && a.mediaSec <= phase.mediaEndSec &&
        finite(a.uncertaintySec) && a.uncertaintySec >= 0).sort((a, b) => a.clockSec - b.clockSec);
    if (!samples.length) return unavailable('independent_phase_anchor_missing');
    if (new Set(samples.map(a => a.id)).size !== samples.length ||
        samples.some((a, i) => i > 0 && (samples[i - 1].clockSec >= a.clockSec ||
            samples[i - 1].mediaSec >= a.mediaSec))) return unavailable('ambiguous_anchor_order');
    const right = samples.findIndex(a => a.clockSec > action.clockSec);
    const bracketed = right > 0;
    const selected = bracketed ? [samples[right - 1], samples[right]] :
        samples.length > 1 ? (right === 0 ? samples.slice(0, 2) : samples.slice(-2)) : [samples[0]];
    const [left, next] = selected;
    let offset = left.mediaSec - left.clockSec;
    let clampResidualSec = 0;
    if (next) {
        const drift = (next.mediaSec - next.clockSec - offset) / (next.clockSec - left.clockSec);
        if (Math.abs(drift) > 0.05) return unavailable('phase_drift_excessive');
        const boundedDrift = Math.max(-0.02, Math.min(0.02, drift));
        const elapsed = action.clockSec - left.clockSec;
        clampResidualSec = Math.abs((drift - boundedDrift) * elapsed);
        offset += boundedDrift * elapsed;
    }
    const predictedSec = action.clockSec + offset;
    // Historical preflight is read-only, without a trusted calibration
    // receipt. Caller-supplied confidence may not enable playback.
    const error = Math.max(1, ...selected.map(a => a.uncertaintySec)) + 25 + clampResidualSec;
    const earliestSec = predictedSec - error;
    const latestSec = predictedSec + error;
    if (earliestSec < phase.mediaStartSec || latestSec > phase.mediaEndSec) {
        return unavailable('outside_verified_phase_coverage');
    }
    const status = 'search_window';
    return {
        status, predictedSec, earliestSec, latestSec,
        eventVideoSec: null,
        method: bracketed ? 'phase_interpolation' : next ? 'phase_extrapolation' : 'single_phase_anchor',
        // Search results are not playable/bounded action links.
        startSec: null,
        endSec: null
    };
}
