import { buildCompletedGamePlayerStatsPayload, buildCompletedGameTeamStatsPayload, resolvePostGameStatFields, resolvePostGameTeamStatFields } from "../../js/post-game-stat-editor.js";
import { getDefaultStatConfigForSport } from "../../js/stat-config-presets.js";
import { buildTrackStatsheetApplyPlan } from '../../js/track-statsheet-apply.js';
import { buildAggregatedStatsWrites, commitStandardTrackerFinishData } from '../../js/track-finish.js';
import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createLiveStatsReplacementBatch, persistLiveAggregateSnapshot } from '../../js/live-aggregate-persistence.js';
import { readLiveStatsForWrite, applyLiveAggregateTotals } from '../../js/live-aggregate-stats.js';
import { dbWriter, storeFixture } from '../fixtures/completed-game-writer.js';

it('statsheet replacement establishes a new epoch, rejects old live finish and reopens public/private totals', async () => {
    const f = storeFixture();
    const batch = createLiveStatsReplacementBatch({ ...f, expectedEpoch: 'time:1000', resetEventId: 'import', resetAt: 2000 });
    batch.set(f.publicRef, { stats: { pts: 12 } });
    batch.set(f.privateRef, { stats: { effort: 7 } });
    batch.update(f.gameRef, { status: 'completed' });
    await batch.commit();
    const game = f.rows.get(f.gameRef.path);
    expect(readLiveStatsForWrite(f.rows.get(f.publicRef.path), game)).toEqual({ pts: 12 });
    expect(readLiveStatsForWrite(f.rows.get(f.privateRef.path), game)).toEqual({ effort: 7 });
    const viewer = { game, stats: {} };
    applyLiveAggregateTotals(viewer, [{ id: 'p', ...f.rows.get(f.publicRef.path) }]);
    expect(viewer.stats).toEqual({ p: { pts: 12 } });
    await expect(persistLiveAggregateSnapshot({ ...f, statsRef: f.publicRef, expectedEpoch: 'time:1000', payload: { stats: { pts: 2 } } })).rejects.toThrow('reset changed');
    expect(f.rows.get(f.publicRef.path).stats).toEqual({ pts: 12 });
});

it('a reset while a statsheet waits rejects the entire replacement without cleanup writes', async () => {
    const f = storeFixture(); f.rows.set(f.publicRef.path, { stats: { pts: 99 } });
    const batch = createLiveStatsReplacementBatch({ ...f, expectedEpoch: 'time:1000', resetEventId: 'import' });
    batch.delete(f.publicRef); batch.update(f.gameRef, { status: 'completed' });
    f.rows.set(f.gameRef.path, { liveResetEventId: 'other' });
    await expect(batch.commit()).rejects.toThrow('reset changed');
    expect(f.rows.get(f.publicRef.path).stats.pts).toBe(99);
    expect(f.rows.get(f.gameRef.path).status).toBeUndefined();
});

it('live finish certifies private totals separately and can reopen them in Beta', async () => {
    const f = storeFixture();
    await persistLiveAggregateSnapshot({ ...f, statsRef: f.publicRef, expectedEpoch: 'time:1000',
        payload: { stats: { pts: 12 } }, privatePayload: { stats: { effort: 7 } } });
    const game = f.rows.get(f.gameRef.path);
    expect(readLiveStatsForWrite(f.rows.get(f.privateRef.path), game)).toEqual({ effort: 7 });
    expect(f.rows.get(f.publicRef.path).stats).toEqual({ pts: 12 });
});

it('does not silently overwrite ambiguous private history during a delayed live sync', async () => {
    const f = storeFixture(); f.rows.set(f.privateRef.path, { stats: { effort: 17 } });
    await expect(persistLiveAggregateSnapshot({ ...f, statsRef: f.publicRef, expectedEpoch: 'time:1000',
        payload: { stats: { pts: 12 } }, privatePayload: { stats: { effort: 0 } } })).rejects.toThrow('unknown reset epoch');
    expect(f.rows.has(f.publicRef.path)).toBe(false);
    expect(f.rows.get(f.privateRef.path).stats.effort).toBe(17);
});

