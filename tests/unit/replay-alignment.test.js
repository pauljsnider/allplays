import { describe, expect, it } from 'vitest';
import { buildReplayClockSpans, createReplayAlignment } from '../../js/replay-alignment.js';

const videoId = 'abcdefghijk';
const revision = 'test-v1';
const game = { replayVideo: { provider: 'youtube', status: 'ready', videoId } };
const segment = (startSec, endSec, origin) => ({
    startSec, endSec, markers: [startSec, endSec].map(mediaSec => ({
        source: 'capture', mediaSec, wallSec: origin + mediaSec, uncertaintySec: 0.5
    }))
});
const recording = { videoId, revision, durationSec: 600, coverageComplete: true, segments: [segment(0, 600, 1000)] };
const cue = (wallSec, clockSec, running, period = 1) =>
    ({ wallSec, clockSec, running, period, epoch: 'first', uncertaintySec: 0.5, direction: 1 });
const baseEvent = { id: 'play', period: 1, epoch: 'first', clockSec: 117 };
const make = (options = {}) => createReplayAlignment({ game, revision, recording, ...options });

describe('deterministic replay alignment', () => {
    it('seeks the actual game-start event without clip pre-roll or schedule inference', () => {
        const service = make({ events: [{ id: 'kickoff', isGameStart: true, occurredWallRange: [1120, 1120] }] });
        expect(service.resolveGameStart()).toMatchObject({ status: 'estimated', seekSec: 120 });
        expect(make().resolveGameStart().seekSec).toBeNull();
    });

    it('fits the same tap pair before applying the seven-second lag once', () => {
        const service = make({
            clockCues: [cue(1100, 100, true), cue(1130, 130, false)],
            events: [{ ...baseEvent, tapWallRange: [1117, 1117], tapLagRangeSec: [7, 7] }]
        });
        expect(service.resolveEvent('play')).toMatchObject({
            status: 'estimated', eventVideoSec: 110, earliestSec: 109, latestSec: 111, startSec: 101, endSec: 118
        });
    });

    it('does not interpolate through a 3:27 halftime', () => {
        const service = make({
            clockCues: [cue(1050, 0, true), cue(1100, 50, false), cue(1307, 50, true, 2), cue(1350, 93, false, 2)],
            events: [{ ...baseEvent, period: 2, clockSec: 60, tapWallRange: [1317, 1317], tapLagRangeSec: [0, 0] }]
        });
        expect(service.resolveEvent('play')).toMatchObject({ status: 'estimated', eventVideoSec: 317 });
    });

    it('does not invert a frozen running clock and declines a batch tap', () => {
        expect(buildReplayClockSpans([cue(1050, 84, true), cue(1350, 84, true)])).toEqual([]);
        const service = make({ events: [{ ...baseEvent, batchEntered: true, tapWallRange: [1100, 1100] }] });
        expect(service.resolveEvent('play').status).toBe('unknown');
    });

    it('uses a trusted occurrence across a new UTC day without wall clock wrap', () => {
        const midnight = 1797724800;
        const service = make({
            recording: { ...recording, segments: [segment(0, 600, midnight - 60)] },
            events: [{ ...baseEvent, occurredWallRange: [midnight + 5, midnight + 5] }]
        });
        expect(service.resolveEvent('play')).toMatchObject({ status: 'estimated', eventVideoSec: 65 });
    });

    it('distinguishes adjoining team and opponent plays by canonical ID', () => {
        const service = make({ events: [
            { id: 'team', occurredWallRange: [1110, 1110] },
            { id: 'opponent', occurredWallRange: [1113, 1113] }
        ] });
        expect(service.resolveEvent('team').eventVideoSec).toBe(110);
        expect(service.resolveEvent('opponent').eventVideoSec).toBe(113);
    });

    it('keeps stopped-clock-only evidence a review range', () => {
        const service = make({
            clockCues: [cue(1100, 117, false), cue(1120, 117, true)],
            events: [{ ...baseEvent, tapLagRangeSec: [0, 0] }]
        });
        expect(service.resolveEvent('play')).toMatchObject({ status: 'search_window', eventVideoSec: null, startSec: null });
    });

    it('does not fit to scoring rows or classify legacy minute overlap as exact', () => {
        const context = { period: 1, epoch: 'first', runId: 'one', direction: 1 };
        const event = { ...context, ...baseEvent, clockSec: 50, tapLagRangeSec: [0, 7] };
        const observe = (id, clockSec, minuteStartUtcSec, scoring = false) =>
            ({ ...context, id, clockSec, minuteStartUtcSec, scoring, running: true });
        const evidence = [observe('a', 24, 1080), observe('b', 78, 1140)];
        const first = make({ events: [event], minuteObservations: evidence }).resolveEvent('play');
        const second = make({ events: [event], minuteObservations: [
            ...evidence, observe('opponent-score', 400, 1140, true), observe('play', 501, 1200)
        ] }).resolveEvent('play');
        expect(second).toEqual(first);
        expect(first).toMatchObject({ status: 'search_window', earliestSec: 104, latestSec: 167 });
    });

    it('preserves ambiguity when raw tap and running clock disagree', () => {
        const service = make({
            clockCues: [cue(1100, 100, true), cue(1130, 130, false)],
            events: [{ ...baseEvent, tapWallRange: [1160, 1160], tapLagRangeSec: [0, 0] }]
        });
        expect(service.resolveEvent('play')).toMatchObject({
            status: 'search_window', warnings: ['clock_tap_disagreement'], eventVideoSec: null
        });
    });

    it('never clamps an unrecorded play to the start of a partial recording', () => {
        const rec = { ...recording, segments: [segment(0, 600, 1200)] };
        const service = make({ recording: rec, events: [{ ...baseEvent, occurredWallRange: [1050, 1050] }] });
        expect(service.resolveEvent('play')).toMatchObject({ status: 'not_recorded', startSec: null });
        expect(make({ recording: { ...rec, coverageComplete: false },
            events: [{ ...baseEvent, occurredWallRange: [1050, 1050] }] }).resolveEvent('play').status).toBe('unknown');
    });

    it('respects omitted wall time at a known recording gap and clips only the padding', () => {
        const service = make({ recording: { ...recording, segments: [segment(0, 200, 1000), segment(200, 600, 1040)] },
            events: [{ id: 'gap', occurredWallRange: [1220, 1220] }, { id: 'after', occurredWallRange: [1244, 1244] }] });
        expect(service.resolveEvent('gap').status).toBe('not_recorded');
        expect(service.resolveEvent('after')).toMatchObject({ status: 'estimated', eventVideoSec: 204, startSec: 200 });
    });

    it('uses live metadata only as a prior and rejects stale or blocked assets', () => {
        const events = [{ ...baseEvent, occurredWallRange: [1150, 1150] }];
        const prior = { videoId, revision, durationSec: 600, broadcastStartUtcSec: 1000 };
        expect(make({ events, recording: prior }).resolveEvent('play').status).toBe('search_window');
        expect(make({ events, recording: { ...recording, revision: 'previous' } }).resolveEvent('play').status).toBe('unknown');
        expect(make({ events, game: { ...game, replayVideoFallbackDisabled: true } }).resolveEvent('play').videoId).toBeNull();
    });

    it('refuses drifting camera markers as precise evidence', () => {
        const drift = segment(0, 600, 1000);
        drift.markers[1].wallSec += 8;
        const service = make({ recording: { ...recording, segments: [drift] },
            events: [{ ...baseEvent, occurredWallRange: [1150, 1150] }] });
        expect(service.resolveEvent('play')).toMatchObject({ status: 'search_window',
            warnings: ['weak_recording_calibration'] });
    });

    it('accepts a confirmed media mark in declared geometry even without UTC markers', () => {
        const events = [{ ...baseEvent, confirmedMediaRange: [61, 62], confirmedRevision: revision, confirmedVideoId: videoId }];
        const service = make({ events, recording: { ...recording, segments: [{ startSec: 60, endSec: 120 }] } });
        expect(service.resolveEvent('play')).toMatchObject({ status: 'confirmed', startSec: 60, endSec: 69 });
    });

    it('does not confirm a mark across malformed, overlapping, or uncovered media geometry', () => {
        const events = [{ ...baseEvent, confirmedMediaRange: [61, 62], confirmedRevision: revision, confirmedVideoId: videoId }];
        for (const segments of [
            [null],
            [{ startSec: 0, endSec: 63 }, { startSec: 60, endSec: 120 }],
            [{ startSec: 0, endSec: 61.5 }, { startSec: 62, endSec: 120 }]
        ]) {
            expect(make({ events, recording: { ...recording, segments } }).resolveEvent('play').status).toBe('unknown');
        }
    });

    it('does not interpolate between distinct explicit run IDs', () => {
        expect(buildReplayClockSpans([
            { ...cue(1100, 100, true), runId: 'before' },
            { ...cue(1130, 130, true), runId: 'after' }
        ])).toEqual([]);
    });

    it('accepts a separately confirmed mark only for the matching replay identity', () => {
        const event = { ...baseEvent, confirmedMediaRange: [61, 62], confirmedRevision: revision, confirmedVideoId: videoId };
        expect(make({ events: [event] }).resolveEvent('play')).toMatchObject({ status: 'confirmed', startSec: 53, endSec: 69 });
        expect(make({ events: [{ ...event, confirmedVideoId: 'zzzzzzzzzzz' }] }).resolveEvent('play').status).toBe('unknown');
        expect(make({ events: [event, event] }).resolveEvent('play').status).toBe('unknown');
    });
});
