import { createAutomaticReplayTimeline } from './automatic-replay-start.mjs';
import { resolveHistoricalReplayAction } from './historical-replay-anchors.mjs';

/**
 * A read-only evidence audit for one authorized recording. Accepts normalized
 * snapshots; no provider calls, media downloads, link fabrication or writes.
 * Independently validated acquisition and private replay revision binding are
 * still required before an audit result may become a playable production link.
 */
export function auditReplayTimingEvidence({ timingInputs, targets = [], historicalInputs = {} } = {}) {
    const timeline = createAutomaticReplayTimeline(timingInputs);
    const kickoff = timeline.resolveGameStart();
    const rows = targets.map(target => {
        const automatic = timeline.resolveEvent(target.id);
        const candidate = resolveHistoricalReplayAction(target, {
            ...historicalInputs,
            phase: (historicalInputs.phases || []).find(phase => phase.period === target.period &&
                phase.epoch === target.epoch && phase.runId === target.runId)
        });
        return {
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
