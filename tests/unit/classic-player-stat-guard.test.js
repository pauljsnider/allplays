import { describe, expect, it, vi } from 'vitest';
import { createClassicGuard } from '../../js/classic-player-stat-guard.js';
import { buildAggregatedStatsWrites, resetStandardTrackerData } from '../../js/track-finish.js';
import { snapshot, storeReader } from '../helpers/classic-snapshots.js';

const gamePath = 'teams/t/games/a';
const configPath = 'teams/t/statTrackerConfigs/c';
const publicPath = gamePath + '/aggregatedStats/p';
const privatePath = gamePath + '/privatePlayerStats/p';
const config = { columns: ['PTS', 'EFFORT'], scoringColumn: 'PTS',
    statDefinitions: [{ id: 'effort', scope: 'player', acronym: 'EFFORT', visibility: 'private' }] };
const defaults = { columns: ['PTS', 'REB', 'AST', 'STL', 'TO'] };
const later = () => new Promise(resolve => setImmediate(resolve));

function fixture(beta) {
    const game = { status: 'live', statTrackerConfigId: 'c', homeScore: 3, awayScore: 1 };
    const store = new Map([[gamePath, game], [configPath, config], [publicPath, { stats: { pts: 3, extra: -1.25 }, timeMs: 88 }],
        [privatePath, { stats: { effort: 0 } }], [gamePath + '/aggregatedStats/q', { didNotPlay: true }]]);
    const sdk = storeReader(store);
    const status = {};
    const runTransaction = vi.fn(async (_, fn) => {
        const staged = [];
        await fn({
            get: ref => snapshot(ref, store.get(ref.path)),
            update: (ref, patch) => staged.push(() => store.set(ref.path, { ...store.get(ref.path), ...patch })),
            delete: ref => staged.push(() => store.delete(ref.path))
        });
        staged.forEach(commit => commit());
    });
    const create = (extra = {}) => createClassicGuard({ teamId: 't', gameId: 'a', uid: 'u', beta, active: () => true,
        status, resetStandardTrackerData, runTransaction, ...sdk, ...extra });
    return { sdk, store, game, create, status, runTransaction };
}

