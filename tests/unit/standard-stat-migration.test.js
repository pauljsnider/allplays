import { beforeAll, describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { commitStandardTrackerFinishData, buildFinishEventDocumentId, resetStandardTrackerData } from '../../js/track-finish.js';
import { buildFinishCompletionPlan } from '../../js/live-tracker-finish.js';
import { buildTrackerEventDocument } from '../../apps/app/src/lib/statTrackingEvent.ts';
import { standardFixtures } from '../../functions/test/standard-stat-fixtures.cjs';
import { resolveStandardStatPolicy } from '../../functions/standard-stat-visibility.cjs';
import { projectStandardEvent, projectStandardReplay } from '../../functions/standard-stat-projector.cjs';
import { buildVideoTimestampMetadata } from '../../js/live-stream-utils.js';
import { fingerprintReplayActions, isTrackedReplayScore } from '../../js/live-game-overlay-actions.js';
import { getSportPeriodLabels } from '../../js/live-sport-config.js';
import { resolveGameReplayPlaybackSource } from '../../js/game-replay-video.js';
import { Timestamp as WebTimestamp } from 'firebase/firestore';
import { normalizeOverlayEvent } from '../../js/live-game-overlay-model.js';
import { applyLiveAggregateTotals, getLiveStatsEpoch } from '../../js/live-aggregate-stats.js';
import { normalizeLiveEventScores } from '../../js/live-event-score-orientation.js';
import { loadReplayActionSource } from '../../js/replay-action-source.js';
import { playerActions } from '../../js/player-replay.js';
import { runStandardHistory, projectHistory } from '../../_migration/standard-stat-views.mjs';

const projectId = 'demo-allplays', databaseId = '(default)', runId = 'local1';
const options = { projectId, databaseId, runId };
const f = standardFixtures(), root = f.gamePath, secret = 'fixture-sentinel';
const scope = { ...f.scope, instanceId: 'i1', resetEpoch: '', generation: 'g1' };
const time = t => ({ seconds: t.seconds, nanoseconds: t.nanoseconds });
const version = snap => ({ path: snap.ref.path, createTime: time(snap.createTime), updateTime: time(snap.updateTime) });
const row = (kind, rowId, raw, v = version(f.snapshot(kind === 'game' ? root : root + '/' + kind + '/' + rowId, raw))) =>
    ({ kind, rowId, raw, version: v });
function binding(r, key = 'point', playerId = 'p1', side = 'team') {
    const { kind, rowId, version } = r, metricId = 'm-' + key.replace(/[^a-zA-Z0-9_-]/g, '-');
    const identity = { ...f.scope, instanceId: 'i1', resetEpoch: '', playerId, side, kind, rowId, metricId };
    return { key, metricId, status: 'historical-complete', identity, version,
        history: [{ identity, aliases: [key], decision: 'public' }] };
}
function evidence(rows, configVersion = null, extra = {}) {
    return { ...scope, complete: true, configVersion, ...extra,
        sources: rows.map(r => ({ version: r.version, membership: 'current',
            bindings: r.raw.statKey ? [binding(r, r.raw.statKey, r.raw.playerId, r.raw.isOpponent ? 'opponent' : 'team')] : [] })) };
}
async function input(list, game = f.game, raw = f.config) {
    const config = f.snapshot(f.configPath, raw);
    const policy = await resolveStandardStatPolicy({ ...f.scope, readDocument: p => p === root ? f.snapshot(p, game) : config });
    const rows = [row('game', 'g1', game), ...list];
    return { policy, config: policy.configVersion ? { raw, version: version(config) } : undefined, rows, manifest: evidence(rows, policy.configVersion) };
}
it('T1: rejects target mistakes before discovery, including a claimed local endpoint', async () => {
    const db = new Firestore({ projectId, host: '127.0.0.1:18231', ssl: false });
    const run = vi.spyOn(db, 'runTransaction').mockRejectedValue(new Error(secret));
    for (const mode of ['inventory', 'shadow', 'cleanup']) {
        for (const patch of [{ projectId: undefined }, { databaseId: 'else' }, { projectId: 'else' },
            { db: { projectId, databaseId, runTransaction: run, host: '127.0.0.1:18231' } }, { mode: 'apply' }]) {
            expect(await runStandardHistory({ db, ...options, mode, ...patch })).toMatchObject({ blocked: 1, code: 1 });
        }
    }
    expect(run).not.toHaveBeenCalled();
    await db.terminate();
});

it('T3: Classic, Live Finish and app retain real ordinals and typed corrections only', async () => {
    const log = [0, null, undefined, -2, 2].map((value, i) => ({
        text: 'REMOVE ' + secret, clock: '2:05', period: 'Q1', ts: 10, timestamp: 10,
        undoData: { ...f.liveEvents[0], value, ...(i === 4 ? { playerId: 'p2', isOpponent: true } : {}) }
    }));
    const classic = [], uid = 'u1';
    await commitStandardTrackerFinishData({
        ...f.scope, currentUserUid: uid, gameLog: log, expectedEpoch: '', finalHome: 3, finalAway: 1,
        doc: (_, path, id) => ({ path: path + '/' + id, id }), serverTimestamp: () => 12,
        runTransaction: (_, run) => run({ get: () => f.documents[root], set: (_, data) => classic.push(data), update() {} })
    });
    const live = buildFinishCompletionPlan({ log, requestedHome: 3, requestedAway: 1, isHome: false });
    for (const values of [classic, live.eventWrites.map(w => w.data), log.map(r => buildTrackerEventDocument(r, { uid }))]) {
        const args = await input(values.map((raw, i) => row('events', buildFinishEventDocumentId(i), raw)).reverse());
        const { views, ambiguous } = projectHistory(args);
        expect(ambiguous).toBeGreaterThan(0);
        expect([...views.keys()].filter(k => k.startsWith('plays/'))).toEqual(['plays/finish-log-000005', 'plays/finish-log-000004']);
        const r = args.rows[2], b = args.manifest.sources[2].bindings[0];
        const expected = projectStandardEvent({ ...r.raw, text: undefined }, { ...scope, complete: true,
            kind: r.kind, rowId: r.rowId, version: r.version, membership: 'current', policy: args.policy,
            bindings: new Map([['p1', new Map([['point', b]])]]) });
        expect(views.get('plays/' + r.rowId)).toEqual(expected.data);
        expect(JSON.stringify([...views])).not.toContain(secret);
        args.manifest.sources[2].correctionKind = 'undo';
        expect(projectHistory(args).views.get('plays/' + r.rowId).text).toBe('UNDO -2 pts');
        b.version = { ...b.version, path: root };
        expect(projectHistory(args).views.has('plays/' + r.rowId)).toBe(false);
    }
});

it('T4: companions restrict aliases, not participation or the other player', async () => {
    const args = await input([
        row('aggregatedStats', 'p1', { pts: 0, stats: { WR: 2 }, participated: true }),
        row('aggregatedStats', 'p2', { points: 4, stats: { PTS: 4 } }),
        row('privatePlayerStats', 'p1', { stats: { point: 5 } }),
        row('teamStats', 'team', { stats: { points: 41 } })
    ]);
    for (const [i, keys] of [[1, ['pts', 'WR']], [2, ['points', 'PTS']]]) {
        args.manifest.sources[i].bindings = keys.map(k => binding(args.rows[i], k, 'p' + i));
    }
    expect([...projectHistory(args).views]).toEqual([
        ['totals/p1', { stats: {}, participated: true, participationStatus: 'appeared' }],
        ['totals/p2', { stats: { pts: 4 } }]
    ]);
    for (const v of [null, '4', 3, {}]) {
        args.rows[2].raw.stats.PTS = v;
        expect(projectHistory(args).ambiguous).toBeGreaterThan(0);
    }
});
it('T3–4: checks epochs, nested and lone aliases, private values, notes and participation', async () => {
    for (const key of ['points', 'point', 'pt', 'pts', 'PTS', 'timeMs']) {
        for (const flat of [true, false]) {
            const totals = { [key]: 0 }, raw = { ...(flat ? totals : { stats: totals }), didNotPlay: false };
            const args = await input([row('aggregatedStats', 'p1', raw)], f.game, { columns: ['pts', 'timeMs'] });
            args.manifest.sources[1].bindings.push(binding(args.rows[1], key));
            const { views, ambiguous } = projectHistory(args);
            expect(ambiguous).toBe(0);
            expect(views.get('totals/p1')).toEqual({ participated: true, participationStatus: 'appeared', didNotPlay: false,
                ...(key === 'timeMs' && flat ? { timeMs: 0, stats: {} } : { stats: { [key === 'timeMs' ? 'timems' : 'pts']: 0 } }) });
            raw.liveStatsEpoch = 'other';
            raw.liveStatsVersion = 1;
            expect(() => projectHistory(args)).toThrow();
        }
    }
    const args = await input(['note', 'undo', 'log_remove', 'void', 'game_log'].map((type, i) =>
        row('events', 'e' + i, { type, text: secret, timestamp: 6 - i, undoData: { value: 2 } })));
    expect(projectHistory(args)).toMatchObject({ skipped: 5, ambiguous: 1, views: new Map() });
    args.manifest.sources.at(-1).membership = 'void';
    expect(projectHistory(args)).toMatchObject({ skipped: 5, ambiguous: 0, views: new Map() });
});

it('T6: requires identical approved inputs even when a reader ignores a changed field', async () => {
    for (const [kind, canonical] of [
        ['events', { timestamp: 100, text: 'clock start' }],
        ['liveEvents', { createdAt: 100, description: 'clock start' }]
    ]) {
        const raw = { type: 'clock_start', ...canonical };
        const args = await input([row(kind, 'e1', raw)]);
        expect(projectHistory(args).ambiguous).toBe(0);
        for (const change of [{ futureField: true }, { id: 'e1' }, { clock: '' }, { text: secret }]) {
            args.rows[1].raw = { ...raw, ...change };
            expect(projectHistory(args).ambiguous).toBe(1);
        }
    }
});

it('T6: distinguishes complete, capped, missing and verified empty lists', async () => {
    for (const n of [0, 199, 200, 201]) {
        const args = await input(Array.from({ length: n }, (_, i) =>
            row('events', 'e' + i, { type: 'clock_start', text: 'clock start', timestamp: 500 - i })));
        const { views, ambiguous } = projectHistory(args);
        expect(ambiguous > 0).toBe(n >= 200);
        expect(views.has('replay/finalized')).toBe(n === 199);
        if (n === 199) {
            expect(views.get('replay/finalized').ids).toEqual(args.rows.slice(1).reverse().map(r => r.rowId));
            args.rows.pop();
            expect(() => projectHistory(args)).toThrow();
        }
    }
});

it('T2–4: Finish completeness precedes omission and no unbound zero is recovered', async () => {
    const raw = { ...f.liveEvents[0], value: 0, timestamp: 1, finishId: 'f1' };
    const args = await input([row('events', buildFinishEventDocumentId(0), raw)]);
    const m = args.manifest, key = 'plays/finish-log-000001';
    expect(() => projectHistory(args)).toThrow();
    m.finish = { id: 'f1', count: 2, committed: true };
    expect(() => projectHistory(args)).toThrow();
    m.finish.count = 1;
    expect(projectHistory(args).views.has(key)).toBe(false);
    const b = m.sources[1].bindings[0];
    b.zeroProof = { version: b.version, originalValue: 0, identity: b.identity };
    expect(projectHistory(args).views.get(key).value).toBe(0);
    for (const value of ['0', null, undefined]) {
        raw.value = value;
        expect(projectHistory(args).views.has(key)).toBe(false);
    }
    m.sources[1].membership = 'obsolete';
    m.finish.count = 0;
    expect(projectHistory(args).views.size).toBe(0);
});

it('T5: editable and generated copies require independent proof and oriented scores', async () => {
    for (const key of ['summary', 'gameRecap', 'publicSummary', 'gameSummary', 'aiRecap', 'recap']) {
        const game = { type: 'game', [key]: secret, homeScore: 1, awayScore: 2, isHome: false, scoreOrientation: 'venue' };
        const args = await input([], game);
        expect(projectHistory(args)).toMatchObject({ ambiguous: 1, patch: {} });
        args.manifest.recaps = { [key]: 'personal' };
        expect(projectHistory(args)).toMatchObject({ ambiguous: 0, patch: {} });
        args.manifest.recaps[key] = 'generated';
        expect(projectHistory(args).patch).toEqual({ [key]: '2-1' });
        game.scoreOrientation = 'team-opponent';
        expect(projectHistory(args).patch).toEqual({ [key]: '1-2' });
    }
});
it('T6: matches configured replay scoring and period labels across 400 rows', async () => {
    const config = { columns: ['BUCKETS', 'PTS'], scoringColumn: 'BUCKETS',
        periods: ['First Half', { label: 'Second Half' }] };
    for (const [kind, sourceKind, collection, timeField] of [
        ['events', 'finalized', 'plays', 'timestamp'], ['liveEvents', 'live', 'live', 'createdAt']
    ]) {
        for (const statKey of ['buckets', 'pts']) {
            const rows = Array.from({ length: 100 }, (_, offset) => row(kind, 'e' + offset, {
                ...f.liveEvents[0], statKey, [kind === 'events' ? 'text' : 'description']: '2 ' + statKey, period: offset % 2 ? 'Q1' : 'First Half',
                [timeField]: 100 + (kind === 'events' ? 99 - offset : offset),
                videoTimestampCaptureActive: true, streamRelativeTimestampMs: offset
            }));
            const args = await input(rows, f.game, config);
            const { views, ambiguous } = projectHistory(args);
            expect(ambiguous).toBe(statKey === 'buckets' ? 0 : rows.length);
            const periods = getSportPeriodLabels({ game: f.game, config });
            for (const { rowId, raw } of rows) {
                const projected = views.get(collection + '/' + rowId);
                expect(projected.period).toBe(periods.includes(raw.period) ? periods[0] : 'Q1');
                const scoring = isTrackedReplayScore(raw, f.scope.teamId, config, { sourceKind });
                expect(projected.streamRelativeTimestampMs).toBe(scoring ? raw.streamRelativeTimestampMs : undefined);
                expect(projected.videoTimestampCaptureActive).toBe(scoring ? true : undefined);
            }
            // Replay fingerprints cover period and action order; compare with
            // the shared projector fed the reader-derived context.
            const replayRows = rows.map((r, i) => ({ raw: r.raw, context: {
                ...scope, complete: true, kind, rowId: r.rowId, version: r.version,
                membership: 'current', policy: args.policy, periods,
                scoringKeys: isTrackedReplayScore(r.raw, f.scope.teamId, config, { sourceKind }) ? [statKey] : [],
                bindings: new Map([['p1', new Map([[statKey, args.manifest.sources[i + 1].bindings[0]]])]])
            } }));
            expect(views.get('replay/' + sourceKind).actionRev).toBe(projectStandardReplay(replayRows,
                { ...scope, sourceKind, complete: true, game: f.game }).actionRev);
            expect(() => projectHistory({ ...args, config: { ...args.config, version: null } })).toThrow();
        }
    }
});

it('T6: requires scoring parity for canonical, renamed and historical keys on both sides', async () => {
    const cases = [
        ['Field Goals', 'field goals', false], ['3-PT', '3-pt', false],
        ['PTS', 'point', false], ['Points', 'point', false], ['Goals', 'goal', false],
        ['PTS', 'pts', true], ['Points', 'points', true], ['Goals', 'goals', true],
        ['Buckets', 'buckets', true], ['Buckets', 'assists', true]
    ];
    for (const [column, statKey, supported] of cases) {
        const config = { columns: [column, 'Assists'], scoringColumn: column };
        for (const isOpponent of [false, true]) {
            const list = Array.from({ length: 100 }, (_, offset) => {
                const scoring = statKey === column.toLowerCase();
                const capture = buildVideoTimestampMetadata({ game: { youtubeVideoId: '0123456789a',
                    liveStreamStartedAtMs: 10000 }, nowMs: 10000 + offset, isScoringEvent: scoring });
                return { text: 'stat', clock: '2:05', period: 'Q1', ts: 100 + offset,
                    undoData: { type: 'stat', playerId: 'p1', statKey, isOpponent, value: 2, ...capture } };
            });
            if (statKey === column.toLowerCase()) {
                expect(list[0].undoData).toMatchObject({ videoTimestampCaptureActive: true, streamRelativeTimestampMs: 0 });
                expect(list.at(-1).undoData.streamRelativeTimestampMs).toBe(99);
            }
            const final = buildFinishCompletionPlan({ log: list, requestedHome: 3, requestedAway: 1 });
            for (const [kind, collection, raws] of [
                ['liveEvents', 'live', list.map((r, i) => ({ ...r.undoData, description: '2 ' + statKey, createdAt: 100 + i }))],
                ['events', 'plays', final.eventWrites.map(w => w.data).reverse()]
            ]) {
                const rows = raws.map((raw, i) => row(kind, 'e' + i, raw));
                const { views, ambiguous } = projectHistory(await input(rows, f.game, config));
                // Real Finish payloads carry additional fields. Never certify a rewrite,
                // even on the opponent side where team selection would be unchanged.
                expect(ambiguous > 0, JSON.stringify({ column, statKey, kind, isOpponent }))
                    .toBe(kind === 'events' || !supported || statKey === column.toLowerCase());
                if (!supported && (!isOpponent || list[0].undoData.videoTimestampCaptureActive)) continue;
                for (const { raw, rowId } of rows) {
                    const data = views.get(collection + '/' + rowId);
                    expect(data.isOpponent).toBe(isOpponent);
                    expect(data.streamRelativeTimestampMs).toBe(raw.streamRelativeTimestampMs);
                    expect(data.videoTimestampCaptureActive).toBe(raw.videoTimestampCaptureActive);
                }
            }
        }
    }
});

it('T6: preserves verified marks, live ties, clock and offsets; stale proof cannot rebind', async () => {
    const { buildVerifiedFinalizedReplayAlignment } = await import('../../scripts/verified-finalized-replay-alignment.mjs');
    const raw = { ...f.liveEvents[0], statKey: 'pts', gameTime: '2:05', period: 'Q1', videoTimestampCaptureActive: true,
        streamRelativeTimestampMs: 0, description: 'UNDO ' + secret };
    const timestamp = Date.parse('2025-02-01T00:00:00+04:30');
    const videoId = '0123456789a', durationSec = 100;
    const game = { ...f.game, replayVideo: { status: 'ready', provider: 'youtube', videoId } };
    const args = await input([row('events', 'e1', { ...raw, timestamp }),
        ...['a', 'b'].map(k => row('liveEvents', k, { ...raw, createdAt: timestamp, gameClockMs: 4 }))], game);
    const { views } = projectHistory(args);
    expect(views.get('live/a')).toMatchObject({ gameClockMs: 4, streamRelativeTimestampMs: 0, createdAt: timestamp });
    expect(views.get('replay/live').ids).toEqual(['b', 'a']);
    const alignment = await buildVerifiedFinalizedReplayAlignment({ videoId, durationSec,
        events: [{ id: 'e1', ...views.get('plays/e1') }],
        marks: [{ id: 'e1', earliestSec: 1, latestSec: 2, verificationRef: secret }] });
    const recording = { ...alignment.recording, recordingId: 'recording', sourceRevision: 'b'.repeat(64) };
    const proof = { ...scope, ...recording, sourceKind: 'finalized', complete: true, alignment };
    args.manifest.replay = { finalized: { recording, proof } };
    expect(projectHistory(args).views.get('replay/finalized').alignment).toEqual(alignment);
    for (const change of [{ recordingId: 'r2' }, { revision: 'c'.repeat(64) }, { sourceRevision: 'd'.repeat(64) }]) {
        args.manifest.replay.finalized.recording = { ...recording, ...change };
        expect(projectHistory(args).views.get('replay/finalized').alignment).toBeNull();
    }
    args.manifest.replay.finalized.recording = recording;
    args.rows[1].raw.timestamp++;
    expect(projectHistory(args).views.get('replay/finalized').alignment).toBeNull();
});

it('T6: compares approved live times with web reader times across arrival orders', async () => {
    const t = 1750000000000;
    const iso = ms => new Date(ms).toISOString();
    for (const [clientA, clientB, precise, matches] of [
        [iso(t + 2000), iso(t + 1000), false, false],
        [iso(t + 6000), undefined, false, false],
        [iso(t + 1000), iso(t + 2000), false, false],
        [undefined, undefined, true, false],
        [t + 2000, t + 1000, false, true],
        [undefined, undefined, false, true],
        [t + 1000, t + 1000, false, true]
    ]) {
        for (let n = 0; n < 32; n++) {
            const rows = ['a', 'b'].map((id, index) => row('liveEvents', id, {
                type: index ? 'clock_start' : 'clock_pause', gameClockMs: n * 1000,
                createdAt: precise ? new Timestamp(t / 1000, 101000 + index * 1000) :
                    Timestamp.fromMillis(t + 3000 + index * 1000 + n),
                clientCreatedAt: index ? clientB : clientA
            }));
            const { views, ambiguous } = projectHistory(await input(rows));
            const times = event => {
                const { createdAtMs, serverCreatedAtMs } = normalizeOverlayEvent(event);
                return [createdAtMs, serverCreatedAtMs];
            };
            const original = rows.map(({ raw }) => times({ ...raw,
                createdAt: new WebTimestamp(raw.createdAt.seconds, raw.createdAt.nanoseconds) }));
            const staged = rows.map(({ rowId }) => times(views.get('live/' + rowId)));
            expect(staged.every((v, i) => v.every((x, j) => x === original[i][j]))).toBe(matches);
            expect(ambiguous).toBe(rows.length); // even a whole-ms Timestamp is not a number
        }
    }
});

it('T6: requires reader-equivalent score snapshots in either game orientation', async () => {
    for (const isHome of [true, false]) {
        for (const scoreOrientation of ['venue', 'team-opponent']) {
            const game = { type: 'game', isHome, scoreOrientation };
            for (const type of ['clock_sync', 'score_update', 'clock_start', 'clock_pause', 'period_change']) {
                for (const [id, fields, producer, matchesAway] of [
                    ['legacy', {}, undefined, true],
                    ['app-live-history', {}, undefined, true],
                    ['badge', { source: 'badge-score-controller' }, undefined, false],
                    ['badge', { source: 'badge-score-controller' }, 'badge-score-controller', true],
                    ['badge', { scoreOrientation: 'venue' }, undefined, true],
                    ['legacy', { awayScore: undefined }, undefined, false]
                ]) {
                    for (let n = 0; n < 10; n++) {
                        const raw = { type, description: type.replaceAll('_', ' '), createdAt: 2000, gameClockMs: 2000,
                            homeScore: n, awayScore: n + 1, ...fields };
                        const args = await input([row('liveEvents', id, raw)], game);
                        args.manifest.sources[1].producer = producer;
                        const { views, ambiguous } = projectHistory(args);
                        const scores = event => {
                            const { homeScore, awayScore } = normalizeLiveEventScores(game, { id, ...event });
                            return [homeScore, awayScore];
                        };
                        expect(scores(views.get('live/' + id)).every((v, i) => v === scores(raw)[i]))
                            .toBe(!!(isHome && raw.awayScore !== undefined || matchesAway));
                        expect(ambiguous === 0).toBe(fields.scoreOrientation === 'venue');
                    }
                }
            }
        }
    }
});

it('T6: requires the combined player reader to pair approved live and Finish copies', async () => {
    const config = { columns: ['PTS'], periods: ['First Half', 'Second Half'] };
    for (const [period, settings, matches] of [
        ['First Half', { ...config, periods: ['Q1', 'Q2'] }, false],
        ['First Half', null, false],
        ['First Half', config, true],
        ['Q1', null, true]
    ]) {
        const game = { ...f.game, id: 'g1', status: 'completed', hasRecordedReplay: true,
            ...(settings ? {} : { statTrackerConfigId: null }) };
        for (let n = 0; n < 100; n++) {
            const stat = { ...f.liveEvents[0], statKey: 'pts' };
            const clock = Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
            const finish = buildFinishCompletionPlan({
                log: [{ ts: 1000, clock, period, undoData: stat }], requestedHome: 2, requestedAway: 0
            }).eventWrites[0];
            const finalId = buildFinishEventDocumentId(0);
            const live = { ...stat, createdAt: 1000, gameClockMs: n * 1000, period };
            const args = await input([row('events', finalId, finish.data), row('liveEvents', 'tap', live)], game, settings);
            const { views, ambiguous } = projectHistory(args);
            const actions = async (liveRow, finalRow) => (await playerActions({
                teamId: 't1', game, team: {}, configs: settings ? [{ id: 'cfg', ...settings }] : [],
                playerId: 'p1', finalized: [{ ...finalRow, id: finalId }]
            }, { database: { getLiveEvents: async () => [{ ...liveRow, id: 'tap' }] },
                authorize: async () => ({ hasVideo: false }) })).map(action => action.id);
            expect(await actions(live, finish.data)).toEqual(['tap']);
            expect(await actions(views.get('live/tap'), views.get('plays/' + finalId)))
                .toEqual(matches ? ['tap'] : ['tap', finalId]);
            expect(ambiguous).toBe(2); // pairing alone cannot establish identity
        }
    }
});

it('T6: blocks dropping a historical clock used for Finish pairing', async () => {
    const raw = { type: 'clock_pause', timestamp: 1000, clock: '02:05', period: 'Q1' };
    expect(projectHistory(await input([row('events', 'legacy', raw)])).ambiguous).toBe(1);
    expect(projectHistory(await input([row('events', 'legacy', {
        type: 'clock_pause', text: 'clock pause', timestamp: 1000, period: 'Q1', gameTime: '02:05'
    })])).ambiguous).toBe(0);
});

// Run only inside a disposable, initially empty demo emulator. No database wipe.
it('T2–4: requires both SDK readers to agree on the physical reset', async () => {
    const game = { ...f.game, statTrackerConfigId: null };
    const examples = Array.from({ length: 400 }, (_, i) => {
        const nanos = 345000000 + (i % 100) * 1000;
        const resetId = i >= 200 ? { liveResetEventId: 'reset1' } : {};
        return [{ ...resetId, liveResetAt: new Timestamp(1750000000, nanos) },
            { ...resetId, liveResetAt: new WebTimestamp(1750000000, nanos) }];
    });
    let agreed = 0;
    for (const [admin, web] of examples) {
        const resetEpoch = getLiveStatsEpoch(admin);
        const shouldVerify = getLiveStatsEpoch(web) === resetEpoch;
        const args = await input([], { ...game, ...admin }, null);
        args.manifest.resetEpoch = resetEpoch;
        if (shouldVerify) {
            expect(() => projectHistory(args)).not.toThrow();
            agreed++;
        } else expect(() => projectHistory(args)).toThrow('Incomplete observation');
    }
    expect(agreed).toBe(202);
    for (const fields of [
        { liveResetAt: 'not-a-date' }, { liveResetAt: { other: 'unknown' } }, { liveResetEventId: 42 },
        { liveResetEventId: 'reset1', liveResetAt: 'not-a-date' }, { liveResetEventId: ' ' }
    ]) {
        const args = await input([], { ...game, ...fields }, null);
        args.manifest.resetEpoch = getLiveStatsEpoch(fields);
        expect(() => projectHistory(args)).toThrow('Incomplete observation');
    }
});

function requireLocalFixtureHost(host) {
    if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host ?? '') || Number(host.split(':')[1]) > 65535) {
        throw new Error('A loopback Firestore emulator is required for fixtures');
    }
}

