import { readLiveInventory } from '../../js/classic-live-inventory.js';
import { buildTrackLiveResumeState } from '../../js/track-live-state.js';
import { it, expect } from 'vitest';
import { storeReader, inventory, snapshot } from '../helpers/classic-snapshots.js';
import { createClassicGuard } from '../../js/classic-player-stat-guard.js';
import { resolveLiveStatColumns, resolveLiveStatConfig } from '../../js/live-game-state.js';

const gamePath = 'teams/t/games/g';
const configPath = 'teams/t/statTrackerConfigs/';
const events = gamePath + '/liveEvents/';
function fixture(n = 0, hook = () => {}, options = {}) {
    const game = { sport: 'Soccer' };
    const store = new Map([[gamePath, game],
        [configPath + 'a', { name: 'A', baseType: 'Basketball', columns: ['PTS'] }],
        [configPath + 'b', { name: 'B', baseType: 'Soccer', columns: ['GOALS'] }]]);
    for (let i = 0; i < n; i++) store.set(events + String(i).padStart(3, '0'),
        { id: 'ignored', type: 'note', note: String(i), ...(i ? { createdAt: 1 } : {}) });
    const sdk = storeReader(store);
    const calls = [];
    const getDocsFromServer = query => {
        const { path, args } = query;
        if (!args) return sdk.getDocsFromServer(query);
        let docs = sdk.getDocsFromServer(query).docs;
        if (args[0] === 'name') return inventory(query, docs.filter(d => d.data().name != null).sort((a, b) => a.data().name.localeCompare(b.data().name)));
        expect(args[0]).toBe('documentId');
        expect(args.at(-1)).toBe(20);
        const after = args.length === 3 ? args[1].id : '';
        calls.push(after);
        docs = docs.sort((a,b) => a.id < b.id ? -1 : 1).filter(d => d.id > after).slice(0,20);
        hook({ store, calls, docs });
        return inventory(query, docs);
    };
    const live = { readLiveInventory, team: { id: 't', delegatedAccess: { scorekeeping: true } }, getTeam: () => live.team, resolveLiveStatConfig, resolveLiveStatColumns,
        documentId: () => 'documentId', orderBy: x => x, limit: x => x, startAfter: x => x,
        query: (ref, ...args) => ({...ref, args}) };
    const status = {};
    const guard = createClassicGuard({ teamId: 't', gameId: 'g', uid: 'u', active: () => true,
        ...sdk, getDocsFromServer, status, live, ...options });
    return { guard, store, calls, status, game, live, load: () => guard.load(game, { columns: resolveLiveStatColumns({ game }) }) };
}
it.each([0,20,21,40,41])('restores %i real event identities from two scans', async n => {
    const f = fixture(n);
    const result = await f.load();
    expect(result.config.id).toBe('b');
    expect(result.liveEvents.map(e => events + e.id)).toEqual([...f.store.keys()].filter(k => k.startsWith(events)));
    expect(f.calls).toHaveLength((Math.floor(n/20)+1)*2);
    expect(f.guard.allowed('goals')).toBe(true);
});
it('uses the exact assigned document even outside the automatic catalog', async () => {
    const f = fixture();
    f.game.statTrackerConfigId = ' a ';
    f.store.set(configPath + 'a', { columns: ['PTS'] });
    expect((await f.load()).config.id).toBe('a');
    expect(f.guard.allowed('pts')).toBe(true);
});
it('does not replace a missing assignment', async () => {
    const f = fixture();
    f.game.statTrackerConfigId = 'missing';
    await f.load();
    expect(f.guard.ready).toBe(false);
});
it.each(['insertion', 'denied', 'pending', 'duplicate', 'reset'])('discards %s uncertainty', async fault => {
    const f = fixture(21, ({ calls, store, docs }) => {
        if (calls.length !== 2) return;
        if (fault === 'insertion') store.set(events + '000a', { type: 'note', note: 'new' });
        if (fault === 'denied') throw Error('denied');
        if (fault === 'pending') docs[0].metadata.hasPendingWrites = true;
        if (fault === 'duplicate') docs[0] = snapshot({ path: events + '001' }, { type: 'note' });
        if (fault === 'reset') store.set(events + '020', { type: 'reset', createdAt: 2 });
    });
    await f.load();
    expect(f.guard.ready).toBe(false);
});

const pub = gamePath + '/aggregatedStats/p';
const companion = gamePath + '/privatePlayerStats/p';
const note = createdAt => ({ type: 'note', note: 'at ' + createdAt, createdAt });

it.each(['', null, '  ', undefined])('uses the sport default without a winner (%j)', async assignment => {
    const f = fixture();
    if (assignment !== undefined) f.game.statTrackerConfigId = assignment;
    f.store.get(configPath + 'b').baseType = 'Basketball';
    const data = await f.load();
    expect(data.config.id).toBeUndefined();
    expect(data.config.columns).toContain('GOALS');
    expect(f.guard.canEdit('p', 'goals')).toBe(true);
});