describe.each([true, false])('classic verified baseline (beta %s)', beta => {
    it.each(['success', 'failure'])('abandons pending cleanup after replacement and late %s', async outcome => {
        const { game, create, sdk } = fixture(beta);
        let active = true, held = false;
        const gate = Promise.withResolvers();
        const guard = create({ active: () => active, getDocFromServer: async ref => {
            if (held) await gate.promise;
            return sdk.getDocFromServer(ref);
        } });
        await guard.load(game, defaults);
        held = true;
        const apply = vi.fn();
        guard.intent(['pts'], apply);
        const cleanup = guard.settleForCleanup();
        await later();
        active = false;
        const replacement = create();
        await replacement.load(game, defaults);
        if (outcome === 'success') gate.resolve();
        else gate.reject(Error('Unavailable'));
        expect(await cleanup).toBe(false);
        expect(apply).not.toHaveBeenCalled();
        expect(replacement.ready).toBe(true);
    });

    it('retains public extras, participation and private zero', async () => {
        const { game, create } = fixture(beta);
        const guard = create();
        const data = await guard.load(game, defaults);
        expect(data.stats.p).toEqual({ pts: 3, effort: 0, extra: -1.25, ...(beta && { time: 88 }) });
        expect(data.participation.q.didNotPlay).toBe(true);
        expect(guard.canFinish).toBe(true);
    });

    it.each(['cache', 'pending', 'identity', 'size', 'count', 'partial', 'wrong path', 'duplicate', 'bad number',
        'bad definitions', 'conflicting owner', 'ambiguous epoch', 'offline'])('never installs %s as empty', async fault => {
        const { sdk, store, game, create } = fixture(beta);
        if (fault === 'bad number') store.set(privatePath, { stats: { effort: '0' } });
        if (fault === 'bad definitions') store.set(configPath, { ...config, statDefinitions: null });
        if (fault === 'conflicting owner') store.set(publicPath, { stats: { effort: 1 } });
        if (fault === 'ambiguous epoch') game.liveResetEventId = 'new';
        const guard = create({
            getCountFromServer: ref => fault === 'count' ? { query: ref, data: () => ({ count: 4 }) } : sdk.getCountFromServer(ref),
            getDocsFromServer(query) {
                const result = sdk.getDocsFromServer(query);
                if (fault === 'offline') throw Error('Offline');
                if (fault === 'cache') result.metadata.fromCache = true;
                if (fault === 'pending') result.docs[0].metadata.hasPendingWrites = true;
                if (fault === 'identity') result.docs[0].id = 'x';
                if (fault === 'size') result.size++;
                if (fault === 'partial') result.partial = true;
                if (fault === 'wrong path') result.query = { path: 'wrong' };
                if (fault === 'duplicate') result.docs[1] = result.docs[0];
                return result;
            }
        });
        expect((await guard.load(game, defaults)).stats).toBeUndefined();
        expect(guard.canFinish).toBe(false);
        expect(guard.allowed('pts')).toBe(false);
    });

    it.each(['missing', ''])('allows only established public controls for legacy assignment %j', async id => {
        const { store, game, create } = fixture(beta);
        game.statTrackerConfigId = id;
        store.delete(privatePath);
        store.set(publicPath, { stats: { pts: 4, reb: 0, legacy: 8 } });
        const guard = create();
        await guard.load(game, defaults);
        expect(guard.allowed('reb')).toBe(true);
        expect(guard.allowed('ast')).toBe(false);
        const apply = vi.fn();
        await guard.intent(['pts'], apply);
        store.delete(publicPath);
        await guard.intent(['pts'], apply);
        expect(apply).toHaveBeenCalledTimes(1);
    });

    it.each(['FOULS', 'Fouls', 'fouls', 'PF', 'FLS', 'REB'])('round trips public %s through scoring and Finish', async column => {
        const key = column.toLowerCase();
        for (const explicit of [false, true]) for (let value = 0; value < 15; value++) {
            const { store, game, create } = fixture(beta);
            store.delete(privatePath);
            store.delete(publicPath);
            const columns = ['PTS', column];
            store.set(configPath, { columns, scoringColumn: 'PTS', ...(explicit && { statDefinitions: [
                { id: key, acronym: column, visibility: 'public', scope: 'player' }
            ] }) });
            const fresh = create();
            const { config } = await fresh.load(game, defaults);
            expect(fresh.allowed(key)).toBe(true);
            expect(fresh.canFinish).toBe(true);
            const finish = stats => {
                const [write] = buildAggregatedStatsWrites({ players: [{ id: 'p', name: 'Sam' }],
                    playerStatsByPlayerId: { p: stats }, columns, statTrackerConfig: config, includeTimeMs: beta });
                expect(write.privateData).toBeNull();
                store.set(publicPath, write.publicData);
            };
            const initial = { pts: 2, ...(beta && { time: 1000, fouls: 1 }), [key]: value };
            finish(initial);
            const guard = create();
            const { stats } = await guard.load(game, defaults);
            expect(stats.p).toEqual(initial);
            await guard.intent([key], () => stats.p[key]++);
            await guard.intent(['pts'], () => stats.p.pts++);
            expect(guard.canFinish).toBe(true);
            finish(stats.p);
            expect((await create().load(game, defaults)).stats.p).toEqual({ ...initial, pts: 3, [key]: value + 1 });
        }
    });

    it('checks independent bindings including implicit fouls and refused captions', async () => {
        const { store, game, create } = fixture(beta);
        store.delete(privatePath);
        store.set(configPath, { ...config, columns: ['PTS', 'WR'],
            statDefinitions: [{ ...config.statDefinitions[0], acronym: 'WR', label: 'FLS' }] });
        const guard = create();
        await guard.load(game, defaults);
        expect(guard.allowed('pts')).toBe(true);
        expect(guard.allowed('wr')).toBe(false);
        expect(guard.allowed('fouls')).toBe(false);
        const apply = vi.fn();
        await guard.intent(['pts', 'wr'], apply);
        expect(apply).not.toHaveBeenCalled();
    });

    it('serializes accepted taps, refuses stale phase and drops retired callbacks', async () => {
        const { store, game, create, sdk } = fixture(beta);
        let hold, active = true;
        const gate = Promise.withResolvers();
        const guard = create({ active: () => active, getDocFromServer: async ref => {
            const result = sdk.getDocFromServer(ref);
            if (hold) await gate.promise;
            return result;
        } });
        await guard.load(game, defaults);
        const values = [];
        guard.intent(['pts'], () => values.push(1));
        await guard.intent(['effort'], () => values.push(2));
        store.set(gamePath, { ...game, status: 'completed' });
        await guard.intent(['pts'], () => values.push(3));
        store.set(gamePath, game);
        hold = true;
        const late = guard.intent(['pts'], () => values.push(4));
        await later();
        active = false;
        gate.resolve();
        await late;
        expect(values).toEqual([1, 2]);
    });

    it('rereads reset survivors without reviving old rows', async () => {
        const { store, game, create, runTransaction } = fixture(beta);
        const guard = create({ runTransaction: async (...args) => {
            await runTransaction(...args);
            if (runTransaction.mock.calls.length === 1) store.set(publicPath, {
                liveStatsVersion: 1, liveStatsEpoch: 'id:' + store.get(gamePath).liveResetEventId, stats: { pts: 4 }
            });
        } });
        await guard.load(game, defaults);
        const data = await guard.reset();
        expect(data.stats).toEqual({ p: { pts: 4 } });
        expect(store.has(privatePath)).toBe(false);
        expect(guard.ready).toBe(true);
    });

    it('checks config on transaction retry after publication', async () => {
        const { store, game, create, runTransaction } = fixture(beta);
        const guard = create({ runTransaction: async (...args) => {
            if (runTransaction.mock.calls.length === 1) store.set(configPath, { ...config, scoringColumn: 'EFFORT' });
            await runTransaction(...args);
        } });
        await guard.load(game, defaults);
        await expect(guard.reset()).rejects.toThrow();
        expect(guard.uncertain).toBe(true);
        expect(store.has(publicPath)).toBe(true);
        expect(store.has(privatePath)).toBe(true);
    });
});

