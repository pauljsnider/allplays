import { describe, expect, it, vi } from 'vitest';
import {
    shouldRecoverGame, readRequestedGame, readSharedGames, eligibleAddition,
    needsSharedEvidence, remergeWithRecoveredGame
} from '../../js/game-day-requested-game.js';
import { createGameDayEntryReads } from '../../js/game-day-entry-reads.js';
import { pickBestGameId } from '../../js/game-day-entry.js';

vi.mock('../../js/firebase.js?v=4433200', () => ({ db: null, functions: null, httpsCallable: null,
    collection: null, doc: null, query: null, orderBy: null, getDocs: null, getDoc: null }));

const fresh = { fromCache: false, hasPendingWrites: false };
const denied = Object.assign(new Error('denied'), { code: 'permission-denied' });
const offline = Object.assign(new Error('offline'), { code: 'unavailable' });
const doc = (_db, ...segments) => segments.join('/');
const record = (path, data, metadata = fresh) => ({
    id: path.split('/').at(-1), ref: { path }, metadata, exists: () => data !== null, data: () => data
});
const queryResult = (docs, metadata = fresh) => ({ docs, metadata });
const root = 'teams/t/games';
const path = root + '/u';
const sharePath = 'leagues/l/sharedGames/s';
const scheduled = { status: 'scheduled' };
const dated = { id: 'd', date: new Date(100), ...scheduled };
const manager = { id: 't', isDelegatedTeamContext: true, delegatedAccess: { full: true, classicStatsManager: true } };
const querySdk = (responses = {}) => ({
    doc,
    collection: doc,
    collectionGroup: doc,
    where: (field, op, value) => ({ field, op, value }),
    orderBy: field => ({ field }),
    query: (ref, constraint) => ({ ref, ...constraint }),
    getDocs: vi.fn(async ({ field }) => {
        const response = responses[field];
        if (response instanceof Error) throw response;
        return response || queryResult([]);
    }),
    getDoc: vi.fn(async () => record(path, scheduled))
});

describe('requested ordinary game recovery', () => {
    it('gates exact recovery by route, the real context flags, and inventory misses', () => {
        expect(shouldRecoverGame(manager, 't', 'u', [dated])).toBe(true);
        for (const request of [undefined, '', ' ', ' u', 'u ', '.', '..', 'a/b', '__a__', 'x'.repeat(129),
            'shared_x', 'shared::x', 'sharedh_x']) {
            expect(shouldRecoverGame(manager, 't', request, [])).toBe(false);
        }
        for (const context of [{ ...manager, id: 'other' }, { ...manager, isDelegatedTeamContext: false }, ...[
            { full: true }, { full: false, classicStatsManager: true }, { full: true, classicStatsManager: false },
            { full: 1, classicStatsManager: true }, { full: true, classicStatsManager: 'true' }
        ].map(delegatedAccess => ({ ...manager, delegatedAccess }))]) {
            expect(shouldRecoverGame(context, 't', 'u', [])).toBe(false);
        }
        expect(shouldRecoverGame(manager, 't', 'u', [{ id: 'u', date: null }])).toBe(false);
    });

    it('pins physical identity, strips stored shared paths and preserves raw date shape', async () => {
        const sdk = querySdk();
        const aliases = { id: 'fake', teamId: 'other', isSharedGame: true, isPublicProjection: true,
            sharedGamePath: sharePath, _sharedGamePath: sharePath, sharedGameId: 's' };
        const plain = { ...scheduled, ...aliases };
        sdk.getDoc.mockResolvedValueOnce(record(path, plain)).mockResolvedValueOnce(record(path, { ...plain, date: null }));
        const ordinary = await readRequestedGame(sdk, 't', 'u');
        expect(ordinary).toEqual({ ...scheduled, id: 'u', teamId: 't', isSharedGame: false, isPublicProjection: false, sharedGameId: 's' });
        expect(await readRequestedGame(sdk, 't', 'u')).toEqual({ ...ordinary, date: null });
        expect(sdk.getDoc.mock.calls).toEqual([[path], [path]]);
        expect(needsSharedEvidence(ordinary)).toBe(true);
        for (const id of [false, {}, ' ', ' a', 'a/b', '.', '..']) {
            expect(() => needsSharedEvidence({ sharedGameId: id })).toThrow('Invalid or stale');
        }
    });

    it('distinguishes fresh absence from malformed, unconfirmed or refused responses', async () => {
        const sdk = querySdk();
        sdk.getDoc.mockResolvedValueOnce(record(path, null));
        expect(await readRequestedGame(sdk, 't', 'u')).toBeNull();
        for (const result of [record(path, null, {}), record(path, scheduled, { ...fresh, fromCache: true }),
            record(path, scheduled, { ...fresh, hasPendingWrites: true }), record(root + '/elsewhere/u', scheduled),
            record(path, []), { ...record(path, scheduled), id: 'other' }]) {
            sdk.getDoc.mockResolvedValueOnce(result);
            await expect(readRequestedGame(sdk, 't', 'u')).rejects.toThrow('Invalid or stale');
        }
        for (const reason of [offline, denied]) {
            sdk.getDoc.mockRejectedValueOnce(reason);
            await expect(readRequestedGame(sdk, 't', 'u')).rejects.toBe(reason);
        }
    });

    it('rejects ineligible additions without changing cutoff, live or completed precedence', () => {
        for (const unavailable of [{ type: ' Practice ' }, { type: 'meeting' }, { type: 1 },
            { status: ' Canceled ', liveStatus: 'live' }, { status: 'scheduled', liveStatus: ' Deleted ' },
            { status: 'cancelled' }]) {
            expect(eligibleAddition(unavailable)).toBe(false);
        }
        const now = new Date(3 * 3600000);
        for (const [addition, winner] of [[{ type: ' GAME ', date: new Date(0) }, 'u'],
            [{ date: new Date(-1) }, 'd'], [{ status: 'completed' }, 'u'], [{ liveStatus: 'live' }, 'u'],
            [scheduled, 'u'], [{ date: 'not a date' }, 'd']]) {
            expect(eligibleAddition(addition)).toBe(true);
            expect(pickBestGameId([dated, { ...scheduled, id: 'u', ...addition }], 'u', now)).toBe(winner);
        }
    });

    it('keeps ordered hits and missing-index fallback free of extra exact reads', async () => {
        const sdk = querySdk({ date: queryResult([record(path, { date: null })]) });
        const reads = createGameDayEntryReads(sdk);
        expect(await reads.managerGames('t', 'u')).toMatchObject([{ id: 'u', date: null }]);
        expect(sdk.getDoc).not.toHaveBeenCalled();
        sdk.getDocs.mockRejectedValueOnce(Object.assign(new Error('query requires an index'), { code: 'failed-precondition' }))
            .mockResolvedValueOnce(queryResult([record(path, scheduled)]));
        expect(await reads.managerGames('t', 'u')).toMatchObject([{ id: 'u' }]);
        expect(sdk.getDoc).not.toHaveBeenCalled();
        expect(sdk.getDocs.mock.calls.slice(-2)).toEqual([[{ ref: root, field: 'date' }], [root]]);
        sdk.getDocs.mockResolvedValue(queryResult([record(root + '/d', dated)]));
        for (const response of [null, { type: 'practice' }, { liveStatus: 'deleted' }]) {
            sdk.getDoc.mockResolvedValueOnce(record(path, response));
            expect((await reads.managerGames('t', 'u')).map(row => row.id)).toEqual(['d']);
        }
    });
});

