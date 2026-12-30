import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Timestamp } from '../../js/vendor/firebase-firestore.js';
import { createTrackerLaunchVerifier } from '../../js/tracker-launch.js';
import { getUrlParams } from '../../js/utils.js';
import { getGoalSportProfile } from '../../js/live-sport-config.js';
import { resolveLiveStatConfig, resolveLiveStatColumns, resolveGoalSportTrackerProfile } from '../../js/live-game-state.js';
import { normalizeStatTrackerConfig } from '../../js/stat-leaderboards.js';
import * as keys from '../../js/live-tracker-queue.js';

const team = 'teams/team';
const path = team + '/games/game';
const configs = team + '/statTrackerConfigs';
const now = Date.parse('2026-01-15T00:00:00Z');
const metadata = { fromCache: false, hasPendingWrites: false };
const refusal = reason => ({ status: 'refused', reason });
const config = { name: 'Stats', baseType: 'Soccer', columns: ['GOALS'] };

function fixture() {
    const state = {
        generation: 0, online: true, uid: 'scorer', entries: new Map(),
        grant: {
            id: 'team', isDelegatedTeamContext: true, active: true, archived: false, status: null, sport: 'Soccer',
            delegatedAccess: { full: true, scorekeeping: true, classicStatsManager: true, modes: { scorekeeping: 'full' } },
            teamPermissions: { scorekeeping: { mode: 'selected', memberIds: ['scorer'] } }
        },
        game: { status: 'scheduled', date: now, homeScore: 0, awayScore: 0, plannedLineup: ['fixture'] },
        rows: [], history: new Set()
    };
    const snap = (path, data) => ({
        id: path.split('/').at(-1), ref: { path }, metadata,
        exists: () => data != null, data: () => data
    });
    const sdk = {
        db: {}, Timestamp,
        doc: (_, path) => path, collection: (_, path) => path,
        query: (path, constraint) => ({ path, constraint }),
        orderBy: field => field, limit: count => count,
        waitForPendingWrites: vi.fn(async () => {}),
        getDocFromServer: vi.fn(async id => snap(id, state.game)),
        getDocsFromServer: vi.fn(async ({ path, constraint }) => {
            const docs = constraint === 'name'
                ? state.rows.filter(row => Object.hasOwn(row.data, 'name')).map(row => snap(path + '/' + row.id, row.data))
                : state.history.has(path) ? [snap(path + '/row', {})] : [];
            return { size: docs.length, empty: !docs.length, docs, metadata };
        }),
        getCountFromServer: vi.fn(async target => ({
            data: () => ({ count: typeof target === 'string' ? state.rows.length : Number(state.history.has(target.path)) })
        })),
        getContext: vi.fn(async id => ({ ...structuredClone(state.grant), id })),
        currentUid: () => state.uid,
        isOnline: () => state.online,
        now: () => now,
        getStorage: () => ({ getItem: key => state.entries.get(key) ?? null })
    };
    const verify = createTrackerLaunchVerifier(sdk, () => state.generation);
    return { state, sdk, verify: (input = {}) => verify({ teamId: 'team', gameId: 'game', ...input }), snap };
}

