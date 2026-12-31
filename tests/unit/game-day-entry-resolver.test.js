import { describe, expect, it, vi } from 'vitest';
import { resolveGameDayEntry } from '../../js/game-day-entry-resolver.js';
import { buildSharedGameRouteId } from '../../js/coaches-only-game-notes.js';

const row = (id, overrides) => ({ id, type: 'game', status: 'scheduled', liveStatus: '', date: 0, ...overrides });
const error = (code, message = code) => Object.assign(new Error(message), { code });
const team = (modes = { streaming: 'selected' }, id = 't', full = false) => ({
    item: { id, active: true, archived: false, status: null, isDelegatedTeamContext: true,
        delegatedAccess: { full, parent: false, ...Object.fromEntries(
            ['scorekeeping', 'streaming', 'videography', 'media'].map(key => [key, !!modes[key]])), modes },
        teamPermissions: Object.fromEntries(Object.entries(modes).map(([key, mode]) => [
            key === 'media' ? 'teamMediaManagement' : key,
            { mode: mode === 'all_confirmed' ? mode : 'selected', memberIds: mode === 'all_confirmed' ? [] : ['uid'] }
        ]))
    }
});
const full = () => team({ streaming: 'full', scorekeeping: 'full', videography: 'full', media: 'full' }, 't', true);
const api = (items = [row('b')]) => ({
    context: vi.fn(id => team(undefined, id)),
    candidates: vi.fn(() => ({ items })),
    managerGames: vi.fn(() => items.map(game => ({ ...game, teamId: 't' }))),
    sharedGames: vi.fn(() => []),
    detail: vi.fn((teamId, { id }) => ({ id, teamId }))
});
const run = (reads, requestedGameId, ms = 0, teamId = 't') =>
    resolveGameDayEntry({ teamId, requestedGameId, now: new Date(ms) }, reads);