it.each(['winner', 'sport', 'scoring', 'assignment', 'epoch', 'side', 'unrelated'])('compares the effective binding after a held inventory: %s', async change => {
    const f = fixture(1, ({ calls, store }) => {
        if (calls.length !== 2) return;
        const row = store.get(configPath + 'b');
        switch (change) {
            case 'winner': store.set(configPath + 'c', { ...row, name: 'AA' }); break;
            case 'sport': f.live.getTeam = () => ({ ...f.live.team, sport: 'Hockey' }); break;
            case 'scoring': row.scoringColumn = 'GOALS'; break;
            case 'assignment': f.game.statTrackerConfigId = 'b'; break;
            case 'epoch': f.game.liveResetEventId = 'next'; break;
            case 'side': row.statDefinitions = [{ id: 'goals', scope: 'player', visibility: 'private' }]; break;
            case 'unrelated': store.get(configPath + 'a').columns = ['REB']; break;
        }
    });
    const result = await f.load();
    expect(f.guard.ready).toBe(change === 'unrelated');
    expect(!!result.stats).toBe(f.guard.ready);
});

it('keeps zeros, companion-only totals and unknown siblings; isolates a conflicting replacement', async () => {
    const f = fixture();
    f.store.set(configPath + 'b', { name: 'B', baseType: 'Soccer', columns: ['GOALS', 'EFFORT'],
        statDefinitions: [{ id: 'effort', acronym: 'EFFORT', scope: 'player', visibility: 'private' }] });
    f.store.set(pub, { stats: { goals: 0, other: 7 } });
    f.store.set(companion, { stats: { effort: 0 } });
    f.store.set(companion + '2', { stats: { effort: 8 } });
    f.store.set(pub + '3', { stats: { effort: 6 } });
    const { stats } = await f.load();
    expect(stats.p).toEqual({ goals: 0, other: 7, effort: 0 });
    expect(stats.p2).toEqual({ effort: 8 });
    expect(f.guard.canEdit('p', 'goals')).toBe(true);
    expect(f.guard.canEdit('p2', 'effort')).toBe(true);
    expect(f.guard.canEdit('p3', 'goals')).toBe(false);
    expect(f.guard.canFinish).toBe(false);
});

it.each(['count', 'epoch', 'number', 'participation', 'wrong path', 'dirty', 'draft', 'changed totals'])('discards incomplete totals: %s', async problem => {
    const f = fixture(1, ({ store }) => {
        if (problem === 'changed totals') store.get(pub).stats.goals++;
    }, problem === 'count' ? { getCountFromServer: query => ({ query, data: () => ({ count: 0 }) }) } : {});
    const row = { stats: { goals: 0 } };
    f.store.set(pub, row);
    if (problem === 'epoch') f.game.liveResetAt = 1;
    if (problem === 'number') row.stats.goals = '0';
    if (problem === 'participation') row.didNotPlay = 1;
    if (problem === 'wrong path') row.playerId = 'wrong';
    if (problem === 'dirty') row.partial = true;
    if (problem === 'draft') f.live.unchanged = () => false;
    expect((await f.load()).stats).toBeUndefined();
    expect(f.guard.ready).toBe(false);
});

it.each(['reset', 'cancel', 'later legacy', 'uncommitted', 'ambiguous'])('uses the committed cut and legacy order: %s', async mode => {
    const f = fixture();
    if (mode !== 'uncommitted') Object.assign(f.game, { liveResetEventId: 'r', liveResetAt: 3 });
    if (mode !== 'cancel') f.store.set(events + 'r', { type: 'reset', eventId: 'r', createdAt: 2 });
    for (const t of [1, 4, 6]) f.store.set(events + t, note(t));
    if (mode === 'later legacy') f.store.set(events + 's', { type: 'reset', createdAt: 5 });
    if (mode === 'ambiguous') f.store.set(events + 't', note(null));
    const { liveEvents } = await f.load();
    if (mode === 'ambiguous') return expect(liveEvents).toBeUndefined();
    const expected = mode === 'uncommitted' ? [1, 4, 6] : mode === 'later legacy' ? [6] : [4, 6];
    expect(buildTrackLiveResumeState({ liveEvents }).summaryText).toBe(expected.map(t => note(t).note).join('\n'));
});

it.each([true, false])('waits only for the owning pending delete through settlement (success=%s)', async succeeds => {
    const f = fixture();
    const deferred = Promise.withResolvers();
    const pending = f.guard.write(() => deferred.promise).catch(() => {});
    const other = fixture(0, undefined, { gameId: 'other', ...storeReader(new Map([['teams/t/games/other', f.game]])) });
    const loaded = f.load();
    try {
        expect((await other.load()).stats).toEqual({});
        expect(f.calls).toEqual([]);
    } finally {
        if (succeeds) deferred.resolve(); else deferred.reject(Error('offline'));
        await pending;
    }
    expect((await loaded).liveEvents).toEqual([]);
});

it('retires an old visit before another page and never reports over its successor', async () => {
    let current = true;
    const f = fixture(41, () => { current = false; f.status.textContent = 'replacement'; }, { active: () => current });
    await f.load();
    expect(f.calls).toEqual(['']);
    expect(f.status.textContent).toBe('replacement');
    expect(f.guard.ready).toBe(false);
});