it('post-game edits replace both maps with current epoch and reject an older editor after reset', async () => {
    const f = storeFixture(); const save = dbWriter('setCompletedGamePlayerStats', f);
    const payload = { expectedEpoch: 'time:1000', stats: { pts: 12, effort: 7 },
        statTrackerConfig: { columns: ['PTS', 'EFFORT'], statDefinitions: [{ id: 'effort', scope: 'player', visibility: 'private' }] } };
    await save('t', 'g', 'p', payload);
    expect(f.rows.get(f.publicRef.path).stats).toEqual({ pts: 12 });
    expect(f.rows.get(f.privateRef.path).stats).toEqual({ effort: 7 });
    f.rows.set(f.gameRef.path, { liveResetEventId: 'new' });
    await expect(save('t', 'g', 'p', payload)).rejects.toThrow('reset changed');
});

it('legacy private increments preserve private epoch without creating a public secret', async () => {
    const f = storeFixture(); const increment = dbWriter('updatePlayerStats', f);
    f.rows.set(f.privateRef.path, { stats: { effort: 1, hustle: 8 }, liveStatsVersion: 1, liveStatsEpoch: 'time:1000', source: 'fixture' });
    await increment('t', 'g', 'p', 'effort', 2, 'P', '1', { statTrackerConfig: {
        statDefinitions: [{ id: 'effort', scope: 'player', visibility: 'private' }] } });
    expect(f.rows.has(f.publicRef.path)).toBe(false);
    expect(f.rows.get(f.privateRef.path)).toMatchObject({ stats: { effort: 3, hustle: 8 }, liveStatsVersion: 1, liveStatsEpoch: 'time:1000', source: 'fixture' });
    expect(f.committed[0].options.mergeFields).toContain('stats');
});


it('statsheet private columns remain private through standard reopen and finish', async () => {
    const config = { columns: ['PTS', 'FOULS'], statDefinitions: [{ id: 'pts', scope: 'player', visibility: 'private' }] };
    const plan = buildTrackStatsheetApplyPlan({ roster: [{ id: 'p', name: 'P', number: '1' }], columns: config.columns, statTrackerConfig: config,
        includedHome: [{ mappedPlayerId: 'p', totalPoints: 12, fouls: 3 }] });
    expect(plan.aggregatedStatsWrites[0].data.stats).toEqual({ fouls: 3 });
    expect(plan.aggregatedStatsWrites[0].privateData.stats).toEqual({ pts: 12 });
    const f = storeFixture(); const batch = createLiveStatsReplacementBatch({ ...f, expectedEpoch: 'time:1000', resetEventId: 'sheet' });
    batch.set(f.publicRef, plan.aggregatedStatsWrites[0].data); batch.set(f.privateRef, plan.aggregatedStatsWrites[0].privateData); batch.update(f.gameRef, plan.gameUpdate);
    await batch.commit();
    const game = f.rows.get(f.gameRef.path);
    const reopened = { ...readLiveStatsForWrite(f.rows.get(f.publicRef.path), game), ...readLiveStatsForWrite(f.rows.get(f.privateRef.path), game) };
    await commitStandardTrackerFinishData({ ...f, doc: (_db, path, id) => ({ path: `${path}/${id}` }), teamId: 't', gameId: 'g', expectedEpoch: 'id:sheet', currentUserUid: 'coach-1', serverTimestamp: () => 'server timestamp',
        players: [{ id: 'p', name: 'P' }], playerStatsByPlayerId: { p: reopened }, columns: config.columns, statTrackerConfig: config });
    expect(f.rows.get(f.privateRef.path).stats.pts).toBe(12);
    expect(f.rows.get(f.publicRef.path).stats).not.toHaveProperty('pts');
    const standard = readFileSync(new URL('../../track.html', import.meta.url), 'utf8');
    expect(standard).toContain('gameState.playerStats = data.stats');
    const guard = readFileSync(new URL('../../js/classic-player-stat-guard.js', import.meta.url), 'utf8');
    expect(guard).toContain('for (const source of [pub, companion])');
    expect(guard).toContain('readLiveStatsForWrite(data, game)');
});

const splitConfig = { statDefinitions: [
    { id: 'effort', scope: 'player', visibility: 'private' }
] };