it('Cancel waits for rejected and delayed siblings, including replacement evidence on the same game only', async () => {
    const { store, game, create } = fixture(false);
    store.set('teams/t/games/b', game);
    const guard = create();
    await guard.load(game, defaults);
    const gate = Promise.withResolvers();
    const update = vi.fn();
    const cancel = guard.cancel(() => true, ref => ref.path === publicPath ? gate.promise : Promise.reject(Error('Denied')), update);
    await later();
    const replacement = create();
    const loading = replacement.load(game, defaults);
    const other = create({ gameId: 'b' });
    await other.load(game, defaults);
    expect(other.ready).toBe(true);
    expect(replacement.ready).toBe(false);
    gate.resolve();
    await expect(cancel).rejects.toThrow();
    await loading;
    expect(replacement.ready).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(guard.uncertain).toBe(true);
});

it.each(['server', 'mirror', 'readback'])('Cancel checks the %s result without replaying the update', async fault => {
    const { game, create, store } = fixture(false);
    Object.assign(game, { opponent: 'Synthetic', opponentTeamId: 'other', sharedScheduleId: 'link',
        sharedScheduleOpponentTeamId: 'other', sharedScheduleOpponentGameId: 'b' });
    const guard = create();
    await guard.load(game, defaults);
    const update = vi.fn(async (team, id, patch) => {
        if (fault === 'server') throw Error('Denied');
        if (fault !== 'readback') store.set(gamePath, { ...game, ...patch });
    });
    await expect(guard.cancel(() => true, ref => store.delete(ref.path), update)).rejects.toThrow();
    expect(guard.uncertain).toBe(true);
    expect(update).toHaveBeenCalledExactlyOnceWith('t', 'a', { opponent: 'Synthetic', opponentTeamId: 'other',
        status: 'scheduled', homeScore: 0, awayScore: 0 });
    expect(store.has(privatePath)).toBe(true);
});

