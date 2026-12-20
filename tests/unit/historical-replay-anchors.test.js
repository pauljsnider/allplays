import { expect, it } from 'vitest';
import { auditReplayTimingEvidence, getPreflightFullReplaySeek } from '../../scripts/replay-timing-evidence-preflight.mjs';
import { resolveHistoricalReplayAction } from '../../scripts/historical-replay-anchors.mjs';

const videoId = 'PK1HyC37doc';
const revision = 'redacted-fixture';
const game = { replayVideo: { provider: 'youtube', status: 'ready', videoId } };
const recording = { videoId, revision, durationSec: 4000 };
const convert = (period, rows) => rows.map(([clockSec, mediaSec], i) => ({
    id: period + '-reference-' + i, period, epoch: 'same', runId: period, clockSec, mediaSec,
    videoId, revision, independentlyLocated: true, uncertaintySec: 10
}));
const h1 = convert('H1', [[137, 454], [295, 620], [602, 918], [1076, 1400], [1258, 1578]]);
const h2 = convert('H2', [[1306, 1966], [2250, 2908], [2583, 3245]]);
const target = (period, clockSec) => ({ id: 'holdout', epoch: 'same', period, runId: period, clockSec });
const phase = period => ({ epoch: 'same', period, runId: period, clockMode: 'elapsed',
    mediaStartSec: period === 'H1' ? 0 : 1800, mediaEndSec: period === 'H1' ? 1690 : 4000 });
const resolve = (target, anchors, overrides = {}) => resolveHistoricalReplayAction(target,
    { game, revision, recording, anchors, phase: phase(target.period), ...overrides });

it('reproduces the redacted historic basketball holdouts without giving the target away', () => {
    const targets = [['H1', 382, 702], ['H1', 1109, 1432], ['H2', 2485, 3145], ['H2', 2751, 3415]];
    const error = anchors => targets.reduce((sum, [period, clock, seen]) => {
        // A copied self-anchor must not make the error artificially zero.
        const self = { ...anchors[0], id: 'holdout', period, runId: period, clockSec: clock, mediaSec: seen };
        const result = resolve(target(period, clock), [...anchors, self]);
        expect(result.status).toBe('search_window');
        expect(result.startSec).toBeNull();
        return sum + Math.abs(Math.round(result.predictedSec) - seen);
    }, 0) / targets.length;
    expect(error([...h1, ...h2])).toBe(1);
    expect(error([h1[0], h2[0]])).toBe(3.25);
});

it('preserves the single soccer reference 19-second miss as search-only', () => {
    const r = resolve(target('H2', 2256), convert('H2', [[1272, 1885]]));
    expect(r.predictedSec).toBe(2869);
    expect(2888 - r.predictedSec).toBe(19);
    expect(r.status).toBe('search_window');
    expect(r.eventVideoSec).toBeNull();
});

it('abstains for missing half, frozen clocks, kickoff, gaps and edited revisions', () => {
    expect(resolve(target('H2', 2485), h1).reason).toBe('independent_phase_anchor_missing');
    expect(resolve({ ...target('H2', 2485), staleClock: true }, h2).reason).toBe('phase_unavailable');
    expect(resolve({ ...target('H2', 2485), isGameStart: true }, h2).reason).toBe('phase_unavailable');
    expect(resolve(target('H2', 2751), h2, { phase: { ...phase('H2'), mediaEndSec: 3400 } }).reason).toBe('outside_verified_phase_coverage');
    expect(resolve(target('H2', 2485), h2, { revision: 'edited' }).reason).toBe('asset_not_verified');
});

it('bounds the drift clamp residual, abstains on excessive drift and ignores caller certification', () => {
    const excessDrift = convert('H1', [[100, 400], [200, 506]]);
    expect(resolve(target('H1', 150), excessDrift).reason).toBe('phase_drift_excessive');
    const threePercent = convert('H1', [[100, 400], [200, 503]]).map(row => ({ ...row, uncertaintySec: 0 }));
    const bounded = resolve(target('H1', 150), threePercent);
    expect(bounded.predictedSec - bounded.earliestSec).toBe(26.5);
    const callerClaim = { validated: true, method: 'held_out_same_tracker', errorSec: 0 };
    const normal = convert('H1', [[100, 400], [200, 500]]).map(row => ({ ...row, uncertaintySec: 0 }));
    expect(resolve(target('H1', 150), normal, { calibration: callerClaim }).status).toBe('search_window');
    expect(resolve(target('H1', 150), normal, { calibration: callerClaim }).startSec).toBeNull();
});

it('produces a redacted preflight with independently held historical candidates but no playable link', () => {
    const report = auditReplayTimingEvidence({
        targets: [{ ...target('H1', 382), id: 'private-action', playerName: 'private-name' }],
        historicalInputs: { game, revision, recording, anchors: h1, phases: [phase('H1')] }
    });
    expect(report.kickoff.reason).toBe('initial_epoch_not_proven');
    expect(report.targets[0].historical.status).toBe('search_window');
    expect(report.productionPlayable).toBe(false);
    expect(JSON.stringify(report).includes('private')).toBe(false);
    expect(JSON.stringify(report).includes(videoId)).toBe(false);
});

it('only chooses the earliest safe lead-in for a supported interval no wider than 15 seconds', () => {
    expect(getPreflightFullReplaySeek(700, 715)).toBe(700);
    expect(getPreflightFullReplaySeek(700, 715.01)).toBeNull();
    expect(getPreflightFullReplaySeek(716, 715)).toBeNull();
    const report = auditReplayTimingEvidence({
        targets: [target('H1', 382)], historicalInputs: { game, revision, recording, anchors: h1, phases: [phase('H1')] },
        holdouts: [{ id: 'holdout', independentlyObserved: true, mediaRange: [711, 719] }]
    });
    expect(report.targets[0].fullReplayCheck).toBe('no_supported_lead_in');
    expect(report.targets[0].boundedClipCheck).toBe('not_tested');
    expect(report.targets[0].proposedFullReplaySeekSec).toBeNull();
});