describe('strict shared evidence during recovery', () => {
    for (const field of ['homeTeamId', 'awayTeamId']) {
        it(`rebuilds from fresh ${field} rows and ordinary survivors only`, async () => {
            const request = { id: 'u', sharedGameId: 's', ...scheduled };
            const shared = record(sharePath, { id: 's', [field]: 't' });
            const sdk = querySdk({ [field]: queryResult([shared]) });
            const evidence = await readSharedGames(sdk, 't', true);
            expect(evidence).toMatchObject([{ id: 's', sharedGamePath: sharePath }]);
            const oldShared = { id: 'shared_old', isSharedGame: true };
            const duplicate = { ...dated, id: 'legacy', sharedGameId: 's' };
            const merged = remergeWithRecoveredGame([dated, oldShared, duplicate], request, evidence, 't');
            expect(merged.map(row => row.id)).toEqual(['d', 'shared_' + encodeURIComponent(sharePath)]);
            expect(pickBestGameId(merged, 'u', new Date(0))).toBe('d');
            const noMatch = await readSharedGames(querySdk(), 't', true);
            expect(remergeWithRecoveredGame([dated, oldShared], request, noMatch, 't')).toEqual([dated, request]);
        });

        it(`requires every ${field} query and document to be valid and fresh`, async () => {
            const row = { [field]: 't' };
            const invalid = [
                null,
                queryResult([record(sharePath, { ...row, id: 'alias' })]),
                queryResult([record(sharePath, { [field]: 'other' })]),
                queryResult([record('leagues/l/notShared/s', row)]),
                queryResult([record(sharePath, row, {})]),
                queryResult([record(sharePath, row, { ...fresh, hasPendingWrites: true })]),
                queryResult([], { ...fresh, fromCache: true }),
                queryResult([], { ...fresh, hasPendingWrites: true })
            ];
            for (const response of invalid) {
                const sdk = querySdk({ [field]: response });
                if (response === null) sdk.getDocs.mockImplementation(async query => query.field === field ? {} : queryResult([]));
                await expect(readSharedGames(sdk, 't', true)).rejects.toThrow('Invalid or stale');
            }
            for (const error of [denied, offline]) {
                await expect(readSharedGames(querySdk({ [field]: error }), 't', true)).rejects.toBe(error);
            }
        });
    }

    it('scopes strict denial to the original marked inventory and retains shared detail identity', async () => {
        const sdk = querySdk({ homeTeamId: queryResult([record(sharePath, { id: 'stored', homeTeamId: 't' })]), awayTeamId: denied });
        sdk.getDoc.mockImplementation(async path => record(path, path === sharePath
            ? { id: 'stored', homeTeamId: 't', awayTeamName: 'Away' } : { sharedGameId: 's' }));
        const reads = createGameDayEntryReads(sdk);
        const [marked, unmarked] = await Promise.all([reads.managerGames('t', 'u'), reads.managerGames('t')]);
        const [strict, legacy] = await Promise.allSettled([reads.sharedGames('t', marked), reads.sharedGames('t', unmarked)]);
        expect(strict).toEqual({ status: 'rejected', reason: denied });
        expect(legacy.value).toMatchObject([{ id: 's', sharedGamePath: sharePath }]);
        const [row] = legacy.value;
        await expect(reads.detail('t', { kind: 'shared', row })).resolves.toMatchObject({ id: 'shared_' + encodeURIComponent(sharePath), opponent: 'Away' });
        await expect(reads.detail('t', { kind: 'shared', row: { ...row } })).rejects.toThrow('Invalid or stale');
        expect(sdk.getDocs.mock.calls.filter(([query]) => query.field !== 'date')).toHaveLength(4);
    });
});
