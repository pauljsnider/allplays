import { it, expect } from 'vitest';
import { dbWriter, storeFixture } from '../fixtures/completed-game-writer.js';

it('requires a reviewed player pair and rechecks it on transaction retry', async () => {
    const f = storeFixture({ status: 'completed' });
    const save = dbWriter('setCompletedGamePlayerStats', f);
    f.hooks.retry = () => f.rows.set(f.publicRef.path, { stats: { pts: 8 } });
    await expect(save('t', 'g', 'p', { stats: { pts: 3 }, expectedEpoch: '' })).rejects.toThrow('changed');
    expect(f.committed).toEqual([]);
    expect(f.rows.get(f.publicRef.path)).toEqual({ stats: { pts: 8 } });
});

import { correctionSdk, rawWriter } from '../fixtures/completed-game-writer.js';
import { readCorrection, sameEvidence, changed, conflict, unavailable } from '../../js/classic-correction-evidence.js';
import { Timestamp, doc, initializeFirestore, terminate } from '../../js/vendor/firebase-firestore.js';
import { initializeApp, deleteApp } from '../../js/vendor/firebase-app.js';

const first = 'teams/t/statTrackerConfigs/a', second = 'teams/t/statTrackerConfigs/b';
function fixture(assignment = 'a') {
    const f = storeFixture({ status: 'completed', statTrackerConfigId: assignment });
    f.rows.set('teams/t', { sport: 'Soccer' });
    f.rows.set(first, { id: 'embedded', name: 'A', columns: ['PTS'], baseType: 'Basketball' });
    f.rows.set(second, { name: 'B', columns: ['GOALS'], baseType: 'Soccer' });
    const scope = { teamId: 't', gameId: 'g', uid: 'fixture', current: () => true, playerId: 'p' };
    const sdk = correctionSdk(f);
    const read = () => readCorrection({ ...scope, sdk });
    const save = rawWriter('setCompletedGamePlayerStats', f);
    async function prepare() {
        const review = await read();
        const evidence = { ...scope, binding: review.binding, pair: review.pair('p') };
        const payload = { expectedEpoch: '', stats: { pts: 9 }, statTrackerConfig: review.binding.config };
        return { evidence, payload, write: value => save('t', 'g', 'p', payload, value) };
    }
    return { f, sdk, scope, read, prepare };
}

it('compares exact SDK values, map keys, array order and document identity', async () => {
    expect(sameEvidence(new Timestamp(1, 2), new Timestamp(1, 3))).toBe(false);
    expect(sameEvidence({ a: [new Timestamp(1, 2)], b: -0 }, { b: -0, a: [new Timestamp(1, 2)] })).toBe(true);
    expect(sameEvidence({ a: [] }, { b: [] })).toBe(false);
    expect(sameEvidence([0, 1], [1, 0])).toBe(false);
    expect(sameEvidence(-0, 0)).toBe(false);
    const app = initializeApp({ projectId: 'demo-corrections' }, 'correction-equality');
    const db = initializeFirestore(app, {});
    try {
        expect(sameEvidence(doc(db, first), doc(db, first))).toBe(true);
        expect(sameEvidence(doc(db, first), doc(db, second))).toBe(false);
    } finally {
        await terminate(db);
        await deleteApp(app);
    }
});

it.each(['a', '', '  ', null])('uses actual assignment or ordered legacy sport: %j', async assignment => {
    const { f, read } = fixture(assignment);
    const { binding } = await read();
    expect(binding.selected).toBe(assignment?.trim() ? first : second);
    expect(binding.config.id).toBe(assignment?.trim() ? 'a' : 'b');
    f.rows.get(f.gameRef.path).sport = 'Basketball';
    expect((await read()).binding.config.id).toBe(assignment?.trim() ? 'a' : 'embedded');
    f.rows.get(f.gameRef.path).sport = 'other';
    expect((await read()).binding.kind).toBe(assignment?.trim() ? 'assigned' : 'none');
});

it.each([1, 'missing', 'a/b'])('requires an actual assigned policy: %j', async id => {
    await expect(fixture(id).read()).rejects.toThrow();
});

it.each(['cached', 'pending', 'partial', 'incomplete', 'drain', 'scope'])('rejects %s snapshots before enabling edits', async mode => {
    const { sdk, scope, read } = fixture();
    const list = sdk.getDocsFromServer;
    sdk.getDocsFromServer = async ref => {
        const snapshot = await list(ref);
        if (ref.path.endsWith('privatePlayerStats')) {
            if (mode === 'cached') snapshot.metadata.fromCache = true;
            if (mode === 'pending') snapshot.metadata.hasPendingWrites = true;
            if (mode === 'partial') snapshot.partial = true;
            if (mode === 'incomplete') snapshot.size++;
        }
        return snapshot;
    };
    let active = true;
    scope.current = () => active;
    sdk.waitForPendingWrites = async () => {
        if (mode === 'scope') active = false;
        if (mode === 'drain') throw Error(unavailable);
    };
    await expect(read()).rejects.toThrow(unavailable);
});

it.each(['PTS', 'FOULS', 'RECOVERIES'])('checks original, implicit and discovered labels (%s)', async label => {
    const { f, read } = fixture();
    if (label === 'RECOVERIES') {
        f.rows.get(first).columns = [];
        f.rows.set(f.publicRef.path, { stats: { recoveries: 1 } });
    }
    f.rows.get(first).statDefinitions = [{ id: 'internal', visibility: 'private', scope: 'player', label }];
    expect((await read()).allowed).toBe(false);
});

it.each([[], '3', false, { pts: '3' }, { pts: Infinity }])('never turns invalid counts into defaults (%j)', async stats => {
    const { f, read } = fixture();
    f.rows.set(f.publicRef.path, { stats });
    expect((await read()).source('p').publicRow).toBeNull();
});

it('requires the fifth argument with current scope, canonical binding and exact paths', async () => {
    const { f, prepare } = fixture();
    const { evidence, write } = await prepare();
    for (const invalid of [null, undefined, {}, { ...evidence, uid: 'other' }, { ...evidence, playerId: 'other' },
        { ...evidence, pair: evidence.pair.toReversed() }, { ...evidence, current: () => false },
        { ...evidence, binding: { ...evidence.binding, selected: null } }]) {
        await expect(write(invalid)).rejects.toThrow();
    }
    expect(f.staged).toEqual([]);
});

it.each([
    ['presence', f => f.rows.set(f.publicRef.path, {}), changed],
    ['private', f => f.rows.set(f.privateRef.path, { stats: { effort: 0 } }), changed],
    ['metadata', f => f.rows.get(f.publicRef.path).timeMs++, changed],
    ['config', f => f.rows.get(first).columns.reverse(), conflict],
    ['team', f => f.rows.get('teams/t').sport = 'Basketball', conflict],
    ['assignment', f => f.rows.get(f.gameRef.path).statTrackerConfigId = 'a', changed],
    ['completion', f => f.rows.get(f.gameRef.path).status = 'scheduled', changed]
])('rechecks %s on each retry', async (kind, mutate, reason) => {
    const { f, prepare } = fixture(null);
    f.rows.get(first).columns.push('AST');
    if (kind === 'metadata') f.rows.set(f.publicRef.path, { stats: {}, timeMs: 5 });
    const { evidence, write } = await prepare();
    f.hooks.retry = () => mutate(f);
    await expect(write(evidence)).rejects.toThrow(reason);
    expect(f.committed).toEqual([]);
});
