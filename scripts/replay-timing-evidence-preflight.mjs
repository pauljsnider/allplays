import { createAutomaticReplayTimeline } from './automatic-replay-start.mjs';
import { resolveHistoricalReplayAction } from './historical-replay-anchors.mjs';

export function getPreflightFullReplaySeek(earliestSec, latestSec) {
    return Number.isFinite(earliestSec) && Number.isFinite(latestSec) && earliestSec >= 0 &&
        earliestSec <= latestSec && latestSec - earliestSec <= 15 ? earliestSec : null;
}

/**
 * A read-only evidence audit for one authorized recording. Accepts normalized
 * snapshots; no provider calls, media downloads, link fabrication or writes.
 * Independently validated acquisition and private replay revision binding are
 * still required before an audit result may become a playable production link.
 */
export function auditReplayTimingEvidence({ timingInputs, targets = [], historicalInputs = {}, holdouts = [] } = {}) {
    const timeline = createAutomaticReplayTimeline(timingInputs);
    const kickoff = timeline.resolveGameStart();
    const rows = targets.map(target => {
        const automatic = timeline.resolveEvent(target.id);
        const candidate = resolveHistoricalReplayAction(target, {
            ...historicalInputs,
            phase: (historicalInputs.phases || []).find(phase => phase.period === target.period &&
                phase.epoch === target.epoch && phase.runId === target.runId)
        });
        const holdout = holdouts.find(item => item.id === target.id && item.independentlyObserved === true);
        const given = holdout?.mediaRange;
        const seek = getPreflightFullReplaySeek(candidate.earliestSec, candidate.latestSec);
        let fullReplayCheck = seek === null ? 'no_supported_lead_in' : 'not_tested';
        if (Array.isArray(given) && given.length === 2 && given.every(Number.isFinite) &&
            given[0] >= 0 && given[0] <= given[1] && Number.isFinite(seek)) {
            const earliestDelay = given[0] - seek;
            const latestDelay = given[1] - seek;
            if (latestDelay < 0) fullReplayCheck = 'seek_after_action';
            else if (earliestDelay > 15) fullReplayCheck = 'seek_over_15_seconds_early';
            else if (earliestDelay >= 0 && latestDelay <= 15) fullReplayCheck = 'within_15_seconds_before_action';
            else fullReplayCheck = 'uncertainty_crosses_tolerance';
        }
        return {
            fullReplayCheck, proposedFullReplaySeekSec: seek, boundedClipCheck: 'not_tested',
            // Omit original row IDs, player data, video IDs, and URLs.
            period: target.period, clockSec: target.clockSec,
            automatic: { status: automatic.status, reason: automatic.reason || null },
            historical: {
                status: candidate.status, reason: candidate.reason || null,
                predictedSec: candidate.predictedSec ?? null,
                earliestSec: candidate.earliestSec ?? null, latestSec: candidate.latestSec ?? null
            }
        };
    });
    return {
        kickoff: { status: kickoff.status, reason: kickoff.reason || null,
            predictedSec: kickoff.seekSec ?? null, earliestSec: kickoff.earliestSec ?? null, latestSec: kickoff.latestSec ?? null },
        targets: rows, productionPlayable: false,
        nextGate: 'independent_acquisition_and_authorized_replay_revision_binding_required'
    };
}