it('completed player writes replace exact documents, preserve private zero and delete only the empty split', async () => {
    const f = storeFixture({});
    const save = dbWriter('setCompletedGamePlayerStats', f);
    const payload = { expectedEpoch: '', statTrackerConfig: splitConfig, actorUid: 'synthetic',
        playerName: 'P', playerNumber: '3', timeMs: '540000', stats: { pts: 14, reb: 6, effort: 9 } };
    const base = { playerName: 'P', playerNumber: '3', timeMs: 540000, didNotPlay: false, participated: true,
        participationStatus: 'appeared', participationSource: 'post-game-stat-editor', liveStatsVersion: 1, liveStatsEpoch: '' };
    const expectSplit = (meta, publicStats, privateStats) => {
        expect(f.rows.get(f.publicRef.path)).toEqual({ ...meta, stats: publicStats });
        expect(f.rows.get(f.privateRef.path)).toEqual({ ...meta, stats: privateStats });
        expect(f.committed.slice(-2).map(({ kind, path }) => [kind, path])).toEqual([
            ['set', 'teams/t/games/g/aggregatedStats/p'], ['set', 'teams/t/games/g/privatePlayerStats/p']
        ]);
    };
    await save('t', 'g', 'p', payload);
    expectSplit(base, { pts: 14, reb: 6 }, { effort: 9 });
    f.rows.get(f.publicRef.path).old = true;
    f.rows.get(f.privateRef.path).stats.old = 4;
    f.rows.get(f.privateRef.path).old = true;
    await save('t', 'g', 'p', { ...payload, didNotPlay: true, stats: { pts: 2, effort: 0 } });
    expectSplit({ ...base, didNotPlay: true, participated: false, participationStatus: 'did-not-appear',
        participationSource: '' }, { pts: 2 }, { effort: 0 });

    const other = f.publicRef.path + '2';
    f.rows.set(other, { stats: { pts: 99 } });
    for (const prior of [{ stats: { effort: 0 } }, {}, undefined]) {
        if (prior) f.rows.set(f.privateRef.path, prior);
        else f.rows.delete(f.privateRef.path);
        await save('t', 'g', 'p', { ...payload, stats: { pts: 3 } });
        expect(f.rows.get(f.publicRef.path)).toEqual({ ...base, stats: { pts: 3 } });
        expect(f.snapshot(f.privateRef).exists()).toBe(false);
        expect(f.committed.at(-1)).toMatchObject({ kind: 'delete', path: f.privateRef.path });
        expect(f.rows.get(other)).toEqual({ stats: { pts: 99 } });
    }
});

it('completed player retries discard staged writes and reject stale, invalid or failed commits atomically', async () => {
    const f = storeFixture(), save = dbWriter('setCompletedGamePlayerStats', f);
    const payload = { expectedEpoch: 'time:1000', statTrackerConfig: splitConfig, stats: { pts: 4, effort: 0 } };
    f.hooks.retry = () => expect(f.snapshot(f.publicRef).exists()).toBe(false);
    await save('t', 'g', 'p', payload);
    expect(f.staged.map(batch => batch.length)).toEqual([2, 2]);
    expect(f.committed).toEqual(f.staged[1]);
    const pair = () => [f.snapshot(f.publicRef).data(), f.snapshot(f.privateRef).data()];
    const saved = pair();
    const other = f.publicRef.path + '2';
    f.hooks.retry = () => {
        expect(pair()).toEqual(saved);
        f.rows.set(f.gameRef.path, { liveResetAt: 2000 });
        f.rows.set(other, { stats: { pts: 22 } });
    };
    await expect(save('t', 'g', 'p', { ...payload, stats: { pts: 99 } })).rejects.toThrow('reset changed');
    expect(f.staged.at(-1).map(write => write.kind)).toEqual(['set', 'delete']);
    const current = { ...payload, expectedEpoch: 'time:2000', stats: { pts: 99, effort: 17 } };
    f.hooks.beforeCommit = () => { throw new Error('rejected'); };
    await expect(save('t', 'g', 'p', current)).rejects.toThrow('rejected');
    expect(f.staged.at(-1).map(write => write.kind)).toEqual(['set', 'set']);
    for (const expectedEpoch of [undefined, 2000]) {
        await expect(save('t', 'g', 'p', { ...current, expectedEpoch })).rejects.toThrow('Missing player totals reset epoch');
    }
    expect(pair()).toEqual(saved);
    expect(f.committed).toHaveLength(2);
    expect(f.rows.get(other)).toEqual({ stats: { pts: 22 } });
    delete f.hooks.beforeCommit;
    await save('t', 'g', 'p', current);
    expect(pair().map(row => row.liveStatsEpoch)).toEqual(['time:2000', 'time:2000']);
});