function historicalFixture() {
    requireLocalFixtureHost(process.env.FIRESTORE_EMULATOR_HOST);
    const db = new Firestore({ projectId });
    const gameRef = db.doc(root), configRef = db.doc(f.configPath);
    const fixtureRun = 'case-' + randomUUID();
    const checkpoint = gameRef.collection('trackerPolicy').doc('d1-' + fixtureRun);
    const dest = gameRef.collection('trackerViews').doc('d1-' + fixtureRun);
    const owned = [];
    let startedShadow = false;
    const remember = (ref, result) => owned.push([ref, result.writeTime]);
    return {
        db, gameRef, configRef, checkpoint, dest,
        async create(ref, value) { remember(ref, await ref.create(value)); },
        async createBatch(entries) {
            const batch = db.batch();
            for (const [ref, value] of entries) batch.create(ref, value);
            (await batch.commit()).forEach((result, i) => remember(entries[i][0], result));
        },
        async shadow() {
            startedShadow = true;
            return runStandardHistory({ db, ...options, runId: fixtureRun, mode: 'shadow' });
        },
        async close() {
            try {
                // Shadow output belongs to this random run, under this game only.
                // Do not traverse the game or config: either may have pre-existing children.
                if (startedShadow) {
                    const collections = [checkpoint.collection('archives'),
                        ...['plays', 'live', 'totals', 'opponents', 'replay'].map(kind => dest.collection(kind))];
                    const snapshots = [await checkpoint.get(),
                        ...(await Promise.all(collections.map(ref => ref.get()))).flatMap(s => s.docs)];
                    for (const snapshot of snapshots) {
                        if (snapshot.exists) owned.push([snapshot.ref, snapshot.updateTime]);
                    }
                }
                const batch = db.batch();
                for (const [ref, lastUpdateTime] of owned) batch.delete(ref, { lastUpdateTime });
                if (owned.length) await batch.commit();
            } finally {
                await db.terminate();
            }
        }
    };
}

