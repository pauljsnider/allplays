import { resolveGameReplayPlaybackSource } from '../js/game-replay-video.js';

const unavailable = (reason) => ({ status: 'unknown', eventVideoSec: null, reason });
const finite = Number.isFinite;

/**
 * Recover a search interval for a legacy action from independently located
 * events in the same uninterrupted phase. This is not kickoff evidence.
 * Do not use a held-out event (or an alias at the same clock) as an anchor.
 */
export function resolveHistoricalReplayAction(action, {
    game, revision, recording, anchors = [], phase,
    calibration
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
    const samples = anchors.filter(a => a?.id && a.id !== action.id && a.independentlyLocated === true &&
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
    if (next) {
        const drift = (next.mediaSec - next.clockSec - offset) / (next.clockSec - left.clockSec);
        if (Math.abs(drift) > 0.05) return unavailable('phase_drift_excessive');
        offset += Math.max(-0.02, Math.min(0.02, drift)) * (action.clockSec - left.clockSec);
    }
    const predictedSec = action.clockSec + offset;
    const verifiedCalibration = calibration?.validated === true && calibration.method === 'held_out_same_tracker' &&
        finite(calibration.errorSec) && calibration.errorSec >= 0;
    const modelError = verifiedCalibration ? calibration.errorSec : 25;
    const error = Math.max(1, ...selected.map(a => a.uncertaintySec)) + modelError;
    const earliestSec = predictedSec - error;
    const latestSec = predictedSec + error;
    if (earliestSec < phase.mediaStartSec || latestSec > phase.mediaEndSec) {
        return unavailable('outside_verified_phase_coverage');
    }
    const status = bracketed && verifiedCalibration && latestSec - earliestSec <= 5 ? 'estimated' : 'search_window';
    return {
        status, predictedSec, earliestSec, latestSec,
        eventVideoSec: status === 'estimated' ? predictedSec : null,
        method: bracketed ? 'phase_interpolation' : next ? 'phase_extrapolation' : 'single_phase_anchor',
        // Search results are not playable/bounded action links.
        startSec: status === 'estimated' ? Math.max(phase.mediaStartSec, earliestSec - 8) : null,
        endSec: status === 'estimated' ? Math.min(phase.mediaEndSec, latestSec + 7) : null
    };
}
