import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { getLiveStatsEpoch, liveStatsMetadata, readLiveStatsForWrite } from '../../js/live-aggregate-stats.js';
import { splitPlayerStatsByVisibility } from '../../js/stat-leaderboards.js';

import { readCorrection, verifyCorrectionTransaction } from '../../js/classic-correction-evidence.js';

export function rawWriter(name, f) {
    const source = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
    const start = source.indexOf(`export async function ${name}(`);
    const end = source.indexOf('\nexport ', start + 1);
    assert.ok(start >= 0 && end > start, `Could not find writer boundaries for ${name}`);
    const body = source.slice(start, end).replace('export ', '');
    return runInNewContext(`${body}\n${name}`, { ...f, splitPlayerStatsByVisibility, verifyCorrectionTransaction, auth: { currentUser: { uid: 'fixture' } },
        getLiveStatsEpoch, liveStatsMetadata, readLiveStatsForWrite,
        getGameDocRef: () => f.gameRef, doc: (_db, path, id) => ({ path: id ? `${path}/${id}` : path }) });
}
export function storeFixture(game = { liveResetAt: 1000 }) {
    const gameRef = { path: 'teams/t/games/g' };
    const publicRef = { path: `${gameRef.path}/aggregatedStats/p` };
    const privateRef = { path: `${gameRef.path}/privatePlayerStats/p` };
    const teamRef = { path: `${gameRef.path}/teamStats/team` };
    const rows = new Map([[gameRef.path, structuredClone(game)]]);
    const snapshot = ref => {
        const exists = rows.has(ref.path);
        const data = structuredClone(rows.get(ref.path));
        return { id: ref.path.split('/').at(-1), ref, metadata: { fromCache: false, hasPendingWrites: false }, exists: () => exists, data: () => structuredClone(data) };
    };
    const staged = [], committed = [];
    const hooks = {};
    let clock = 0;
    const commit = async writes => {
        await hooks.beforeCommit?.(writes);
        for (const { path, data, kind, options } of writes) {
            const prior = rows.get(path);
            if (kind === 'delete') rows.delete(path);
            else if (kind === 'update') rows.set(path, { ...prior, ...data });
            else if (options?.mergeFields) {
                rows.set(path, { ...prior, ...Object.fromEntries(options.mergeFields.map(key => [key, data[key]])) });
            } else if (options?.merge) {
                rows.set(path, { ...prior, ...data,
                    stats: Object.keys(data.stats).length ? { ...prior?.stats, ...data.stats } : {} });
            } else rows.set(path, data);
        }
        if (writes.some(write => write.options?.merge)) clock++;
        committed.push(...writes);
    };
    const stage = (writes, kind, ref, data, options) =>
        writes.push({ kind, path: ref.path, data: structuredClone(data), options: structuredClone(options) });
    const attempt = async callback => {
        const writes = [];
        await callback({
            get: async ref => { assert.equal(writes.length, 0); return snapshot(ref); },
            set: (...args) => stage(writes, 'set', ...args),
            delete: ref => stage(writes, 'delete', ref),
            update: (...args) => stage(writes, 'update', ...args)
        });
        staged.push(writes);
        return writes;
    };
    const runTransaction = async (_db, callback) => {
        let writes = await attempt(callback);
        if (hooks.retry) {
            const retry = hooks.retry;
            delete hooks.retry;
            await retry();
            writes = await attempt(callback);
        }
        await commit(writes);
    };
    const setDoc = (ref, data, options) => {
        const writes = [];
        stage(writes, 'set', ref, data, options);
        staged.push(writes);
        return commit(writes);
    };
    return { gameRef, publicRef, privateRef, teamRef, rows, snapshot, staged, committed, hooks,
        runTransaction, setDoc, serverTimestamp: () => clock + 1, db: {} };
}

export function correctionSdk(f) {
    const ref = (_, path) => ({ path });
    return {
        doc: ref, collection: ref, orderBy: () => ({}), query: ref => ref,
        waitForPendingWrites: async () => {},
        getDocFromServer: async ref => f.snapshot(ref),
        getDocsFromServer: async ref => {
            const docs = [...f.rows.keys()].filter(path => path.startsWith(ref.path + '/')).map(path => f.snapshot({ path }));
            return { size: docs.length, empty: !docs.length, docs, metadata: { fromCache: false, hasPendingWrites: false } };
        }
    };
}

export function dbWriter(name, f) {
    const write = rawWriter(name, f);
    if (name !== 'setCompletedGamePlayerStats') return write;
    return async (teamId, gameId, playerId, payload) => {
        const scope = { teamId, gameId, playerId, current: () => true, uid: 'fixture' };
        const config = payload.statTrackerConfig;
        const game = f.rows.get(f.gameRef.path);
        Object.assign(game, { status: 'completed', id: gameId, statTrackerConfigId: config ? 'config' : null });
        if (config) f.rows.set('teams/t/statTrackerConfigs/config', config);
        const review = await readCorrection({ ...scope, sdk: correctionSdk(f) });
        return write(teamId, gameId, playerId, { ...payload, statTrackerConfig: review.binding.config },
            { ...scope, binding: review.binding, pair: review.pair(playerId) });
    };
}