describe.runIf(process.env.D1_EMULATOR === '1')('isolated historical staging', () => {
    beforeAll(() => requireLocalFixtureHost(process.env.FIRESTORE_EMULATOR_HOST));
    it.each(['config', 'game', 'child'])('T1/T11: preserves prior fixtures on a %s collision and cleans its own setup', async (collision) => {
        const db = new Firestore({ projectId });
        const config = db.doc(f.configPath), game = db.doc(root), child = game.collection('events').doc('existing');
        const ownedChild = game.collection('events').doc('own');
        const prior = collision === 'config' ? [child, game, config] : collision === 'game' ? [child, game] : [child];
        const sentinels = [];
        try {
            for (const ref of prior) sentinels.push([ref, (await ref.create({ otherRun: true })).writeTime]);
            const fixture = historicalFixture();
            try {
                await expect((async () => {
                    if (collision === 'config') await fixture.create(fixture.configRef, {});
                    await fixture.create(fixture.gameRef, f.game);
                    if (collision === 'child') await fixture.createBatch([[ownedChild, {}], [child, {}]]);
                })()).rejects.toMatchObject({ code: 6 });
            } finally {
                await fixture.close();
            }
            for (const [ref, writeTime] of sentinels) {
                const stored = await ref.get();
                expect(stored.updateTime).toEqual(writeTime);
                expect(stored.data()).toEqual({ otherRun: true });
            }
            expect((await ownedChild.get()).exists).toBe(false);
            if (collision === 'child') {
                expect((await game.get()).exists).toBe(false);
                const retry = historicalFixture();
                try {
                    await retry.create(retry.gameRef, f.game);
                    await retry.createBatch([[ownedChild, {}]]);
                    expect((await ownedChild.get()).exists).toBe(true);
                } finally {
                    await retry.close();
                }
                expect((await ownedChild.get()).exists).toBe(false);
                expect((await game.get()).exists).toBe(false);
                expect((await child.get()).data()).toEqual({ otherRun: true });
            }
        } finally {
            try {
                for (const [ref, lastUpdateTime] of sentinels) await ref.delete({ lastUpdateTime });
            } finally {
                await db.terminate();
            }
        }
    }, 30000);

    it.each([
        ['fractional time', { liveResetAt: new Timestamp(1750000000, 345678000) }, false, 'incomplete'],
        ['whole time', { liveResetAt: new Timestamp(1750000000, 345000000) }, true, 'ready'],
        ['precise time with stable ID', { liveResetAt: new Timestamp(1750000000, 345678000), liveResetEventId: 'reset1' }, true, 'ready'],
        ['numeric time', { liveResetAt: 1750000000345 }, true, 'ready'],
        ['no marker', {}, true, 'ready'],
        ['unsupported reset time', { liveResetAt: 'not-a-date' }, false, 'ready'],
        ['unsupported reset ID', { liveResetEventId: 42 }, false, 'ready']
    ])('T2–4: stages serialized aggregates only with reader agreement: %s', async (_, fields, verifies, status) => {
        const { initializeTestEnvironment } = await import('@firebase/rules-unit-testing');
        const { doc, getDoc } = await import('firebase/firestore');
        const fixture = historicalFixture();
        const { gameRef, checkpoint, dest } = fixture;
        let env;
        try {
            await fixture.create(gameRef, { ...f.game, statTrackerConfigId: null, ...fields });
            const game = await gameRef.get();
            const resetEpoch = getLiveStatsEpoch(game.data());
            const aggregate = gameRef.collection('aggregatedStats').doc('p1');
            await fixture.create(aggregate, { liveStatsVersion: 1, liveStatsEpoch: resetEpoch, participated: true, stats: { pts: 2 } });
            const totals = await aggregate.get();
            const source = row('aggregatedStats', totals.id, totals.data(), version(totals));
            const manifest = evidence([row('game', game.id, game.data(), version(game)), source], null, { resetEpoch });
            const approved = binding(source, 'pts');
            approved.identity.resetEpoch = resetEpoch;
            manifest.sources[1].bindings = [approved];
            await fixture.create(gameRef.collection('trackerPolicy').doc('d1-input'), manifest);
            env = await initializeTestEnvironment({ projectId });
            await env.withSecurityRulesDisabled(async context => {
                const web = context.firestore();
                const game = (await getDoc(doc(web, root))).data();
                const aggregate = await getDoc(doc(web, totals.ref.path));
                const state = {};
                applyLiveAggregateTotals(state, [{ ...aggregate.data(), id: aggregate.id }], { epochGame: game });
                expect(state.aggregateTotalsStatus).toBe(status);
                expect(state.stats).toEqual(status === 'ready' ? { p1: { pts: 2 } } : {});
            });
            expect(await fixture.shadow()).toMatchObject(verifies ? { code: 0, verified: 1 } :
                { code: 1, verified: 0, copied: 0, blocked: 1 });
            expect((await checkpoint.get()).exists).toBe(verifies);
            expect((await dest.collection('totals').doc('p1').get()).exists).toBe(verifies);
        } finally {
            try { await env?.cleanup(); } finally { await fixture.close(); }
        }
    }, 30000);

    it.each([
        ['matching settings', 'KILLS', true, true],
        ['changed settings', 'PTS', true, false],
        ['missing settings', null, true, false],
        ['no recorded capture', 'PTS', false, true]
    ])('T6: compares recorded offsets on both replay sources with %s', async (_, scoringColumn, recorded, verifies) => {
        const fixture = historicalFixture();
        const { gameRef, configRef, checkpoint: checkpointRef, dest } = fixture;
        const game = { ...f.game, status: 'completed', hasRecordedReplay: true, youtubeVideoId: '0123456789a',
            liveStreamStartedAtMs: 10000, statTrackerConfigId: scoringColumn ? 'cfg' : null };
        const config = scoringColumn ? { columns: ['KILLS', 'PTS'], scoringColumn } : null;
        const offsets = [...Array.from({ length: 12 }, (_, i) => i), ...Array.from({ length: 11 }, (_, i) => 100 + i)];
        const log = offsets.flatMap(offset => [false, true].map(isOpponent => ({
            text: 'stat', clock: '0:05', period: 'Q1', ts: 10000 + offset,
            undoData: { type: 'stat', playerId: 'p1', statKey: 'kills', value: 1, isOpponent, gameClockMs: 5000,
                ...buildVideoTimestampMetadata({ game, nowMs: 10000 + offset, isScoringEvent: recorded }) }
        })));
        const event = ({ undoData, period, ts }, live) => {
            const { videoTimestampUnavailableReason, ...stat } = undoData;
            return { ...stat, period, ...(live ? { description: '1 kills', createdAt: ts } :
                { text: '1 kills', timestamp: ts }) };
        };
        const read = async (base, live, plays) => {
            const liveEvents = (await base.collection(live).orderBy('createdAt').get()).docs
                .map(doc => ({ ...normalizeOverlayEvent(doc.data()), id: doc.id }));
            const finalized = (await base.collection(plays).orderBy('timestamp', 'desc').get()).docs
                .map(doc => ({ ...doc.data(), id: doc.id }));
            return Promise.all(['live', 'finalized'].map(async sourceKind => {
                const source = await loadReplayActionSource({ ...f.scope, config,
                    game: { ...game, replayAlignment: { sourceKind } }, liveEvents: sourceKind === 'live' ? liveEvents : [],
                    database: { getGameEvents: async () => finalized } });
                expect(source.sourceKind).toBe(sourceKind);
                expect(source.events).toHaveLength(log.length);
                return source.events.map(e => [e.id, e.isOpponent, e.videoTimestampCaptureActive === true,
                    e.videoTimestampCaptureActive === true ? e.streamRelativeTimestampMs : null]);
            }));
        };
        try {
            if (config) await fixture.create(configRef, config);
            await fixture.create(gameRef, game);
            await fixture.createBatch([
                ...log.map((entry, i) => [gameRef.collection('liveEvents').doc('e' + i),
                    event(entry, true)]),
                ...log.map((entry, i) => [gameRef.collection('events').doc(buildFinishEventDocumentId(i)), event(entry, false)])
            ]);
            const rows = [row('game', 'g1', game, version(await gameRef.get()))];
            for (const kind of ['liveEvents', 'events']) {
                for (const doc of (await gameRef.collection(kind).get()).docs) rows.push(row(kind, doc.id, doc.data(), version(doc)));
            }
            await fixture.create(gameRef.collection('trackerPolicy').doc('d1-input'), evidence(rows, config ? version(await configRef.get()) : null));
            const original = await read(gameRef, 'liveEvents', 'events');
            if (recorded) for (const source of original) {
                for (const opponent of [false, true]) expect(source.filter(e => e[1] === opponent)
                    .map(e => e[3]).sort((a, b) => a - b)).toEqual(offsets);
            }
            const result = await fixture.shadow();
            const checkpoint = await checkpointRef.get();
            if (verifies) expect(await read(dest, 'live', 'plays')).toEqual(original);
            else for (const kind of ['live', 'plays']) expect((await dest.collection(kind).get()).empty).toBe(true);
            expect(await read(gameRef, 'liveEvents', 'events')).toEqual(original);
            expect(result).toMatchObject(verifies ? { code: 0, verified: 1 } : { code: 1, verified: 0, blocked: 1 });
            expect(checkpoint.get('phase')).toBe(verifies ? 'verified' : undefined);
        } finally {
            await fixture.close();
        }
    }, 30000);

    it.each([
        ['legacy game', {}, {}, true],
        ['matching physical marker', { standardInstanceId: 'i1' }, { instanceId: 'i1', resetId: null, resetAt: null }, true],
        ['matching reset evidence', { standardInstanceId: 'i1', liveResetEventId: 'reset', liveResetAt: 1000 },
            { instanceId: 'i1', resetId: 'reset', resetAt: 1000 }, true],
        ['different physical marker', { standardInstanceId: 'i2' }, {}, false],
        ['null physical marker', { standardInstanceId: null }, {}, false],
        ['disagreeing physical markers', { instanceId: 'i2', standardInstanceId: 'i1' }, {}, false],
        ['different Finish instance', { standardInstanceId: 'i1' }, { instanceId: 'i2' }, false],
        ['different Finish reset ID', { standardInstanceId: 'i1', liveResetEventId: 'reset', liveResetAt: 1000 },
            { instanceId: 'i1', resetId: 'other', resetAt: 1000 }, false],
        ['different Finish reset time', { standardInstanceId: 'i1', liveResetEventId: 'reset', liveResetAt: 1000 },
            { instanceId: 'i1', resetId: 'reset', resetAt: 999 }, false]
    ])('T2–4: validates historical scope for %s before staging', async (_, gameFields, finishFields, verifies) => {
        const fixture = historicalFixture();
        const { gameRef, checkpoint: checkpointRef } = fixture;
        const finish = { id: 'finish', count: 0, committed: true, ...finishFields };
        const game = { ...f.game, statTrackerConfigId: null, ...gameFields, finishManifest: finish };
        try {
            await fixture.create(gameRef, game);
            const source = row('game', 'g1', game, version(await gameRef.get()));
            const manifest = evidence([source], null, { finish, resetEpoch: game.liveResetEventId ? 'id:reset' : '' });
            await fixture.create(gameRef.collection('trackerPolicy').doc('d1-input'), manifest);
            const result = await fixture.shadow();
            const checkpoint = await checkpointRef.get();
            expect(result).toMatchObject(verifies ? { code: 0, verified: 1 } : { code: 1, verified: 0, copied: 0, blocked: 1 });
            expect(checkpoint.exists).toBe(verifies);
            expect((await checkpoint.ref.collection('archives').get()).size).toBe(verifies ? 1 : 0);
            expect((await gameRef.get()).data()).toEqual(game);
        } finally {
            await fixture.close();
        }
    }, 30000);

    it.each([
        ['preserves matching copies', 'fouls', '0:05', 345000000, ['score', 'tap'], true],
        ['preserves distinct clocks', 'fouls', '0:06', 345000000, ['score', 'tap', 'finish-log-000001'], true],
        ['blocks alias despite distinct clocks', 'foul', '0:06', 345000000, ['score', 'tap', 'finish-log-000001'], false],
        ['blocks extra producer fields even with identical playback', 'fouls', '0:05', 345000000, ['score', 'tap'], false, false, true],
        ['blocks changed combined history', 'foul', '0:05', 345000000, ['score', 'tap', 'finish-log-000001'], false],
        ['blocks changed finalized timing', 'fouls', '0:05', 345678000, ['score', 'tap'], false],
        ['preserves matching copies without configuration', 'fouls', '0:05', 345000000, ['score', 'tap'], true, true]
    ])('T6: %s on ordered Firestore readback', async (_, key, clock, nanos, ids, verifies, unconfigured, producer) => {
        const fixture = historicalFixture();
        const { gameRef, configRef, checkpoint: checkpointRef, dest } = fixture;
        const game = { ...f.game, id: 'g1', status: 'completed', hasRecordedReplay: true,
            statTrackerConfigId: unconfigured ? null : 'cfg' };
        const config = unconfigured ? undefined : { columns: ['PTS', 'Fouls'], scoringColumn: 'PTS' };
        const stat = (statKey, value) => ({ type: 'stat', playerId: 'p1', isOpponent: false, statKey, value });
        const finalId = buildFinishEventDocumentId(0);
        const finish = producer ? {
            ...buildFinishCompletionPlan({ log: [{ clock, period: 'Q1', ts: 1, text: 'synthetic', undoData: stat('fouls', 1) }],
                requestedHome: 2, requestedAway: 0, currentUserUid: 'fixture' }).eventWrites[0].data,
            timestamp: new Timestamp(10, nanos)
        } : { ...stat('fouls', 1), gameTime: clock, period: 'Q1', text: '1 fouls',
            timestamp: nanos === 345000000 ? 10345 : new Timestamp(10, nanos) };
        const readRows = async (path, kind, field, dir) =>
            (await fixture.db.collection(path + '/' + kind).orderBy(field, dir).get()).docs.map(doc => {
                const data = doc.data();
                for (const k of ['createdAt', 'timestamp']) {
                    if (data[k] instanceof Timestamp) data[k] = new WebTimestamp(data[k].seconds, data[k].nanoseconds);
                }
                return { ...data, id: doc.id };
            });
        const read = async (path, live, plays) => {
            const liveEvents = await readRows(path, live, 'createdAt', 'asc');
            const finalized = await readRows(path, plays, 'timestamp', 'desc');
            const actions = await playerActions({ ...f.scope, game, team: {}, configs: config ? [{ ...config, id: 'cfg' }] : [],
                playerId: 'p1', finalized }, { database: { getLiveEvents: async () => liveEvents },
                authorize: async () => ({ hasVideo: false }) });
            const source = await loadReplayActionSource({ ...f.scope, game: { ...game, replayAlignment: { sourceKind: 'finalized' } },
                config, liveEvents: [], database: { getGameEvents: async () => finalized } });
            return { ids: actions.map(action => action.id), times: source.events.map(event => event.createdAtMs) };
        };
        try {
            if (config) await fixture.create(configRef, config);
            await fixture.create(gameRef, game);
            const rows = [row('game', 'g1', game, version(await gameRef.get()))];
            for (const [kind, id, raw] of [
                ['events', finalId, finish],
                ['liveEvents', 'score', { ...stat('pts', 2), description: '2 pts', period: 'Q1', gameClockMs: 1000, createdAt: 50 }],
                ['liveEvents', 'tap', { ...stat(key, 1), description: '1 ' + key, period: 'Q1', gameClockMs: 5000, createdAt: 100 }]
            ]) {
                const ref = gameRef.collection(kind).doc(id);
                await fixture.create(ref, raw);
                rows.push(row(kind, id, raw, version(await ref.get())));
            }
            await fixture.create(gameRef.collection('trackerPolicy').doc('d1-input'), evidence(rows, config ? version(await configRef.get()) : null));
            const original = await read(root, 'liveEvents', 'events');
            expect(original).toEqual({ ids, times: [10000 + nanos / 1e6] });
            const result = await fixture.shadow();
            const checkpoint = await checkpointRef.get();
            const staged = await read(dest.path, 'live', 'plays');
            if (verifies) {
                expect(result).toMatchObject({ code: 0, verified: 1 });
                expect(checkpoint.get('phase')).toBe('verified');
                expect(staged).toEqual(original);
            } else {
                expect(result).toMatchObject({ code: 1, verified: 0, ambiguous: 1 });
                expect(checkpoint.exists).toBe(false);
                expect(staged).toEqual({ ids: [], times: [] });
            }
            const archived = (await checkpoint.ref.collection('archives').get()).docs
                .find(doc => doc.get('version.path') === root + '/events/' + finalId);
            expect(archived?.get('source.timestamp')).toEqual(verifies ? finish.timestamp : undefined);
            expect(await read(root, 'liveEvents', 'events')).toEqual(original);
        } finally {
            await fixture.close();
        }
    }, 30000);

    it('T1–11: committed snapshots, masked cleanup, interruptions and access parity', async () => {
        const host = process.env.FIRESTORE_EMULATOR_HOST;
        expect(host).toMatch(/^127\.0\.0\.1:\d+$/);
        const db = new Firestore({ projectId });
        const doc = path => db.doc(path);
        const cp = root + '/trackerPolicy/d1-' + runId, manifest = root + '/trackerPolicy/d1-input';
        const dest = root + '/trackerViews/d1-' + runId, event = root + '/events/e1';
        const cleanup = { mode: 'cleanup', backupId: 'backup1', fenceId: 'fence1' };
        const run = (params = {}) => runStandardHistory({ db, ...options, ...params });
        const shadow = () => run({ mode: 'shadow' });
        const read = async path => (await doc(path).get()).data();
        const raw = async (path, body) => {
            const url = 'http://' + host + '/v1/projects/demo-allplays/databases/(default)/documents/' + path;
            const res = await fetch(url + (body ? '?currentDocument.exists=false' : ''), {
                headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
                ...(body ? { method: 'PATCH', body: JSON.stringify({ fields: body }) } : {})
            });
            expect(res.ok).toBe(true);
            return (await res.json()).fields;
        };
        const { initializeTestEnvironment, assertFails } = await import('@firebase/rules-unit-testing');
        const client = await import('firebase/firestore');
        const env = await initializeTestEnvironment({ projectId });
        const transaction = db.runTransaction.bind(db);
        const intercept = fn => vi.spyOn(db, 'runTransaction').mockImplementationOnce((cb, opts) => fn(() => transaction(cb, opts)));
        const lose = async commit => { await commit(); throw new Error(secret); };
        try {
            const other = new Firestore({ projectId, databaseId: 'alternate' });
            const never = vi.spyOn(other, 'runTransaction');
            expect((await run({ db: other })).code).toBe(1);
            expect(never).not.toHaveBeenCalled();
            await other.terminate();
            const calls = vi.spyOn(db, 'runTransaction');
            expect((await run({ mode: 'cleanup' })).code).toBe(1);
            expect(calls).not.toHaveBeenCalled();
            expect(await run()).toMatchObject({ code: 0, scanned: 0, copied: 0 });
            const roles = ['coach', 'assistant', 'parent', 'parent2', 'player', 'helper', 'other', 'new', 'admin',
                'official', 'unconfirmed', 'visitor'];
            const clients = roles.map(r => (r === 'visitor' ? env.unauthenticatedContext() :
                env.authenticatedContext(r, { email_verified: r !== 'unconfirmed' })).firestore());
            for (const uid of roles) await doc('users/' + uid).create({
                isAdmin: uid === 'admin', parentTeamIds: uid.startsWith('parent') ? ['t1'] : []
            });
            await doc('teams/t1').create({ ownerId: 'coach', teamPermissions: {
                scorekeeping: { mode: 'selected', memberIds: ['assistant'] },
                videography: { mode: 'selected', memberIds: ['helper'] }
            } });
            await doc('teams/t1/players/p1').create({ userId: 'player' });
            await doc('teams/t2').create({ ownerId: 'other' });
            const wide = { integerValue: '9007199254740993' }, integral = { doubleValue: 2 };
            await raw(root, { type: { stringValue: 'game' }, wide, integral, summary: { stringValue: secret },
                recap: { stringValue: secret }, isHome: { booleanValue: false }, scoreOrientation: { stringValue: 'venue' },
                homeScore: { integerValue: '2' }, awayScore: { integerValue: '3' },
                officiatingAuthorizedUserIds: { arrayValue: { values: [{ stringValue: 'official' }] } } });
            const before = await raw(root);
            const legacy = async () => Promise.all(clients.map(c =>
                client.getDocFromServer(client.doc(c, root)).then(s => s.exists(), e => e.code)));
            const baseline = await legacy();
            expect(baseline[0]).toBe(true);
            expect(baseline.at(-1)).toBe('permission-denied');
            const precise = new Timestamp(10, 345678000);
            await doc(event).create({ type: 'clock_start', text: 'clock start', timestamp: 10345 });
            const note = root + '/events/note';
            await doc(note).create({ type: 'note', text: secret, timestamp: Timestamp.fromMillis(10345),
                createdBy: 'u1', undoData: { nested: [{ empty: [], blank: {}, key: null, timestamp: precise }] } });
            const initial = await doc(event).get();
            const refresh = async (extra = {}) => {
                const rows = [row('game', 'g1', {}, version(await doc(root).get()))];
                for (const kind of ['events', 'liveEvents', 'aggregatedStats', 'privatePlayerStats', 'teamStats', 'trackerStaff']) {
                    for (const d of (await db.collection(root + '/' + kind).get()).docs)
                        rows.push(row(kind, d.id, d.data(), version(d)));
                }
                const proof = evidence(rows, null, { recaps: { summary: 'personal', recap: 'generated' }, ...extra });
                if ((await doc(manifest).get()).exists) await doc(manifest).set(proof);
                else await doc(manifest).create(proof);
            };
            await refresh();
            for (let i = 0; i < 31; i++) await doc('teams/t1/games/skip' + i).create(
                i % 2 ? { trackingEngine: 'diamond-v2' } : { isSharedGame: true });
            const fault = transform => vi.spyOn(db, 'runTransaction').mockImplementationOnce(cb => transaction(tx => {
                const get = tx.get.bind(tx);
                vi.spyOn(tx, 'get').mockImplementationOnce(async ref => transform(await get(ref)));
                return cb(tx);
            }));
            for (const transform of [() => { throw new Error(secret); }, s => ({ docs: [], size: 0 }),
                s => ({ docs: s.docs.slice(1), size: 32 }), s => ({ docs: s.docs.reverse(), size: 32 })]) {
                fault(transform);
                expect((await run()).code).toBe(1);
            }
            const effects = [];
            vi.spyOn(db, 'runTransaction').mockImplementation(cb => transaction(tx => {
                for (const op of ['set', 'create', 'delete', 'update']) effects.push(vi.spyOn(tx, op));
                return cb(tx);
            }));
            expect(await run()).toMatchObject({ code: 0, scanned: 1, copied: 0, unconfigured: 1,
                events: 2, prose: 2, undoData: 1, recaps: 2 });
            expect(effects).toHaveLength(8);
            for (const op of effects) expect(op).not.toHaveBeenCalled();
            vi.spyOn(db, 'runTransaction').mockImplementation(transaction);
            expect(await read(cp)).toBeUndefined();
            intercept(lose);
            const error = await shadow();
            expect(error.code).toBe(1);
            expect(JSON.stringify(error)).not.toContain(secret);
            expect((await read(cp)).phase).toBe('copied');
            intercept(commit => commit()).mockImplementationOnce(cb => lose(() => transaction(cb)));
            expect((await shadow()).code).toBe(1);
            expect((await read(cp)).phase).toBe('verified');
            expect(await shadow()).toMatchObject({ code: 0, copied: 0, drift: 0, verified: 1 });
            expect(await legacy()).toEqual(baseline);
            expect(await raw(root)).toEqual(before);
            const archives = (await db.collection(cp + '/archives').get()).docs;
            const archive = archives.find(d => d.data().version.path === event);
            expect(archive.data().source).toEqual(initial.data());
            const protectedNote = archives.find(d => d.data().version.path === note);
            expect((await raw(protectedNote.ref.path)).source.mapValue.fields).toEqual(await raw(note));
            expect(await read(dest + '/plays/note')).toBeUndefined();
            expect((await raw(archive.ref.path)).source.mapValue.fields).toEqual(await raw(event));
            expect(await read(dest + '/plays/e1')).toEqual({ type: 'clock_start', text: 'clock start', timestamp: 10345 });
            // A read interruption cannot promote, prune or patch any of these records.
            for (const path of [root, manifest, cp, event, archive.ref.path, dest + '/plays/e1']) {
                const saved = version(await doc(cp).get());
                let paused = false;
                vi.spyOn(db, 'runTransaction').mockImplementationOnce(cb => transaction(tx => {
                    const get = tx.get.bind(tx);
                    vi.spyOn(tx, 'get').mockImplementation(async ref => {
                        const snap = await get(ref);
                        if (ref.path === path || snap.docs?.some(d => d.ref.path === path)) {
                            paused = true;
                            throw new Error(secret);
                        }
                        return snap;
                    });
                    return cb(tx);
                }));
                expect((await shadow()).code).toBe(1);
                expect(paused).toBe(true);
                expect(version(await doc(cp).get())).toEqual(saved);
                expect(await raw(root)).toEqual(before);
            }
            const { original, outputs, readback, phase, targets, ...state } = await read(cp);
            const receipt = cp + '/receipts/fence';
            expect((await run(cleanup)).code).toBe(1);
            for (const kind of ['backup', 'restore', 'release', 'authorization', 'fence']) {
                await doc(cp + '/receipts/' + kind).create({ ...state, kind, phase: 'cleanup', verified: true,
                    backupId: cleanup.backupId, fenceId: cleanup.fenceId, expires: Math.floor(Date.now() / 1000) + 600 });
            }
            const valid = await read(receipt);
            for (const key of ['projectId', 'databaseId', 'gameId', 'instanceId', 'generation', 'revision', 'phase',
                'backupId', 'fenceId', 'verified', 'expires']) {
                await doc(receipt).update({ [key]: key === 'expires' ? 1 : 'other' });
                expect(await run(cleanup)).toMatchObject({ code: 1, scrubbed: 0 });
                expect(await raw(root)).toEqual(before);
                await doc(receipt).set(valid);
            }
            for (const path of [cp, archive.ref.path, receipt, manifest, dest + '/plays/e1']) {
                for (const c of clients) {
                    const target = client.doc(c, path);
                    await assertFails(client.getDocFromServer(target));
                    await assertFails(client.getDocsFromServer(target.parent));
                    await assertFails(client.setDoc(target, { changed: true }));
                }
            }
            intercept(commit => commit()).mockImplementationOnce(transaction).mockImplementationOnce(cb => lose(() => transaction(cb)));
            expect((await run(cleanup)).code).toBe(1);
            expect(await raw(root)).toEqual({ ...before, recap: { stringValue: '3-2' } });
            expect(await run(cleanup)).toMatchObject({ code: 0, scrubbed: 0, drift: 0 });
            expect(await read(root + '/trackerView/current')).toBeUndefined();
            expect(version(await doc(event).get())).toEqual(version(initial));

            const foreign = root + '/trackerViews/other/plays/e1';
            await doc(foreign).create({ unchanged: true });
            await doc(root).update({ summary: 'edited' });
            expect((await run(cleanup)).code).toBe(1);
            expect((await read(root)).summary).toBe('edited');
            await doc(event).delete();
            await doc(note).delete();
            await refresh();
            expect((await shadow()).code).toBe(0);
            expect(await read(dest + '/plays/e1')).toBeUndefined();
            expect(await read(foreign)).toEqual({ unchanged: true });
            for (const value of [integral, wide]) {
                const target = root + '/events/bad';
                await raw(target, { timestamp: { integerValue: '5' }, type: { stringValue: 'clock_sync' }, other: value });
                await refresh();
                const prior = version(await doc(cp).get());
                expect((await shadow()).code).toBe(1);
                expect(version(await doc(cp).get())).toEqual(prior);
                expect((await raw(target)).other).toEqual(value);
                await doc(target).delete();
            }

            const { buildVerifiedFinalizedReplayAlignment } = await import('../../scripts/verified-finalized-replay-alignment.mjs');
            const videoId = '0123456789a', replacementId = '0123456789b';
            const mediaEvent = { type: 'clock_start', timestamp: 100, text: 'clock start' };
            const alignment = await buildVerifiedFinalizedReplayAlignment({ videoId, durationSec: 100,
                events: [{ id: 'media', ...mediaEvent }],
                marks: [{ id: 'media', earliestSec: 1, latestSec: 2, verificationRef: secret }] });
            const recording = { ...alignment.recording, recordingId: 'r1', sourceRevision: 'b'.repeat(64) };
            const replay = {};
            for (const [sourceKind, kind, raw] of [
                ['finalized', 'events', mediaEvent],
                ['live', 'liveEvents', { type: 'clock_start', createdAt: 100, description: 'clock start' }]
            ]) {
                await doc(root + '/' + kind + '/media').create(raw);
                replay[sourceKind] = { recording, proof: { ...scope, ...recording, complete: true, sourceKind,
                    alignment: { ...alignment, sourceKind } } };
            }
            const { FieldValue } = await import('firebase-admin/firestore');
            const remove = FieldValue.delete();
            const canonical = { status: 'ready', provider: 'youtube', videoId };
            const legacyVideo = id => ({ status: 'ready', publicUrl: 'https://youtu.be/' + id });
            const checkpointBefore = version(await doc(cp).get());
            const archiveCount = (await db.collection(cp + '/archives').get()).size;
            for (const [fields, selected] of [
                [{ replayVideoFallbackDisabled: true }, null],
                [{ replayVideoFallbackDisabled: remove, recordedVideo: legacyVideo(replacementId) }, replacementId],
                [{ recordedVideo: remove }, null],
                [{ replayVideo: canonical, replayStatus: 'unavailable' }, null],
                [{ replayVideo: remove, replayStatus: remove, recordedVideo: legacyVideo(replacementId),
                    videoReplay: legacyVideo(videoId) }, null],
                [{ videoReplay: remove, recordedVideo: remove, replayVideo: canonical }, videoId],
                [{ replayVideo: remove, recordedVideo: legacyVideo(videoId) }, videoId]
            ]) {
                await doc(root).update(fields);
                await refresh({ replay });
                expect(resolveGameReplayPlaybackSource(await read(root)).videoId ?? null).toBe(selected);
                const matches = selected === videoId;
                expect(await shadow()).toMatchObject({ code: matches ? 0 : 1, verified: matches ? 1 : 0 });
                for (const kind of ['finalized', 'live']) {
                    const staged = await read(dest + '/replay/' + kind);
                    if (matches) expect(staged.alignment).toEqual(replay[kind].proof.alignment);
                    else expect(staged).toBeUndefined();
                }
                if (!matches) {
                    expect(version(await doc(cp).get())).toEqual(checkpointBefore);
                    expect((await db.collection(cp + '/archives').get()).size).toBe(archiveCount);
                }
            }
            await doc(root).update({ recordedVideo: remove });
            await doc(root + '/events/media').delete();
            await doc(root + '/liveEvents/media').delete();
            await refresh();
            expect((await shadow()).code).toBe(0);

            // Compare the actual staged query order, not an ID-keyed map.
            const secondAt = 1750000000;
            const at = t => typeof t === 'number' ? t : t.seconds * 1000 + Math.floor(t.nanoseconds / 1e6);
            await doc(root).update({ replayVideo: canonical });
            for (const [z, a, matches] of [
                [new Timestamp(secondAt, 101000), new Timestamp(secondAt, 102000), false],
                [new Timestamp(secondAt, 100000), secondAt * 1000 + 1000, false],
                [new Timestamp(secondAt, 0), secondAt * 1000 + 1000, false],
                [new Timestamp(secondAt, 0), new Timestamp(secondAt, 1000000), false],
                [secondAt * 1000, secondAt * 1000 + 1, true],
                [secondAt * 1000, secondAt * 1000, true]
            ]) {
                for (const [kind, field] of [['events', 'timestamp'], ['liveEvents', 'createdAt']]) {
                    const label = kind === 'events' ? 'text' : 'description';
                    await doc(root + '/' + kind + '/z').set({ type: 'clock_start', [label]: 'clock start', [field]: z });
                    await doc(root + '/' + kind + '/a').set({ type: 'clock_pause', [label]: 'clock pause', [field]: a });
                }
                const finalized = await db.collection(root + '/events').orderBy('timestamp', 'desc').get();
                const marks = await buildVerifiedFinalizedReplayAlignment({ videoId, durationSec: 100,
                    events: finalized.docs.map(d => ({ id: d.id, type: d.get('type'), timestamp: at(d.get('timestamp')),
                        text: d.id === 'z' ? 'clock start' : 'clock pause' })),
                    marks: [{ id: 'z', earliestSec: 1, latestSec: 2, verificationRef: secret }] });
                const selectedRecording = { ...marks.recording, recordingId: 'r1', sourceRevision: 'b'.repeat(64) };
                await refresh({ replay: { finalized: { recording: selectedRecording,
                    proof: { ...scope, ...selectedRecording, sourceKind: 'finalized', complete: true, alignment: marks } } } });
                const prior = await doc(cp).get();
                expect(await shadow()).toMatchObject({ code: matches ? 0 : 1, verified: matches ? 1 : 0 });
                if (!matches) expect(version(await doc(cp).get())).toEqual(version(prior));
                else expect((await read(cp)).phase).toBe('verified');
                if (!matches) continue;
                for (const [source, projected, field, direction, replayKind] of [
                    ['events', 'plays', 'timestamp', 'desc', 'finalized'],
                    ['liveEvents', 'live', 'createdAt', 'asc', 'live']
                ]) {
                    const ids = async collection => (await db.collection(collection).orderBy(field, direction).get()).docs.map(d => d.id);
                    const expected = await ids(root + '/' + source);
                    expect(await ids(dest + '/' + projected)).toEqual(expected);
                    const replay = await read(dest + '/replay/' + replayKind);
                    const actionIds = replayKind === 'finalized' || at(z) === at(a) ? expected.reverse() : expected;
                    expect(replay.ids).toEqual(actionIds);
                    expect(replay.actionRev).toBe(await fingerprintReplayActions(actionIds.map(id => ({
                        id, type: id === 'z' ? 'clock_start' : 'clock_pause', period: '',
                        description: id === 'z' ? 'clock start' : 'clock pause',
                        createdAtMs: at(id === 'z' ? z : a), serverCreatedAtMs: at(id === 'z' ? z : a)
                    }))));
                    if (replayKind === 'finalized') expect(replay.alignment).toEqual(marks);
                }
            }
            for (const kind of ['events', 'liveEvents']) {
                for (const id of ['z', 'a']) await doc(root + '/' + kind + '/' + id).delete();
            }
            const t = 1750000000000;
            for (const [clientTimes, matches] of [
                [[new Date(t + 2000).toISOString(), new Date(t + 1000).toISOString()], false],
                [[t + 2000, t + 1000], true]
            ]) {
                for (const [i, id] of ['a', 'b'].entries()) {
                    await doc(root + '/liveEvents/' + id).set({
                        type: i ? 'clock_start' : 'clock_pause', gameClockMs: 1000,
                        description: i ? 'clock start' : 'clock pause', createdAt: t + 3000 + i * 1000, clientCreatedAt: clientTimes[i]
                    });
                }
                await refresh();
                const prior = version(await doc(cp).get());
                expect(await shadow()).toMatchObject({ code: matches ? 0 : 1, verified: matches ? 1 : 0 });
                if (matches) expect((await read(dest + '/replay/live')).ids).toEqual(['b', 'a']);
                else expect(version(await doc(cp).get())).toEqual(prior);
            }
            for (const id of ['a', 'b']) await doc(root + '/liveEvents/' + id).delete();
            await doc(root).update({ replayVideo: remove });
            await refresh();
            expect((await shadow()).code).toBe(0);


            // Physical instances, not local IDs. A delayed response must
            // neither certify a changed set nor prune its replacement.
            const second = 'teams/t2/games/g1';
            await doc(second).create({ type: 'game' });
            const secondVersion = version(await doc(second).get());
            await doc(second + '/trackerPolicy/d1-input').create(evidence([
                row('game', 'g1', {}, secondVersion)
            ], null, { teamId: 't2' }));
            await refresh();
            expect(await run()).toMatchObject({ code: 0, scanned: 2 });
            const swapped = 'teams/t2/games/g0';
            intercept(async commit => {
                const result = await commit();
                await doc(second).delete();
                await doc(swapped).create({ type: 'game' });
                return result;
            });
            expect(await run()).toMatchObject({ code: 1, drift: 1 });
            await doc(swapped).delete();
            await doc(second).create({ type: 'game' });
            expect((await run()).code).toBe(1);
            await doc(second + '/trackerPolicy/d1-input').update({ sources: [{
                version: version(await doc(second).get()), membership: 'current', bindings: []
            }] });
            expect(await shadow()).toMatchObject({ code: 0, verified: 2 });
            // The real SDK should retry a transaction conflict without counting
            // rolled-back work twice.
            let abort = true;
            vi.spyOn(db, 'runTransaction').mockImplementationOnce(cb => transaction(async tx => {
                const result = await cb(tx);
                if (abort) {
                    abort = false;
                    throw Object.assign(new Error(secret), { code: 10 });
                }
                return result;
            }));
            expect(await shadow()).toMatchObject({ code: 0, retry: 1, copied: 0 });
            const control = version(await doc(second + '/trackerPolicy/d1-' + runId).get());
            const config = doc('teams/t1/statTrackerConfigs/cfg');
            await config.create(f.config);
            await doc(root).update({ statTrackerConfigId: 'cfg' });
            const teamStats = doc(root + '/teamStats/team');
            await teamStats.create({ stats: { pts: 2 } });
            const staffRef = doc(root + '/trackerStaff/opponents');
            const approved = { o1: { pts: 2 } };
            await doc(root).update({ opponentStats: { o1: { points: 4 } } });
            await staffRef.create({ opponentStats: approved });
            async function bindMaps(removed = false) {
                await refresh({ configVersion: version(await config.get()), opponentSource: removed ? 'removed' : 'staff' });
                const m = await read(manifest);
                const game = m.sources[0];
                game.bindings.push(binding(row('game', 'g1', {}, game.version), 'points', 'o1', 'opponent'));
                if (!removed) {
                    const staff = m.sources.find(s => s.version.path === staffRef.path);
                    staff.bindings.push(binding(row('trackerStaff', 'opponents', {}, staff.version), 'pts', 'o1', 'opponent'));
                }
                await doc(manifest).set(m);
            }
            await bindMaps();
            expect((await shadow()).code).toBe(0);
            const map = dest + '/opponents/opponents';
            expect(await read(map)).toEqual(approved);
            expect((await read(root)).opponentStats).toEqual({ o1: { points: 4 } });
            for (const mutate of [
                () => teamStats.update({ stats: { pts: 3 } }),
                () => doc(root).update({ homeScore: 3 }),
                async () => { await config.update({ columns: [] }); await config.set(f.config); },
                () => staffRef.delete()
            ]) {
                intercept(async commit => { const done = await commit(); await mutate(); return done; });
                expect((await shadow()).code).toBe(1);
                expect(await read(map)).toEqual(approved);
                await bindMaps(!(await staffRef.get()).exists);
                expect((await shadow()).code).toBe(0);
            }
            expect(await read(map)).toEqual({});
            expect(version(await doc(second + '/trackerPolicy/d1-' + runId).get())).toEqual(control);
            expect(await read(staffRef.path)).toBeUndefined();
            await resetStandardTrackerData({ db, ...f.scope, expectedEpoch: '', resetEventId: 'reset-1',
                doc: (_, path, id) => doc(path + '/' + id), collection: (_, path) => db.collection(path),
                getDocs: ref => ref.get(), runTransaction: (_, cb) => transaction(cb) });
            expect((await shadow()).code).toBe(1);
            expect(await read(map)).toEqual({});
            expect(await read(foreign)).toEqual({ unchanged: true });
            const { discardProjection, discardMarker } = await import('../../functions/tracking-discard-proof.cjs');
            const reset = { resetId: 'discard-1', first: 'Q1', uid: 'u1', stamp: Timestamp.fromMillis(10345), serve: null };
            await doc(root).update(discardProjection(await read(root), reset).fields);
            await doc(root + '/liveEvents/' + reset.resetId).create(discardMarker(reset));
            await teamStats.delete();
            await refresh({ configVersion: version(await config.get()), resetEpoch: 'id:discard-1', opponentSource: 'removed' });
            expect(await shadow()).toMatchObject({ code: 1, verified: 1, blocked: 1 });
            expect(await read(dest + '/live/discard-1')).toBeUndefined();
            // The real discard marker needs rewriting. Only the synthetic fixed point may verify.
            await doc(root + '/liveEvents/' + reset.resetId).set({ type: 'reset', description: 'reset',
                homeScore: 0, awayScore: 0, scoreOrientation: 'team-opponent', gameClockMs: 0, period: 'Q1', createdAt: 10345 });
            await refresh({ configVersion: version(await config.get()), resetEpoch: 'id:discard-1', opponentSource: 'removed' });
            expect(await shadow()).toMatchObject({ code: 0, verified: 2 });
            expect(await read(dest + '/live/discard-1')).toMatchObject({ type: 'reset', createdAt: 10345 });
            // The team singleton must agree with the reset, unless the
            // versioned manifest explicitly excludes it from the current set.
            for (const [epoch, membership, code] of [
                ['id:old', 'current', 1], [null, 'current', 1],
                ['id:discard-1', 'current', 0], ['id:old', 'obsolete', 0]
            ]) {
                await teamStats.set({ stats: { pts: 2 },
                    ...(epoch ? { liveStatsVersion: 1, liveStatsEpoch: epoch } : {}) });
                await refresh({ configVersion: version(await config.get()), resetEpoch: 'id:discard-1', opponentSource: 'removed' });
                if (membership === 'obsolete') {
                    const observation = await read(manifest);
                    observation.sources.find(s => s.version.path === teamStats.path).membership = membership;
                    await doc(manifest).set(observation);
                }
                const prior = version(await doc(cp).get());
                expect(await shadow()).toMatchObject({ code, verified: code ? 1 : 2 });
                if (code) expect(version(await doc(cp).get())).toEqual(prior);
            }
            await teamStats.delete();
            await refresh({ configVersion: version(await config.get()), resetEpoch: 'id:discard-1', opponentSource: 'removed' });
            expect((await shadow()).code).toBe(0);
            const target = doc(dest + '/live/discard-1'), value = await read(target.path);
            await target.delete();
            await target.create(value);
            await doc(root).update({ summary: 'changed' });
            await refresh({ configVersion: version(await config.get()), resetEpoch: 'id:discard-1', opponentSource: 'removed' });
            const replacement = version(await target.get());
            expect((await shadow()).code).toBe(1);
            expect(version(await target.get())).toEqual(replacement);
        } finally {
            vi.restoreAllMocks();
            await env.cleanup();
            await db.terminate();
        }
    }, 120000);
});
