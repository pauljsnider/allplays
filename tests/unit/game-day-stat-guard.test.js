import { afterEach, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { createGameDayStats } from '../../js/game-day-stat-guard.js';
import { normalizeStatTrackerConfig } from '../../js/stat-leaderboards.js';
import fixtures from '../fixtures/player-stat-visibility.json';

const team = 'teams/t', game = team + '/games/g', config = team + '/statTrackerConfigs/c';
const rows = game + '/aggregatedStats', player = team + '/players/p', row = rows + '/p';
const fresh = { fromCache: false, hasPendingWrites: false };
const manager = { id: 't', active: true, archived: false, isDelegatedTeamContext: true,
    delegatedAccess: { full: true, classicStatsManager: true } };
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const ref = path => ({ path, id: path.split('/').at(-1) });
function snapshot(path, data, metadata = fresh) {
    return { ref: ref(path), id: ref(path).id, exists: () => !!data, data: () => data, metadata };
}

function grid(options = {}) {
    const document = new JSDOM('<button id="stats-undo"></button><div id="stats-status"></div><div id="stats-player-table"></div>').window.document;
    const state = { teamId: 't', gameId: 'g', user: { uid: 'u' }, activePeriodGD: 2, mode: 'gameday', gameViewTab: 'stats',
        players: [{ id: 'p', name: 'P1', number: '1' }, { id: 'q', name: 'P2', number: '2' }] };
    const data = { [game]: { statTrackerConfigId: 'c' }, [config]: { columns: ['PTS'] },
        [player]: state.players[0], [team + '/players/q']: state.players[1],
        [row]: { stats: { PTS: 8, pts: 0, ast: -2, misc: 0.25 } }, [rows + '/q']: { stats: { PTS: 4 } }, ...options };
    const watchers = [], writes = [], paths = [];
    const latest = path => watchers.findLast(w => w.path === path);
    const emit = (path, metadata = fresh) => latest(path).receive(path === rows
        ? { metadata, query: ref(rows), docs: Object.keys(data).filter(k => k.startsWith(rows + '/') && data[k]).map(k => snapshot(k, data[k])) }
        : snapshot(path, data[path], metadata));
    function deliver() {
        emit(game);
        if (data[game].statTrackerConfigId === 'c') emit(config);
        if (latest(rows)) emit(rows);
        return flush();
    }
    const read = vi.fn(async ({ path }) => snapshot(path, data[path]));
    const tx = {
        get: vi.fn(reference => read(reference)),
        set: vi.fn(({ path }, payload, options) => {
            const prior = options.mergeFields.includes('stats') ? {} : data[path].stats;
            data[path] = { ...data[path], ...payload, stats: { ...prior, ...payload.stats } };
            writes.push({ path, options, payload });
            emit(rows, { ...fresh, hasPendingWrites: true });
            emit(rows);
        })
    };
    const api = { getDelegatedTeamContext: vi.fn(async () => manager), broadcastLiveEvent: vi.fn(async () => {}) };
    const firebase = {
        db: {}, auth: { currentUser: state.user },
        collection: (_, path) => ref(path),
        onSnapshot: vi.fn(({ path }, options, receive, fail) => {
            expect(options).toEqual({ includeMetadataChanges: true });
            const stop = vi.fn();
            watchers.push({ path, receive, fail, stop });
            return stop;
        }),
        runTransaction: vi.fn((_, callback) => callback(tx))
    };
    const sdk = { getDocFromServer: read, doc: (_, path) => { paths.push(path); return ref(path); },
        FieldPath: class { constructor(...fields) { this.fields = fields; } } };
    const mount = () => createGameDayStats({ firebase, api, sdk, state, current: () => true, session: 's', document });
    const view = mount();
    const button = (index = 0) => document.querySelectorAll('#stats-player-table button')[index];
    return { ...view, mount, state, data, document, firebase, api, tx, read, watchers, latest, writes, paths, emit, deliver, button,
        undo: document.getElementById('stats-undo'), status: document.getElementById('stats-status'), table: document.getElementById('stats-player-table') };
}
afterEach(() => vi.useRealTimers());

it.each([fixtures.privateOverride.config, normalizeStatTrackerConfig(fixtures.privateOverride.config)])(
    'binds only permitted original captions and keeps focus across count repaints', async raw => {
        const h = grid({ [config]: raw });
        await h.deliver();
        expect(h.table.textContent).not.toContain('WR');
        expect(h.status.textContent).toContain('Private player stats require the full tracker.');
        expect(h.button().getAttribute('aria-label')).toBe('P1 PTS 0');
        const old = h.button();
        old.focus();
        h.emit(rows);
        expect(h.document.activeElement).toBe(h.button());
        old.click();
        h.button().click();
        await flush();
        expect(h.writes).toHaveLength(1);
        expect(h.document.activeElement).toBe(h.button());
        expect(h.paths).not.toContainEqual(expect.stringMatching(/private/i));
        expect(h.watchers.map(w => w.path)).toEqual([game, config, rows]);
    });

it('shows independent public cells, conflicts, empty settings, private-only, no players and long captions', async () => {
    const h = grid();
    const change = async columns => {
        h.data[config] = { columns };
        h.emit(config); h.emit(rows);
        await flush();
    };
    await h.deliver();
    await change(['PTS', 'Reb', 'REB']);
    expect(h.status.textContent).toContain('Check the stat configuration');
    expect(h.button().textContent).toBe('0');
    expect(h.table.textContent).not.toContain('Reb');
    await change([]);
    expect(h.status.textContent).toContain('No stats configured.');
    h.data[config] = fixtures.override.config;
    h.emit(config); h.emit(rows);
    expect(h.status.textContent).toContain('Private player stats');
    expect(h.button()).toBeUndefined();
    await change(['   A very   long caption   ']);
    h.button().click();
    await flush();
    expect(h.data[row].stats.a_very_long_caption).toBe(1);
    h.state.players = [];
    h.render();
    expect(h.status.textContent).toContain('No players available.');
});

it.each([{}, { statTrackerConfigId: null }])('only confirmed defaults: %j', async data => {
    const h = grid({ [game]: data });
    h.emit(game, { ...fresh, fromCache: true });
    expect(h.status.textContent).toBe('Loading player stats…');
    expect(h.button()).toBeUndefined();
    await h.deliver();
    expect(h.table.textContent).toContain('GoalsAssists');
    h.button().click();
    await flush();
    expect(h.data[row].stats.goals).toBe(1);
    expect(h.watchers.map(w => w.path)).toEqual([game, rows]);
});

it('keeps stale and incomplete observers out of the next assignment', async () => {
    const h = grid();
    await h.deliver();
    const old = h.latest(config), oldRows = h.latest(rows), oldButton = h.button();
    h.data[game] = { statTrackerConfigId: '' };
    h.emit(game);
    expect(old.stop).toHaveBeenCalledOnce();
    h.data[game] = { statTrackerConfigId: 'c' };
    h.data[config] = null;
    h.emit(game); h.emit(config);
    old.receive(snapshot(config, { columns: ['Old'] }));
    oldRows.fail();
    oldButton.click();
    expect(h.button()).toBeUndefined();
    expect(h.status.textContent).toContain('unavailable');
    h.data[config] = { columns: ['New'] };
    h.emit(config); h.emit(rows, { ...fresh, hasPendingWrites: true });
    expect(h.button()).toBeUndefined();
    h.emit(rows);
    await flush();
    expect(h.button().disabled).toBe(false);
    h.latest(config).fail();
    expect(h.status.textContent).toContain('unavailable');
    expect(h.button()).toBeUndefined();
    expect(h.writes).toEqual([]);
});

it.each([{}, { stats: [] }, { stats: null }, { stats: { pts: null, PTS: 2 } }, { stats: { PTS: '2' } },
    { stats: { pts: 1, misc: Infinity } }, { stats: { pts: 1, constructor: 2 } }, { stats: { pts: 0.1 } },
    { stats: { pts: 1 }, liveStatsVersion: 1 }, { stats: {}, liveStatsEpoch: '' },
    { stats: {}, liveStatsVersion: 1, liveStatsEpoch: 'id:other' }, { stats: {}, playerId: 'other' }
])('unknown row is never replaced: %j', async bad => {
    const h = grid({ [row]: bad });
    await h.deliver();
    expect(h.table.querySelector('[aria-label^="P1"]')).toBeNull();
    expect(h.status.textContent).toContain('unavailable');
    expect(h.writes).toEqual([]);
});

it.each([{ liveResetEventId: 'current' }, { liveResetAt: '2025-12-25T07:00:00-06:00' }])('only clears validated previous epochs %j', async reset => {
    const h = grid({ [game]: { ...reset, statTrackerConfigId: 'c' } });
    await h.deliver();
    expect(h.button()).toBeUndefined();
    Object.assign(h.data[row], { liveStatsVersion: 1, liveStatsEpoch: 'time:01' });
    h.emit(rows);
    expect(h.button()).toBeUndefined();
    h.data[row].liveStatsEpoch = 'id:before';
    h.emit(rows);
    h.button().click();
    await flush();
    expect(h.data[row].stats).toEqual({ pts: 1 });
    expect(h.data[row].liveStatsEpoch).toBe(reset.liveResetEventId ? 'id:current' : 'time:' + Date.parse(reset.liveResetAt));
});

it.each([0, 1])('locks both players, publishes captured period and reverses once: %i', async first => {
    const h = grid();
    await h.deliver();
    const path = first ? rows + '/q' : row, base = first ? 4 : 0;
    h.button(first).click();
    h.state.activePeriodGD = 3;
    h.button(1 - first).click();
    await flush();
    expect(h.button(first).textContent).toBe(String(base + 1));
    expect(h.api.broadcastLiveEvent).toHaveBeenCalledExactlyOnceWith('t', 'g', {
        type: 'stat', playerId: first ? 'q' : 'p', playerName: first ? 'P2' : 'P1', stat: 'PTS', period: 2, value: 1
    });
    h.undo.click(); h.undo.click();
    await flush();
    expect(h.writes.map(w => w.path)).toEqual([path, path]);
    expect(h.writes[0].options.mergeFields[2].fields).toEqual(['stats', 'pts']);
    expect(h.data[path].stats.pts).toBe(base);
    expect(h.api.broadcastLiveEvent).toHaveBeenCalledOnce();
    expect(h.api.getDelegatedTeamContext).toHaveBeenCalledTimes(4);
    expect(h.firebase.runTransaction.mock.calls.map(c => c[2])).toEqual([{ maxAttempts: 1 }, { maxAttempts: 1 }]);
    h.dispose(); h.mount();
    await h.deliver();
    expect(h.undo.disabled).toBe(true);
    h.button(first).click();
    await flush();
    expect(h.data[path].stats.pts).toBe(base + 1);
});

it.each(['player', 'config', 'epoch', 'role', 'arithmetic', 'metadata', 'identity', 'badge', 'engine'])(
    'checks the authoritative %s again before staging', async kind => {
        const h = grid();
        await h.deliver();
        if (kind === 'player') h.data[player] = { active: false };
        if (kind === 'config') h.data[config] = { ...h.data[config], revision: 2 };
        if (kind === 'epoch') h.data[game] = { ...h.data[game], liveResetEventId: 'new' };
        if (kind === 'role') h.api.getDelegatedTeamContext.mockResolvedValue({ ...manager, delegatedAccess: { full: true } });
        if (kind === 'arithmetic') h.data[row].stats.pts = Number.MAX_SAFE_INTEGER;
        if (kind === 'metadata') h.tx.get.mockResolvedValueOnce(snapshot(game, h.data[game], {}));
        if (kind === 'identity') h.data[row].id = 'q';
        if (kind === 'badge') h.data[game].badgeScoreControl = true;
        if (kind === 'engine') h.data[game].trackingEngine = 'diamond';
        h.button().click();
        await flush();
        expect(h.writes).toEqual([]);
        expect(h.api.broadcastLiveEvent).not.toHaveBeenCalled();
        expect(h.undo.disabled).toBe(true);
    });

it('preserves a prior undo across definite failures, count repaint and tab changes but not roster loss', async () => {
    const h = grid();
    await h.deliver();
    h.api.broadcastLiveEvent.mockRejectedValueOnce(Error());
    h.button().click();
    await flush();
    expect(h.status.textContent).toContain('Stat saved. Live update failed.');
    h.tx.get.mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error());
    h.button(1).click();
    await flush();
    expect(h.status.textContent).toContain('Stat not saved.');
    h.undo.click();
    await flush();
    expect(h.status.textContent).toContain('Undo not saved.');
    h.state.gameViewTab = 'coach'; h.render();
    expect(h.undo.disabled).toBe(true);
    h.state.gameViewTab = 'stats'; h.render();
    h.data[game].homeScore = 5;
    h.emit(game);
    expect(h.undo.disabled).toBe(false);
    h.state.rsvpBreakdown = { going: [{ playerId: 'q' }] };
    h.render();
    expect(h.undo.disabled).toBe(true);
    expect(h.table.textContent).not.toContain('P1');
});