it('completed team writes distinguish absence, merge counts and preserve metadata when clearing or rejecting', async () => {
    const f = storeFixture(), save = dbWriter('setCompletedGameTeamStats', f);
    const snapshot = () => f.snapshot(f.teamRef);
    expect(snapshot().exists()).toBe(false);
    expect(snapshot().data()).toBeUndefined();
    await save('t', 'g', { stats: { rebounds: 33, turnovers: 8 } });
    expect(snapshot().data()).toEqual({ stats: { rebounds: 33, turnovers: 8 }, updatedAt: 1 });
    f.rows.get(f.teamRef.path).source = 'fixture';
    await save('t', 'g', { stats: { turnovers: 0 } });
    expect(snapshot().data()).toEqual({ stats: { rebounds: 33, turnovers: 0 }, updatedAt: 2, source: 'fixture' });
    f.hooks.beforeCommit = () => { throw new Error('rejected'); };
    const prior = snapshot().data();
    await expect(save('t', 'g', { stats: { rebounds: 1 } })).rejects.toThrow('rejected');
    expect(snapshot().data()).toEqual(prior);
    delete f.hooks.beforeCommit;
    await save('t', 'g', { stats: {} });
    expect(snapshot().exists()).toBe(true);
    expect(snapshot().data()).toEqual({ stats: {}, updatedAt: 3, source: 'fixture' });
    snapshot().data().stats.turnovers = 9;
    expect(snapshot().data().stats).toEqual({});
    delete f.rows.get(f.teamRef.path).stats;
    await save('t', 'g');
    expect(snapshot().data()).toEqual({ stats: {}, updatedAt: 4, source: 'fixture' });
    expect(f.committed.map(({ path }) => path)).toEqual(Array(4).fill('teams/t/games/g/teamStats/team'));
});

it('reopens Soccer Standard Finish counts without flattening shots on target', async () => {
    const resolvedConfig = getDefaultStatConfigForSport('Soccer');
    const [{ publicData }] = buildAggregatedStatsWrites({ players: [{ id: 'p' }], columns: resolvedConfig.columns,
        statTrackerConfig: resolvedConfig, playerStatsByPlayerId: { p: { SHOTS_ON_TARGET: 4, GOALS: 2 } } });
    const statFields = resolvePostGameStatFields({ resolvedConfig, statsMap: { p: publicData.stats } });
    const payload = buildCompletedGamePlayerStatsPayload({ statFields, savedStats: publicData.stats, values: { ...publicData.stats, goals: 3 } });
    const f = storeFixture({});
    f.rows.set(f.publicRef.path, publicData);
    await dbWriter('setCompletedGamePlayerStats', f)('t', 'g', 'p', { ...payload, statTrackerConfig: resolvedConfig, expectedEpoch: '' });
    expect(f.snapshot(f.publicRef).data().stats).toEqual({ goals: 3, shots: 0, shots_on_target: 4, assists: 0, saves: 0, fouls: 0 });
});

for (const peer of [undefined, null, 7]) {
    it.each(['', '0'])('persists blank or zero (%j) alongside ' + peer, async value => {
        const f = storeFixture({});
        const savedStats = { x: 3, ...(peer === undefined ? {} : { x_: peer }), x__: 4 };
        const values = { ...savedStats, x: value };
        const resolvedConfig = { columns: ['X', 'X_', 'X__'], statDefinitions: [{ id: 'x_', scope: 'team' }] };
        const player = buildCompletedGamePlayerStatsPayload({ values, savedStats,
            statFields: resolvePostGameStatFields({ resolvedConfig, statsMap: { p: savedStats } }) });
        const team = buildCompletedGameTeamStatsPayload({ values,
            statFields: resolvePostGameTeamStatFields({ resolvedConfig, teamStats: savedStats }) });
        await dbWriter('setCompletedGamePlayerStats', f)('t', 'g', 'p', { ...player, expectedEpoch: '' });
        await dbWriter('setCompletedGameTeamStats', f)('t', 'g', team);
        const expected = { x: 0, x_: peer ?? 0, x__: 4 };
        expect(f.snapshot(f.publicRef).data().stats).toEqual({ ...expected, fouls: 0 });
        expect(f.snapshot(f.teamRef).data().stats).toEqual(expected);
        expect(f.snapshot(f.privateRef).exists()).toBe(false);
    });
}