describe('Game Day entry resolver', () => {
    it('carries the requested ordinary ID through the full manager inventory only', async () => {
        const reads = api();
        reads.context.mockImplementation(full);
        const recovered = [{ id: 'u', teamId: 't', status: 'scheduled' }, { id: 'b', teamId: 't', date: 1000 }];
        reads.managerGames.mockImplementation((_teamId, requested) => requested === 'u' ? recovered : recovered.slice(1));
        expect(await run(reads, 'u')).toMatchObject({ kind: 'ready', gameId: 'u' });
        expect(reads.managerGames.mock.calls).toEqual([['t', 'u']]);
        expect(reads.sharedGames.mock.calls).toEqual([['t', recovered]]);
        expect(reads.detail.mock.calls).toEqual([['t', { kind: 'ordinary', id: 'u' }]]);
        expect(reads.context.mock.calls).toEqual([['t', null], ['t', 'u']]);

        for (const request of [null, 'shared::sharedGames/s', '../bad', '__bad__']) {
            reads.managerGames.mockClear();
            reads.sharedGames.mockClear();
            await run(reads, request);
            expect(reads.managerGames.mock.calls).toEqual([['t']]);
            expect(reads.sharedGames.mock.calls).toEqual([['t']]);
        }
    });

    it.each([-1, 0, 1])('preserves the inclusive epoch cutoff (%s ms)', async delta => {
        for (const manager of [false, true]) {
            const reads = api([row('zero'), row('live', { date: 100, liveStatus: 'live' })]);
            if (manager) reads.context.mockImplementation(full);
            const id = delta <= 0 ? 'zero' : 'live';
            expect(await run(reads, 'zero', 10800000 + delta)).toMatchObject({ kind: 'ready', gameId: id });
            expect(reads.detail.mock.calls).toEqual([['t', { kind: 'ordinary', id }]]);
            expect(reads.context.mock.calls).toEqual([['t', null], ['t', id]]);
        }
    });

    it('preserves candidate order at collapsed fractional dates and accepts producer text boundaries', async () => {
        const reads = api([row('z', { date: 1.25, status: 'i\u0307'.repeat(32) }),
            row('a', { date: 1.75, status: 'x'.repeat(31) + ' ' }), row('c', { date: null })]);
        expect(await run(reads, 'stale')).toMatchObject({ kind: 'ready', gameId: 'z' });
    });

    it.each([
        row('x', { extra: true }), row('b'), row('shared_a'), row('shared::a'), row('sharedh_a'),
        row('__x__'), row(' x'), row('a/b'), row('.'), row('x'.repeat(129)), row('x', { date: Infinity }),
        row('a', { date: -1 }), row('a'), row('x', { status: 'Scheduled' }), row('x', { status: '' }),
        row('x', { status: 'x ' }), row('x', { liveStatus: 'a\tb' }), row('x', { liveStatus: 'deleted' }),
        row('x', { type: 'practice' }), { id: 'x' }
    ])('rejects a malformed sibling before reading detail (%j)', async invalid => {
        const reads = api([row('b'), invalid]);
        expect(await run(reads, 'b')).toEqual({ kind: 'failed' });
        expect(reads.detail).not.toHaveBeenCalled();
    });

    it('rechecks the candidate and returns only supported final grants', async () => {
        const reads = api();
        reads.context.mockRejectedValueOnce(error('functions/permission-denied')).mockImplementation((_teamId, id) => id ?
            team({ scorekeeping: 'all_confirmed', streaming: 'selected', videography: 'all_confirmed' }) : team());
        reads.detail.mockReturnValue({ id: 'b', teamId: 't', liveStatus: ' FINISHED ' });
        const result = await run(reads);
        expect(result).toEqual({ kind: 'ready', teamId: 't', gameId: 'b', game: { id: 'b', teamId: 't', liveStatus: ' FINISHED ' },
            team: team().item, grants: team().item.delegatedAccess });
        expect(reads.sharedGames).not.toHaveBeenCalled();
        expect(reads.managerGames).not.toHaveBeenCalled();
        for (const [fields, kind] of [[{ type: 'meeting' }, 'failed'], [{ status: ' CANCELED ' }, 'denied'],
            [{ liveStatus: 'deleted' }, 'denied'], [{ id: 'wrong' }, 'failed']]) {
            reads.detail.mockReturnValueOnce({ id: 'b', teamId: 't', ...fields });
            expect(await run(reads)).toEqual({ kind });
        }
        expect(reads.detail).toHaveBeenCalledTimes(5);
    });

    it.each(['practice', ' Meeting ', null, '', '   ', false, 0])('checks raw shared type and mirror eligibility (%j)', async type => {
        const reads = api([row('b', { sharedGameId: 's' }), row('x', { type: ' meeting ', liveStatus: 'live' })]);
        const path = 'leagues/l/sharedGames/s';
        const id = 'shared_' + encodeURIComponent(path);
        const shared = { id: 's', teamId: 't', _sharedGamePath: path, sharedGamePath: path,
            homeTeamId: 't', liveStatus: 'live', type };
        reads.context.mockImplementation(full);
        reads.sharedGames.mockReturnValue([shared]);
        reads.detail.mockImplementation((_teamId, target) => target.kind === 'shared'
            ? { ...shared, id, isSharedGame: true, isHome: true } : { id: target.id, teamId: 't' });
        if (typeof type !== 'string' && type !== null) {
            expect(await run(reads, 'x')).toEqual({ kind: 'failed' });
            expect(reads.detail).not.toHaveBeenCalled();
        } else {
            const eligible = !type?.trim();
            expect(await run(reads, 'x')).toMatchObject({ kind: 'ready', gameId: eligible ? id : 'b' });
            if (eligible) expect(reads.detail.mock.calls[0][1].row).toBe(shared);
        }
    });

    it('matches every shared alias only against original readable rows and rechecks null scope', async () => {
        const path = 'leagues/' + 'l'.repeat(140) + '/sharedGames/s';
        const canonical = 'shared_' + encodeURIComponent(path);
        const original = { id: 's', teamId: 't', _sharedGamePath: path, sharedGamePath: path, awayTeamId: 't' };
        for (const alias of [canonical, 'shared::' + encodeURIComponent(path), await buildSharedGameRouteId(path)]) {
            const reads = api();
            reads.sharedGames.mockReturnValue([original, { ...original, _sharedGamePath: 'leagues/other/sharedGames/s', sharedGamePath: 'leagues/other/sharedGames/s' }]);
            reads.detail.mockReturnValue({ ...original, id: canonical, isSharedGame: true, isHome: false });
            expect(await run(reads, alias)).toMatchObject({ kind: 'ready', gameId: canonical });
            expect(reads.detail.mock.calls[0][1].row).toBe(original);
            expect(reads.context.mock.calls).toEqual([['t', null], ['t', null]]);
        }
    });

    it('uses the other inventory when a requested alias or ordinary ID is absent', async () => {
        const reads = api([row('b', { status: 'completed' }), row('c', { date: null })]);
        const path = 'leagues/l/sharedGames/s';
        const shared = { id: 's', teamId: 't', homeTeamId: 't', _sharedGamePath: path, sharedGamePath: path, type: 'game', liveStatus: 'live' };
        const canonical = 'shared_' + encodeURIComponent(path);
        reads.sharedGames.mockReturnValue([shared]);
        reads.detail.mockImplementation((teamId, target) => target.kind === 'shared'
            ? { ...shared, id: canonical, isSharedGame: true, isHome: true } : { id: target.id, teamId });
        expect(await run(reads, 'missing')).toMatchObject({ kind: 'ready', gameId: canonical });
        reads.sharedGames.mockReturnValue([]);
        expect(await run(reads, canonical, 10800001)).toMatchObject({ kind: 'ready', gameId: 'b' });
        expect(await run(reads, 'c')).toMatchObject({ kind: 'ready', gameId: 'c' });
        reads.context.mockReturnValueOnce({ item: { ...team().item, status: 'inactive' } });
        expect(await run(reads)).toEqual({ kind: 'team-missing' });
        reads.context.mockReturnValueOnce(team({ scorekeeping: 'all_confirmed' }));
        expect(await run(reads)).toEqual({ kind: 'failed' });
    });

    it.each([
        ['context', 'functions/not-found', 'Team not found. [404]', 'team-missing'],
        ['candidates', 'not-found', 'Team not found.', 'team-missing'],
        ['context', 'not-found', 'Game not found.', 'failed'],
        ['detail', 'firestore/not-found', 'Game not found.', 'failed'],
        ['detail', 'firestore/permission-denied', 'Denied', 'denied'],
        ['sharedGames', 'unavailable', 'Offline', 'failed'],
        ['context', 'unauthenticated', 'Signed out', 'denied']
    ])('maps errors by exact stage (%s %s %s)', async (stage, code, message, kind) => {
        const reads = api();
        reads[stage].mockRejectedValueOnce(error(code, message));
        expect(await run(reads)).toEqual({ kind });
    });

    it('distinguishes empty, missing and revoked or downgraded access', async () => {
        const reads = api([]);
        reads.context.mockImplementation(full).mockReturnValueOnce(full()).mockReturnValueOnce(team());
        expect(await run(reads)).toEqual({ kind: 'denied' });
        expect(await run(reads)).toEqual({ kind: 'empty' });
        reads.managerGames.mockReturnValue([{ id: 'b', teamId: 't' }]);
        reads.detail.mockResolvedValueOnce(null);
        expect(await run(reads)).toEqual({ kind: 'game-missing' });
        reads.context.mockReturnValueOnce(full()).mockRejectedValueOnce(error('functions/not-found', 'Game not found. [404]'));
        expect(await run(reads)).toEqual({ kind: 'game-missing' });
        reads.context.mockReturnValueOnce(full()).mockReturnValueOnce(team());
        expect(await run(reads)).toEqual({ kind: 'denied' });
        reads.context.mockReturnValueOnce(team({ media: 'selected' })).mockReturnValueOnce(team({ media: 'selected' }));
        expect(await run(reads)).toEqual({ kind: 'denied' });
    });
});