for (const stage of ['grant', 'add', 'broadcast']) for (const reject of [true, false]) {
    it.each([true, false])('settles ' + stage + (reject ? ' failure' : ' success') + ' before newer work: %s', async first => {
        const h = grid();
        await h.deliver();
        const gate = Promise.withResolvers();
        if (stage === 'grant') h.api.getDelegatedTeamContext.mockReturnValueOnce(gate.promise);
        if (stage === 'add') h.firebase.runTransaction.mockImplementationOnce(async (_, fn) => { await fn(h.tx); await gate.promise; });
        if (stage === 'broadcast') h.api.broadcastLiveEvent.mockReturnValueOnce(gate.promise);
        h.button().click();
        await flush();
        const settle = () => reject ? gate.reject(Error()) : gate.resolve(manager);
        h.data[config] = { columns: ['PTS'], revision: 2 };
        h.emit(config); h.emit(rows);
        await flush();
        if (first) { settle(); await flush(); }
        h.button(1).click();
        await flush();
        if (!first) { settle(); await flush(); }
        expect(h.api.broadcastLiveEvent).toHaveBeenCalledTimes(stage === 'broadcast' ? 2 : 1);
        expect(h.status.textContent).toBe('');
        expect(h.undo.disabled).toBe(false);
        h.undo.click();
        await flush();
        expect(h.writes.at(-1).path).toBe(rows + '/q');
        expect(h.data[rows + '/q'].stats.pts).toBe(4);
    });
}