it('Cancel leaves everything intact on decline or a failed second list', async () => {
    const { game, create, sdk } = fixture(false);
    let fail = false;
    const guard = create({ getDocsFromServer: ref => {
        if (fail && ref.path.endsWith('/aggregatedStats')) throw Error('Offline');
        return sdk.getDocsFromServer(ref);
    } });
    await guard.load(game, defaults);
    const write = vi.fn();
    expect(await guard.cancel(() => false, write, write)).toBe(false);
    fail = true;
    await expect(guard.cancel(() => true, write, write)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(guard.uncertain).toBe(false);
});

it.each([null, undefined])('allows true defaults for unassigned %s without a config read', async id => {
    const { game, create, store, sdk } = fixture(false);
    if (id === undefined) delete game.statTrackerConfigId;
    else game.statTrackerConfigId = id;
    store.delete(privatePath);
    store.delete(publicPath);
    store.delete(gamePath + '/aggregatedStats/q');
    const get = vi.fn(sdk.getDocFromServer);
    const guard = create({ getDocFromServer: get });
    expect((await guard.load(game, defaults)).stats).toEqual({});
    expect(guard.allowed('pts')).toBe(true);
    expect(get.mock.calls.map(([ref]) => ref.path)).toEqual([gamePath, gamePath]);
});

it('keeps a delayed read from applying after timeout and a successful retry', async () => {
    vi.useFakeTimers();
    try {
        const { game, create, sdk } = fixture(false);
        let held = false;
        const gate = Promise.withResolvers();
        const guard = create({ getDocFromServer: async ref => {
            if (held) await gate.promise;
            return sdk.getDocFromServer(ref);
        } });
        await guard.load(game, defaults);
        held = true;
        const effects = [];
        const first = guard.intent(['pts'], () => effects.push('late'));
        await vi.advanceTimersByTimeAsync(10001);
        await first;
        held = false;
        await guard.intent(['pts'], () => effects.push('accepted'));
        gate.resolve();
        await vi.runAllTimersAsync();
        expect(effects).toEqual(['accepted']);
    } finally { vi.useRealTimers(); }
});

it('matches serial input across 320 mixes of queued edits, immediate logs, Undo, Clear and read gaps', async () => {
    const { game, create } = fixture(true);
    const guard = create();
    await guard.load(game, defaults);
    for (let seed = 0; seed < 320; seed++) {
        const actual = [], expected = [];
        let pattern = seed;
        for (let i = 0; i < 6; i++, pattern >>= 2) {
            const at = guard.mark();
            const op = pattern % 4;
            if (op < 2) {
                const add = () => guard.insert(actual, { at }, at);
                if (op) add();
                else guard.intent(['pts'], add);
                expected.unshift(at);
            } else {
                if (op === 2) expected.shift();
                else expected.length = 0;
                guard.command(() => {
                    const earlier = actual.filter(item => guard.order(item) < at);
                    const remove = op === 2 ? earlier.slice(0, 1) : earlier;
                    return { keys: ['pts'], apply: () => {
                        for (const item of remove) actual.splice(actual.indexOf(item), 1);
                    } };
                });
            }
            if (seed & (1 << i)) await guard.drain();
        }
        expect(await guard.settleForCleanup()).toBe(true);
        await guard.drain();
        expect(actual.map(item => item.at), String(seed)).toEqual(expected);
    }
});

it.each(['FLS', 'FOULS'])('keeps conflicting Beta %s bindings unavailable', async label => {
    const { store, game, create } = fixture(true);
    store.delete(privatePath);
    store.set(configPath, { columns: ['PTS', 'FOULS'], scoringColumn: 'PTS',
        statDefinitions: [{ ...config.statDefinitions[0], label }] });
    const guard = create();
    await guard.load(game, defaults);
    expect(guard.allowed('fouls')).toBe(false);
    expect(guard.canFinish).toBe(false);
});

describe.each([false, true])('checked Finish (beta %s)', beta => {
    it.each(['time', 'attribution', 'presence', 'stats', 'opponent', 'score', 'summary', 'row ID', 'config'])(
        'keeps raw evidence separate from editable totals: %s', async field => {
            const { store, game, create, status } = fixture(beta);
            const guard = create();
            const data = await guard.load(game, defaults);
            data.stats.p.pts++;
            data.participation.q.didNotPlay = false;
            const row = store.get(publicPath);
            store.set(publicPath, { timeMs: row.timeMs, stats: { extra: -1.25, pts: 3 } });
            game.unrelated = 'updated';
            expect(await guard.finish('email').check()).toBe(true);
            switch (field) {
            case 'time': store.get(publicPath).timeMs++; break;
            case 'attribution': game.completedBy = null; break;
            case 'presence': store.delete(privatePath); break;
            case 'stats': store.get(publicPath).stats.pts++; break;
            case 'opponent': game.opponentStats = {}; break;
            case 'score': game.awayScore++; break;
            case 'summary': game.summary = ''; break;
            case 'row ID': store.set(publicPath + '2', row); store.delete(publicPath); break;
            case 'config': store.set(configPath, { ...config, columns: ['PTS'] }); break;
            }
            expect(await guard.finish('save').check()).toBe(false);
            expect(status.textContent).toMatch(field === 'config' ? /configuration/ : /Check saved stats/);
            expect(guard.ready).toBe(true);
        });

    it('compares SDK values without serializing or flattening their types', async () => {
        const { Timestamp } = await import('firebase/firestore');
        const { store, create, game } = fixture(beta);
        const row = store.get(privatePath);
        row.updated = new Timestamp(10, 1);
        const guard = create();
        await guard.load(game, defaults);
        row.updated = new Timestamp(10, 1);
        expect(await guard.finish('ai').check()).toBe(true);
        row.updated = new Timestamp(10, 2);
        expect(await guard.finish('ai').check()).toBe(false);
        row.updated = { seconds: 10, nanoseconds: 1 };
        expect(await guard.finish('ai').check()).toBe(false);
    });

    it('refuses a new companion and verifies absence on every attempt before deleting', async () => {
        const { store, create, game, sdk } = fixture(beta);
        delete game.statTrackerConfigId;
        store.delete(privatePath);
        let attempts = 0;
        const stageDelete = vi.fn();
        const guard = create({ runTransaction: async (_, callback) => {
            const attempt = async () => {
                attempts++;
                await callback({ get: sdk.getDocFromServer, delete: stageDelete });
            };
            await attempt();
            store.set(privatePath, {});
            await attempt();
        } });
        await guard.load(game, defaults);
        const op = guard.finish('save');
        expect(await op.check()).toBe(true);
        await expect(op.transaction({}, async tx => {
            const ref = { path: privatePath };
            await tx.get(ref);
            tx.delete(ref);
        })).rejects.toThrow('Check saved stats');
        expect(attempts).toBe(2);
        expect(stageDelete).toHaveBeenCalledOnce();
        expect(guard.uncertain).toBe(false);
        expect(await guard.finish('save').check()).toBe(false);
    });

    it.each(['cached', 'rejected', 'pending', 'partial'])('recovers on a fresh preview after %s inventory', async fault => {
        const { sdk, create, game, status } = fixture(beta);
        let broken = false;
        const guard = create({ getDocsFromServer: query => {
            const group = sdk.getDocsFromServer(query);
            if (broken) {
                if (fault === 'rejected') throw Error('Interrupted');
                if (fault === 'cached') group.metadata.fromCache = true;
                if (fault === 'pending') group.metadata.hasPendingWrites = true;
                if (fault === 'partial') group.partial = true;
            }
            return group;
        } });
        await guard.load(game, defaults);
        broken = true;
        expect(await guard.finish('email').check()).toBe(false);
        expect(status.textContent).toContain('unavailable');
        broken = false;
        expect(await guard.finish('email').check()).toBe(true);
        expect(status.textContent).toBe('');
        expect(guard.canFinish).toBe(true);
    });

    it('does not reuse a dismissed request or let a late refusal replace the fresh result', async () => {
        const { sdk, create, game, status } = fixture(beta);
        const delayed = Promise.withResolvers();
        const read = vi.fn(sdk.getDocFromServer);
        const guard = create({ getDocFromServer: read });
        await guard.load(game, defaults);
        read.mockReturnValueOnce(delayed.promise);
        const first = guard.finish('email');
        const stale = first.check();
        expect(guard.finish('email')).toBeUndefined();
        guard.dismiss('email');
        expect(await guard.finish('email').check()).toBe(true);
        delayed.reject(Error('Old read'));
        expect(await stale).toBe(false);
        expect(first.current()).toBe(false);
        expect(status.textContent).toBe('');
    });

    it.each(['partial', 'ambiguous', 'denied'])('distinguishes %s progress across chunks', async outcome => {
        const { create, game, sdk, status } = fixture(beta);
        const transaction = vi.fn(async (_, callback) => {
            await callback({ get: sdk.getDocFromServer });
            if (outcome !== 'partial' || transaction.mock.calls.length > 1)
                throw Object.assign(Error('Interrupted'), { code: outcome === 'ambiguous' ? 'unknown' : 'permission-denied' });
        });
        const guard = create({ runTransaction: transaction });
        await guard.load(game, defaults);
        const op = guard.finish('save');
        expect(await op.check()).toBe(true);
        if (outcome === 'partial') await op.transaction({}, async () => {});
        await op.transaction({}, async () => {}).catch(op.report);
        expect(guard.uncertain).toBe(outcome !== 'denied');
        if (outcome === 'denied') expect(await guard.finish('save').check()).toBe(true);
        else {
            expect(status.textContent).toContain('Check saved stats');
            expect(guard.finish('save')).toBeUndefined();
        }
    });
});