describe('independent Game Day reads', () => {
    it.each(['initial', 'manager', 'candidates', 'shared', 'detail', 'ordinary-final', 'shared-final', 'empty-final'])
    ('isolates overlapping calls paused at %s in both completion orders', async stage => {
        for (const newerFirst of [true, false]) for (const reject of [true, false]) {
            const manager = stage === 'manager';
            const empty = stage === 'empty-final';
            const shared = stage === 'shared-final';
            const path = 'leagues/l/sharedGames/s';
            const id = shared ? 'shared_' + encodeURIComponent(path) : 'b';
            const row = { id: 's', teamId: 't', _sharedGamePath: path, sharedGamePath: path, homeTeamId: 't' };
            const reads = api(empty || shared ? [] : undefined);
            const paused = Promise.withResolvers();
            const entered = Promise.withResolvers();
            const hold = value => {
                entered.resolve();
                return paused.promise.then(() => value);
            };
            const trace = [];
            const context = (...args) => {
                const [teamId] = args;
                const method = trace.some(([name, id]) => name === 'context' && id === teamId) ? 'final' : 'initial';
                const value = manager && teamId === 't' ? full() : team(undefined, teamId);
                trace.push(['context', ...args]);
                return teamId === 't' && (stage === method || (method === 'final' && stage.endsWith('-final'))) ? hold(value) : value;
            };
            reads.context.mockImplementation(context);
            for (const [method, label] of [['managerGames', 'manager'], ['candidates', 'candidates'], ['sharedGames', 'shared'], ['detail', 'detail']]) {
                const original = reads[method].getMockImplementation();
                reads[method].mockImplementation((teamId, ...args) => {
                    trace.push([method, teamId, ...args]);
                    const value = teamId === 't' && shared && method === 'sharedGames' ? [row]
                        : teamId === 't' && shared && method === 'detail' ? { ...row, id, isHome: true, isSharedGame: true }
                        : teamId !== 't' && method === 'candidates' ? { items: [{ id: 'new', type: 'game', date: null, status: 'scheduled', liveStatus: '' }] }
                        : original(teamId, ...args);
                    return teamId === 't' && stage === label ? hold(value) : value;
                });
            }
            const done = vi.fn();
            const older = run(reads).then(done);
            await entered.promise;
            expect(done).not.toHaveBeenCalled();
            const newer = run(reads, undefined, 0, 'u');
            const olderTrace = () => trace.filter(([, id]) => id === 't');
            const pausedLength = olderTrace().length;
            if (newerFirst) expect(await newer).toMatchObject({ kind: 'ready', gameId: 'new', teamId: 'u' });
            if (reject) paused.reject(error('unavailable')); else paused.resolve();
            await older;
            expect(done.mock.calls[0][0]).toMatchObject(reject ? { kind: 'failed' } :
                empty ? { kind: 'empty' } : { kind: 'ready', gameId: id, teamId: 't' });
            expect(await newer).toMatchObject({ kind: 'ready', gameId: 'new', teamId: 'u' });
            const expectedOlder = [['context', 't', null], [manager ? 'managerGames' : 'candidates', 't'], ['sharedGames', 't']];
            if (!empty) expectedOlder.push(['detail', 't', shared ? { kind: 'shared', row } : { kind: 'ordinary', id }]);
            expectedOlder.push(['context', 't', empty || shared ? null : id]);
            expect(olderTrace()).toEqual(reject ? expectedOlder.slice(0, pausedLength) : expectedOlder);
            expect(trace.filter(([, id]) => id === 'u')).toEqual([
                ['context', 'u', null], ['candidates', 'u'], ['sharedGames', 'u'],
                ['detail', 'u', { kind: 'ordinary', id: 'new' }], ['context', 'u', 'new']
            ]);
        }
    });
});