it.each(['grant', 'broadcast'])('ends pending publication at eight seconds: %s', async stage => {
    vi.useFakeTimers();
    const h = grid();
    await h.deliver();
    const gate = Promise.withResolvers();
    if (stage === 'grant') h.api.getDelegatedTeamContext.mockResolvedValueOnce(manager).mockReturnValueOnce(gate.promise);
    else h.api.broadcastLiveEvent.mockReturnValueOnce(gate.promise);
    h.button().click();
    await flush();
    expect(h.status.textContent).toContain('Live update pending.');
    await vi.advanceTimersByTimeAsync(8000);
    expect(h.status.textContent).toContain('Live update not confirmed.');
    expect(h.undo.disabled).toBe(false);
    h.undo.click();
    await flush();
    gate.resolve(manager);
    await flush();
    expect(h.api.broadcastLiveEvent).toHaveBeenCalledTimes(stage === 'grant' ? 0 : 1);
    expect(h.undo.disabled).toBe(true);
    expect(h.writes).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
});

it.each(['add', 'undo'])('waits for authoritative reconciliation without replay after ambiguous %s', async stage => {
    const h = grid();
    await h.deliver();
    const gate = Promise.withResolvers();
    if (stage === 'undo') {
        h.button().click();
        await flush();
    }
    h.firebase.runTransaction.mockImplementationOnce(async (_, fn) => {
        await fn(h.tx);
        h.read.mockReturnValueOnce(gate.promise);
        throw new Error('unconfirmed');
    });
    (stage === 'undo' ? h.undo : h.button()).click();
    await flush();
    expect(h.status.textContent).toContain('Checking saved stats…');
    expect(h.button().disabled).toBe(true);
    expect(h.undo.disabled).toBe(true);
    gate.resolve(snapshot(game, h.data[game]));
    await flush();
    expect(h.button().disabled).toBe(false);
    expect(h.undo.disabled).toBe(true);
    expect(h.writes).toHaveLength(stage === 'undo' ? 2 : 1);
    expect(h.api.broadcastLiveEvent).toHaveBeenCalledTimes(stage === 'undo' ? 1 : 0);
});

