import { describe, expect, it } from 'vitest';
import { createAutomaticReplayTimeline, resolveAutomaticReplayStart } from '../../scripts/automatic-replay-start.mjs';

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

it('resolves a post-halftime action from its own run and rejects an unmapped stopped-clock action', () => {
    const cue = (sequence, type, period, runId, mediaSec, clock, running) => ({
        ...start, id: 'cue-' + sequence, sequence, type, period, runId, startKind: type === 'clock_start' ? 'initial' : undefined,
        occurredAtUtcMs: (base + mediaSec) * 1000, gameClockMs: clock * 1000, running, direction: 1
    });
    const timeline = createAutomaticReplayTimeline({ ...fixture,
        events: [cue(1, 'clock_start', 'H1', 'run-one', 431, 0, true),
            cue(2, 'clock_pause', 'H1', 'run-one', 481, 50, false),
            cue(3, 'period_change', 'H2', 'between', 550, 50, false),
            cue(4, 'clock_resume', 'H2', 'run-two', 561, 50, true),
            cue(5, 'clock_sync', 'H2', 'run-two', 591, 80, true)],
        actions: [
            { id: 'after', epoch, period: 'H2', runId: 'run-two', gameClockMs: 65000, tapSource: 'local_tracker',
                tapWallRange: [base + 576, base + 576], tapLagRangeSec: [4, 4] },
            { id: 'stale', epoch, period: 'H1', runId: 'run-one', gameClockMs: 50000, staleClock: true },
            { id: 'outdated', epoch: 'old', period: 'H1', gameClockMs: 1000 }
        ]
    });
    expect(timeline.resolveEvent('after')).toMatchObject({ status: 'estimated', eventVideoSec: 572 });
    expect(timeline.resolveEvent('stale').status).toBe('unknown');
    expect(timeline.resolveEvent('outdated').status).toBe('unknown');
});

it('rejects the real-shaped historical operator start that misses held-out footage by 101 seconds', () => {
    const originOne = 1797690375 - 600.855793;
    const originTwo = 1797690453 - 679.433333;
    const diagnosticOnly = 1797690518.370 - (originOne + originTwo) / 2;
    expect(Math.floor(diagnosticOnly)).toBe(744);
    // Film observed contact at ~643; it is a validation target, never an input.
    expect(Math.round(diagnosticOnly - 643)).toBe(102);
    const historical = { ...start, occurredAtUtcMs: 1797690518370, occurrenceSource: 'operator_log' };
    expect(resolveAutomaticReplayStart({ ...fixture, events: [historical] }).reason).toBe('start_occurrence_missing');
});