const editSchedule = readFileSync(new URL('../../edit-schedule.html', import.meta.url), 'utf8');
const chooser = new Function('allConfigs', 'currentTeam', 'getGoalSportProfile', 'game', `
    ${editSchedule.slice(editSchedule.indexOf('function isBasketballConfig('), editSchedule.indexOf('function closeBasketballTrackerModal('))}
    return { basketball: isBasketballForGame(game), goalSport: isGoalSportForGame(game) };
`);

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('dormant tracker launch', () => {
    it('checks the local side of a linked calendar game twice and rechecks before providing a fixed URL', async () => {
        const { state, sdk, verify } = fixture();
        Object.assign(state.game, { sharedScheduleId: 'link', opponentTeamId: 'peer', calendarEventUid: 'calendar', source: 'calendar' });
        const choice = await verify({ teamId: 't+&é', gameId: 'g+&界' });
        expect(choice).toEqual({ status: 'verified', teamId: 't+&é', gameId: 'g+&界', recommended: 'simple', modes: ['simple', 'full'] });
        const result = await verify({ teamId: choice.teamId, gameId: choice.gameId, mode: 'simple', previous: choice });
        const url = new URL(result.destination, 'https://local.invalid');
        expect(url.pathname + url.search).toBe('/track-live.html?v=2');
        vi.stubGlobal('window', { location: url });
        expect(getUrlParams()).toEqual({ v: '2', teamId: 't+&é', gameId: 'g+&界', fromHub: '1', trackerMode: 'simple' });
        expect(sdk.getDocFromServer.mock.calls).toEqual(Array(6).fill(['teams/t+&é/games/g+&界']));
        expect(sdk.getContext.mock.calls).toEqual(Array(6).fill(['t+&é', 'g+&界']));
    });

    it.each(['', ' a', 'a ', '.', '..', '__name__', 'a/b', 'a\\b', '%23', '\u0001', '\ud800',
        'shared_x', 'shared::x', 'sharedh_x', 'x'.repeat(129), '界'.repeat(120)])('rejects the unusable game route %j before reads', async gameId => {
        const { sdk, verify } = fixture();
        expect(await verify({ gameId })).toEqual(refusal('ineligible'));
        expect(sdk.getContext).not.toHaveBeenCalled();
    });

    it.each([undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard'])('allows classic engine %j at the inclusive boundary', async trackingEngine => {
        const { state, verify } = fixture();
        state.game.date = Timestamp.fromMillis(now - 72 * 3600000);
        state.game.trackingEngine = trackingEngine;
        expect((await verify()).status).toBe('verified');
        state.game.date = new Date(now - 72 * 3600000 - 1);
        expect(await verify()).toEqual(refusal('ineligible'));
    });

    it.each(['2026-01-14', '2026-01-14T00:30:00+03:00', new Date(now), 0 + now])('checks supported dates %j', async date => {
        const { state, verify } = fixture();
        state.game.date = date;
        expect((await verify()).status).toBe('verified');
    });

    it.each([['date', null], ['date', '2026-02-30T00:00:00Z'], ['date', '2026-01-14T24:00:00Z'], ['date', NaN],
        ['trackingEngine', ' standard '], ['trackingEngine', 'diamond-v2'], ['trackingEngine', 'new-engine'],
        ['status', null], ['status', 'final'], ['status', 'live'], ['status', 'cancelled'], ['status', 'deleted'], ['liveStatus', 'completed'],
        ['type', 'practice'], ['badgeScoreControl', true], ['diamondScorebookInstanceId', 'old'],
        ['deletedAt', 0], ['cancelledAt', 0], ['canceledAt', 0], ['sharedGameId', 'peer'], ['sharedGamePath', 'peer'],
        ['_sharedGamePath', 'peer'], ['isPublicProjection', true], ['isSharedGame', true], ['teamId', 'peer'], ['id', 'peer']
    ])('rejects ineligible game field %s=%j', async (field, value) => {
        const { state, sdk, verify } = fixture();
        state.game[field] = value;
        expect((await verify()).status).toBe('refused');
        expect(sdk.getDocsFromServer).not.toHaveBeenCalled();
    });

    const activity = [
        ...'homeScore awayScore teamScore opponentScore liveClockMs gameClockMs clock balls strikes outs'.split(' ').map(field => [field, 2]),
        ...'isCancelled cancelled isCanceled canceled deleted isDeleted liveHasData liveClockRunning started hasStarted live completed isFinal hasLegacyEvents hasLegacyAggregates hasLegacyLiveEvents hasLegacyTeamStats hasLegacyPrivatePlayerStats'.split(' ').map(field => [field, true]),
        ...'opponentStats events liveEvents plays playByPlay gameLog scoringPlays pitches aggregatedStats privatePlayerStats playerStats teamStats boxScore statTotals'.split(' ').map(field => [field, { fixture: 0 }]),
        ...'liveClockUpdatedAt clockUpdatedAt liveClockUpdatedBy scoreUpdatedAt scoreLastUpdatedAt scoreUpdatedBy scoreStreamSessionId startedAt liveStartedAt trackingStartedAt trackerStartedAt completedAt completedBy completedByName liveResetAt liveResetEventId'.split(' ').map(field => [field, 0]),
        ...'period currentPeriod liveClockPeriod currentInning inningHalf servingTeam'.split(' ').map(field => [field, 'Q1']),
        ['liveLineup', {}], ['liveFootballState', {}], ['liveBaseballState', {}],
        ['liveFootballState', 'bad'], ['liveBaseballState', []], ['score', { home: 0, away: 1 }], ['score', 0], ['teamScore', '0']
    ];
    it.each(activity)('independently blocks pre-start marker %s=%j on either pass', async (field, value) => {
        const { state, sdk, snap, verify } = fixture();
        const clean = { ...state.game };
        state.game[field] = value;
        expect((await verify()).status).toBe('refused');
        state.game = clean;
        expect((await verify()).status).toBe('verified');
        sdk.getDocFromServer.mockImplementationOnce(async () => snap(path, clean))
            .mockImplementationOnce(async () => snap(path, { ...clean, [field]: value }));
        expect(await verify()).toEqual(refusal('changed'));
    });

    it.each([
        ['Soccer', 'Basketball', 'Soccer', 'basketball', ['basketball', 'sideline']],
        ['Basketball', 'Volleyball', 'Volleyball', 'standard', ['full']],
        ['Soccer', null, undefined, 'simple', ['simple', 'full']],
        ['Soccer', null, '', 'simple', ['simple', 'full']],
        ['Soccer', null, ' ', 'full', ['full']],
        ['', null, 'unknown', 'full', ['full']],
        ['Soccer', null, 'Water-Polo', 'simple', ['simple', 'full']],
        ['Soccer', null, 'Ice Hockey', 'simple', ['simple', 'full']],
        ['Soccer', null, 'field-hockey', 'simple', ['simple', 'full']],
        ['Soccer', null, 'lacrosse', 'simple', ['simple', 'full']]
    ])('matches chooser and target for %j / %j / %j', async (sport, assigned, gameSport, recommended, modes) => {
        const { state, verify } = fixture();
        state.grant.sport = sport;
        state.game.sport = gameSport;
        state.rows = [{ id: 'a', data: config }, { id: 'b', data: { ...config, baseType: assigned || 'Hockey' } }];
        if (assigned) state.game.statTrackerConfigId = 'b';
        const game = state.game, team = state.grant;
        const configs = state.rows.map(({ id, data }) => normalizeStatTrackerConfig({ id, ...data }));
        const picked = chooser(configs, team, getGoalSportProfile, game);
        expect(picked.basketball).toBe(recommended === 'basketball');
        expect(picked.goalSport).toBe(recommended === 'simple');
        if (!picked.basketball) {
            const options = { configs, game, team };
            const target = resolveLiveStatConfig(options) || { baseType: team.sport || 'Basketball', columns: resolveLiveStatColumns(options) };
            const profile = resolveGoalSportTrackerProfile({ trackerMode: 'simple', game, team, config: target });
            const chooserProfile = getGoalSportProfile({ sport: game.sport || configs.find(row => row.id === game.statTrackerConfigId)?.baseType || team.sport || '' });
            expect(profile?.sport).toBe(chooserProfile?.sport);
        }
        expect(await verify()).toMatchObject({ status: 'verified', recommended, modes });
        for (const mode of modes) expect((await verify({ mode })).destination).toMatch(/^\/track-live|^\/live-tracker|^\/track-basketball/);
        if (!modes.includes('simple')) expect(await verify({ mode: 'simple' })).toEqual(refusal('ineligible'));
    });

    it('withholds Simple when the target falls back to a different profile', async () => {
        const { state, verify } = fixture();
        state.grant.sport = 'water-polo';
        state.rows = [{ id: 'b', data: { ...config, baseType: 'Ice Hockey' } }];
        const configs = state.rows.map(({ id, data }) => normalizeStatTrackerConfig({ id, ...data }));
        const { game, grant: team } = state;
        expect(chooser(configs, team, getGoalSportProfile, game).goalSport).toBe(true);
        const targetConfig = resolveLiveStatConfig({ configs, game, team });
        expect(resolveGoalSportTrackerProfile({ trackerMode: 'simple', config: targetConfig, game, team })?.sport).toBe('hockey');
        expect(await verify()).toMatchObject({ recommended: 'full', modes: ['full'] });
        expect(await verify({ mode: 'simple' })).toEqual(refusal('ineligible'));
    });

    it('finds row 101 and refuses to dispatch from a stale same-mode choice', async () => {
        const { state, verify } = fixture();
        state.rows = Array.from({ length: 101 }, (_, i) => ({ id: 'row-' + i, data: { ...config, name: 'Config ' + i } }));
        state.game.statTrackerConfigId = 'row-100';
        const previous = await verify();
        expect(previous.recommended).toBe('simple');
        state.rows[100].data = { ...state.rows[100].data, columns: ['GOALS', 'SAVES'] };
        expect(await verify({ mode: 'simple', previous })).toEqual(refusal('changed'));
        expect((await verify({ mode: 'simple' })).status).toBe('verified');
        state.rows.pop();
        expect(await verify()).toEqual(refusal('missing-setup'));
    });

    it.each([{}, { ...config, columns: 1 }, { ...config, id: 'other' }, { ...config, statDefinitions: [{ id: 2 }] }])(
        'cannot conclude that a missing assignment is absent with incomplete configs (%j)', async data => {
            const { state, verify } = fixture();
            state.game.statTrackerConfigId = 'missing';
            state.rows = [{ id: 'unrelated', data }];
            expect(await verify()).toEqual(refusal('unverifiable'));
        }
    );

    it.each(['events', 'liveEvents', 'aggregatedStats', 'privatePlayerStats', 'teamStats'])('blocks even one sparse %s row', async col => {
        const { state, verify } = fixture();
        state.history.add(path + '/adjacent/' + col);
        expect((await verify()).status).toBe('verified');
        state.history.add(path + '/' + col);
        expect(await verify()).toEqual(refusal('ineligible'));
    });

    it.each(Object.keys(keys).filter(key => /^build.*StorageKey$/.test(key)))('preserves raw basketball bytes at %s', async key => {
        const { state, verify } = fixture();
        state.grant.sport = 'Basketball';
        for (const mode of ['basketball', 'sideline']) {
            expect((await verify({ mode })).status).toBe('verified');
            for (const bytes of ['', 'broken{', '{"work":true}']) {
                const storageKey = keys[key]('team', 'game');
                state.entries.set(storageKey, bytes);
                expect(await verify({ mode })).toEqual(refusal('ineligible'));
                expect(state.entries.get(storageKey)).toBe(bytes);
            }
            state.entries.clear();
        }
        expect(await verify({ teamId: 'team:west' })).toEqual(refusal('ineligible'));
    });

    it('stops after a denied grant, never treating denial as empty setup', async () => {
        const { sdk, state, verify } = fixture();
        state.grant.delegatedAccess.full = false;
        expect(await verify()).toEqual(refusal('denied'));
        expect(sdk.getDocFromServer).not.toHaveBeenCalled();
    });

    it.each([
        [null, 'unverifiable'],
        [{ code: 'functions/permission-denied' }, 'denied'],
        [{ code: 'functions/unauthenticated' }, 'denied'],
        [{ code: 'functions/not-found' }, 'ineligible'],
        [{ code: 'functions/unavailable' }, 'unverifiable'],
        [new Error('permission-denied'), 'unverifiable']
    ])('does not trust malformed or failed grants (%j)', async (error, reason) => {
        const { verify, sdk } = fixture();
        if (!error) sdk.getContext.mockResolvedValueOnce(null);
        else sdk.getContext.mockRejectedValueOnce(error);
        expect(await verify()).toEqual(refusal(reason));
        expect(sdk.getDocFromServer).not.toHaveBeenCalled();
    });

    it.each([{ fromCache: true, hasPendingWrites: false }, { fromCache: false, hasPendingWrites: true }, {}])(
        'discards stale, optimistic or incomplete game and query metadata (%j)', async metadata => {
            const { verify, sdk, snap, state } = fixture();
            sdk.getDocFromServer.mockResolvedValueOnce({ ...snap(path, state.game), metadata });
            expect(await verify()).toEqual(refusal('unverifiable'));
            sdk.getDocsFromServer.mockResolvedValueOnce({ docs: [], size: 0, empty: true, metadata });
            expect(await verify()).toEqual(refusal('unverifiable'));
            expect((await verify()).status).toBe('verified');
        }
    );

    it.each([['events'], ['liveEvents'], ['aggregatedStats'], ['privatePlayerStats'], ['teamStats']])(
        'fails closed on query or count failure for %s without leaking a destination', async col => {
            const { verify, sdk } = fixture();
            for (const method of ['getDocsFromServer', 'getCountFromServer']) {
                const original = sdk[method].getMockImplementation();
                sdk[method].mockImplementation(async target => {
                    if (target.path === path + '/' + col) throw new Error('unreadable');
                    return await original(target);
                });
                expect(await verify({ mode: 'full' })).toEqual(refusal('unverifiable'));
                sdk[method].mockImplementation(original);
            }
            expect((await verify()).status).toBe('verified');
        }
    );

    it('blocks an ambiguous basketball key without reading storage and preserves unrelated keys', async () => {
        const { state, sdk } = fixture();
        state.grant.sport = 'Basketball';
        const getItem = vi.fn(key => state.entries.get(key) ?? null);
        const getStorage = vi.fn(() => ({ getItem }));
        const verify = createTrackerLaunchVerifier({ ...sdk, getStorage }, () => state.generation);
        const adjacent = keys.buildLiveTrackerQueueStorageKey('team', 'adjacent');
        state.entries.set(adjacent, 'saved');
        expect(await verify({ teamId: 'team:west', gameId: 'game', mode: 'sideways' })).toEqual(refusal('ineligible'));
        expect(await verify({ teamId: 'team:west', gameId: 'game', mode: 'basketball' })).toEqual(refusal('ineligible'));
        expect(getStorage).not.toHaveBeenCalled();
        expect((await verify({ teamId: 'team', gameId: 'game' })).status).toBe('verified');
        expect(getItem).not.toHaveBeenCalledWith(adjacent);
        expect(state.entries.get(adjacent)).toBe('saved');
        getStorage.mockImplementation(() => { throw new Error('storage blocked'); });
        expect(await verify({ teamId: 'team', gameId: 'game', mode: 'sideline' })).toEqual(refusal('unverifiable'));
    });

    it.each(['getContext', 'getDocFromServer', 'getDocsFromServer', 'getCountFromServer', 'waitForPendingWrites'])(
        'retires held %s after a retry, even when auth switches back to the same uid', async method => {
            const { state, sdk, verify } = fixture();
            let release, entered;
            const waiting = new Promise(resolve => { entered = resolve; });
            const original = sdk[method].getMockImplementation();
            sdk[method].mockImplementationOnce((...args) => {
                entered();
                return new Promise(resolve => { release = () => resolve(original(...args)); });
            });
            const stale = verify();
            await waiting;
            state.uid = 'different';
            state.generation++;
            state.uid = 'scorer';
            expect((await verify()).status).toBe('verified');
            const reads = sdk.getDocFromServer.mock.calls.length;
            release();
            expect(await stale).toEqual(refusal('obsolete'));
            expect(sdk.getDocFromServer).toHaveBeenCalledTimes(reads);
        }
    );

    it('expires a pending write barrier and does not resume reads when it later settles', async () => {
        vi.useFakeTimers();
        const { sdk, verify } = fixture();
        let release;
        sdk.waitForPendingWrites.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const launch = verify();
        await vi.advanceTimersByTimeAsync(15000);
        expect(await launch).toEqual(refusal('unverifiable'));
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(sdk.getContext).not.toHaveBeenCalled();
    });
});