it.each(['uid', 'game', 'dispose', 'rsvp', 'reset'])('retires before a held row read releases on %s', async reason => {
    const h = grid();
    await h.deliver();
    const gate = Promise.withResolvers();
    h.tx.get.mockImplementation(ref => ref.path === row ? gate.promise : h.read(ref));
    h.button().click();
    await flush();
    expect(h.tx.get).toHaveBeenCalledTimes(4);
    if (reason === 'uid') h.firebase.auth.currentUser = null;
    if (reason === 'game') h.state.gameId = 'other';
    if (reason === 'dispose') h.dispose();
    if (reason === 'reset') {
        h.data[game] = { ...h.data[game], liveResetEventId: 'next' };
        h.emit(game);
    }
    if (reason === 'rsvp') h.state.rsvpBreakdown = { going: [{ playerId: 'q' }] };
    gate.resolve(snapshot(row, h.data[row]));
    await flush();
    expect(h.writes).toHaveLength(0);
    expect(h.api.broadcastLiveEvent).not.toHaveBeenCalled();
    if (reason === 'dispose') for (const observer of h.watchers) expect(observer.stop).toHaveBeenCalledOnce();
});

it.each(['sharedh_short', 'shared_bad', 'shared::bad'])('never resolves %s to a team path', async gameId => {
    const h = grid();
    h.dispose();
    h.state.gameId = gameId;
    h.mount();
    expect(h.watchers.map(w => w.path)).toEqual([game]);
    expect(h.button()).toBeUndefined();
});

