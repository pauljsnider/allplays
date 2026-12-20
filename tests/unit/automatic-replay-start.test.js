import { describe, expect, it } from 'vitest';
import { resolveAutomaticReplayStart } from '../../scripts/automatic-replay-start.mjs';

const epoch = 'current';
const base = 1797700000;
const id = 'PK1HyC37doc';
const revision = 'fixture-revision';
const marker = (mediaSec) => ({ source: 'capture', mediaSec, wallSec: base + mediaSec, uncertaintySec: 0.4 });
const start = { id: 'first-start', epoch, sequence: 1, type: 'clock_start', startKind: 'initial',
    period: 'H1', gameClockMs: 0, occurredAtUtcMs: (base + 431) * 1000,
    occurrenceSource: 'tracker_capture', uncertaintyMs: 250 };
const resume = { ...start, id: 'resume-after-pause', sequence: 4, startKind: 'resume', gameClockMs: 10000 };
const fixture = { epoch, revision, initialPeriod: 'H1', chronologyComplete: true,
    game: { replayVideo: { provider: 'youtube', status: 'ready', videoId: id, publicUrl: `https://www.youtube.com/watch?v=${id}` } },
    events: [resume, { ...start, id: 'superseded', epoch: 'old' }, start],
    recording: { videoId: id, revision, durationSec: 900,
        segments: [{ startSec: 0, endSec: 900, markers: [marker(100), marker(650)] }] } };

describe('automatic first-start replay evidence adapter', () => {
    it('resolves calibrated raw initial occurrence independently of any scoring or reviewed kickoff frame', () => {
        expect(resolveAutomaticReplayStart(fixture)).toMatchObject({
            status: 'estimated', seekSec: 431, earliestSec: 429.75, latestSec: 432.25
        });
    });

    it('abstains for resume-only, stale epoch or evidence of earlier game progress', () => {
        expect(resolveAutomaticReplayStart({ ...fixture, events: [resume] }).seekSec).toBeNull();
        expect(resolveAutomaticReplayStart({ ...fixture, epoch: 'missing' }).seekSec).toBeNull();
        expect(resolveAutomaticReplayStart({ ...fixture, events: [
            { ...resume, sequence: 0, type: 'clock_sync' }, ...fixture.events
        ] }).reason).toBe('not_initial_start');
    });

    it('does not treat Firestore delivery or date guesses as occurrence', () => {
        const deliveryOnly = { ...start, occurrenceSource: 'firestore_delivery', createdAt: start.occurredAtUtcMs };
        expect(resolveAutomaticReplayStart({ ...fixture, events: [deliveryOnly] }).reason).toBe('start_occurrence_missing');
        expect(resolveAutomaticReplayStart({ ...fixture, chronologyComplete: false }).seekSec).toBeNull();
    });

    it('does not extrapolate precise timing beyond independent capture samples', () => {
        expect(resolveAutomaticReplayStart({ ...fixture, recording: { ...fixture.recording,
            segments: [{ startSec: 0, endSec: 900, markers: [marker(500), marker(650)] }]
        } })).toMatchObject({ status: 'search_window', seekSec: null });
    });
});