it.each([{ active: false }, { archived: true }, { isDelegatedTeamContext: false }, { isPublicProjection: true },
    { id: 'unrelated' }, { delegatedAccess: { full: true } }, { delegatedAccess: { classicStatsManager: true } }])(
    'keeps read-only counts on unconfirmed authority %j', async patch => {
        const h = grid();
        h.api.getDelegatedTeamContext.mockResolvedValue({ ...manager, ...patch });
        await h.deliver();
        expect(h.button()).toBeUndefined();
        expect(h.table.textContent).toContain('P10');
        expect(h.table.textContent).toContain('P24');
    });

it.each(['game','config','rows'])('suppresses taps while %s evidence is cached and rechecks authority on recovery', async source => {
    const h = grid();
    await h.deliver();
    const path = { game, config, rows }[source];
    const button = h.button();
    h.emit(path, { ...fresh, fromCache: true });
    button.click();
    expect(h.writes).toHaveLength(0);
    expect(h.button()).toBeUndefined();
    h.emit(path);
    await flush();
    expect(h.api.getDelegatedTeamContext).toHaveBeenCalledTimes(2);
    expect(h.button().disabled).toBe(false);
});

it('verifies referenced documents even when the returned data resembles the current assignment', async () => {
    const h = grid();
    h.emit(game);
    h.latest(config).receive(snapshot(team + '/statTrackerConfigs/other', h.data[config]));
    expect(h.status.textContent).toContain('unavailable');
    h.emit(config);
    h.latest(rows).receive({ docs: [], metadata: fresh, query: ref('unrelated') });
    expect(h.button()).toBeUndefined();
    expect(h.status.textContent).toContain('unavailable');
});

it('does not transfer an old operation to a fresh instance or accept stale callbacks after returning', async () => {
    const h = grid();
    await h.deliver();
    const gate = Promise.withResolvers();
    h.api.broadcastLiveEvent.mockReturnValueOnce(gate.promise);
    h.button().click();
    await flush();
    const listener = h.latest(game);
    h.dispose();
    h.mount();
    await h.deliver();
    h.button(1).click();
    await flush();
    listener.receive(snapshot(game, { statTrackerConfigId: null }));
    gate.reject(new Error('late'));
    await flush();
    expect(h.status.textContent).toBe('');
    h.undo.click();
    await flush();
    expect(h.writes.map(w => w.path)).toEqual([row, rows + '/q', rows + '/q']);
});

it('rechecks row shape after rendering and never substitutes a different caption or player', async () => {
    const h = grid();
    await h.deliver();
    h.data[row] = { stats: { pts: 3, PTS: 4, sibling: false } };
    h.button().click();
    await flush();
    expect(h.writes).toEqual([]);
    h.data[row] = { stats: { pts: -1 } };
    h.emit(rows);
    h.button().click();
    await flush();
    expect(h.data[row].stats).toEqual({ pts: 0 });
    h.undo.click();
    await flush();
    expect(h.data[row].stats).toEqual({ pts: -1 });
});

it('never publishes when the final player read changes', async () => {
    const h = grid();
    await h.deliver();
    h.firebase.runTransaction.mockImplementationOnce(async (_, fn) => {
        await fn(h.tx);
        h.data[player] = { ...h.data[player], number: '99' };
    });
    h.button().click();
    await flush();
    expect(h.api.broadcastLiveEvent).not.toHaveBeenCalled();
    expect(h.writes).toHaveLength(1);
    expect(h.undo.disabled).toBe(true);
});
