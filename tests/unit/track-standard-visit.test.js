import { snapshot, inventory } from '../helpers/classic-snapshots.js';
import { createClassicGuard, pendingClassicWrites } from '../../js/classic-player-stat-guard.js';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as summary from '../../js/track-finish-summary.js';
import * as scores from '../../js/season-record.js';
import * as access from '../../js/team-access.js';
import * as aggregates from '../../js/live-aggregate-stats.js';
import * as stats from '../../js/stat-leaderboards.js';
import * as periods from '../../js/live-sport-config.js';
import * as engines from '../../js/tracking-engine.js';
import * as diamond from '../../js/diamond-scorebook-routing.js';
import * as ai from '../../js/track-ai-summary.js';
import * as finish from '../../js/track-finish.js';
import { resolveSummaryRecipient } from '../../js/live-tracker-email.js';

const html = readFileSync(new URL('../../track.html', import.meta.url), 'utf8');
const body = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/^\s*import .*;$/gm, '');
const urlFunctions = readFileSync(new URL('../../js/utils.js', import.meta.url), 'utf8')
    .match(/export function (?:getUrlParams|escapeHtml)\([\s\S]+?^}/gm).join('\n').replaceAll('export ', '');
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};

let dom;
afterEach(() => { dom?.window.close(); });

function boot(overrides = {}) {
    dom = new JSDOM(html, { url: 'http://localhost/track.html?teamId=t&gameId=a', runScripts: 'outside-only' });
    const { window } = dom;
    const $ = id => window.document.getElementById(id);
    const auth = { currentUser: { uid: 'scorer' } };
    let raw, enrich;
    const navigations = [];
    const location = {
        get href() { return window.location.href; },
        set href(value) { navigations.push(value); },
        get search() { return window.location.search; },
        get hash() { return window.location.hash; },
        replace: value => navigations.push(value),
        reload: () => navigations.push('reload')
    };
    const page = new Proxy(window, {
        get(target, key) { return key === 'location' ? location : typeof target[key] === 'function' ? target[key].bind(target) : target[key]; }
    });
    const game = { opponent: 'Synthetic opponent', homeScore: 4, awayScore: 3, status: 'scheduled' };
    const team = { name: 'Synthetic team', ownerId: 'scorer', sport: 'Basketball' };
    const empty = { size: 0, docs: [], forEach() {} };
    const stubs = {
        structuredClone, createClassicGuard, pendingClassicWrites, ...summary, ...scores, ...access, ...aggregates, ...stats, ...periods, ...engines, ...diamond, ...ai, ...finish,
        auth, onAuthStateChanged: (_, callback) => { raw = callback; callback(auth.currentUser); },
        checkAuth: callback => { enrich = callback; callback(auth.currentUser); },
        renderHeader: vi.fn(), renderFooter: vi.fn(),
        getGameDayTeamContext: vi.fn(async () => team),
        getGame: vi.fn(async (_, id) => ({ ...game, opponent: 'Synthetic opponent ' + id })),
        getPlayers: vi.fn(async () => [{ id: 'p1', name: 'Synthetic player', number: '1' }]),
        getConfigs: vi.fn(async () => []),
        getDocs: vi.fn(async () => empty),
        getMyRsvp: vi.fn(async () => null),
        collection: (_, ...path) => path.join('/'), doc: (_, ...path) => ({ path: path.join('/') }),
        getDocFromServer: vi.fn(),
        serverTimestamp: () => 'synthetic time', resolveSummaryRecipient,
        deleteDoc: vi.fn(async () => {}),
        updateGame: vi.fn(async () => {}),
        runTransaction: vi.fn(),
        loadAI: vi.fn(),
        setTimeout: vi.fn(() => 2), clearTimeout: vi.fn(),
        db: {}, alert: vi.fn(), confirm: vi.fn(() => false),
        setInterval: vi.fn(() => 1), clearInterval: vi.fn(),
        console: { log() {}, error: vi.fn() },
        ...overrides
    };
    const games = new Map();
    const original = stubs.getGame;
    const getGame = async (teamId, id, ...args) => {
        const result = await original(teamId, id, ...args);
        games.set('teams/' + teamId + '/games/' + id, result);
        return result;
    };
    const lengths = new Map();
    Object.assign(window, stubs, {
        getGame,
        collection: (_, path) => ({ path }),
        async getDocFromServer(ref) {
            if (ref.path.includes('/rsvps/')) return stubs.getDocFromServer(ref);
            if (ref.path.includes('/statTrackerConfigs/')) {
                const catalog = await stubs.getConfigs('t');
                return snapshot(ref, catalog.find(c => c.id === ref.path.split('/').at(-1)));
            }
            if (stubs.finishRead) {
                const read = stubs.finishRead;
                delete stubs.finishRead;
                const result = await read;
                if (result.status === 'cancelled') return snapshot(ref, result);
            }
            return snapshot(ref, games.get(ref.path));
        },
        getDocsFromServer(query) {
            const result = Promise.resolve(stubs.getDocs(query.path)).then(group => inventory(query,
                group.docs.map(item => snapshot(item.ref || { path: query.path + '/' + item.id }, item.data?.() || {}))));
            lengths.set(query, result);
            return result;
        },
        async getCountFromServer(query) {
            const group = await lengths.get(query);
            return { query, data: () => ({ count: group.size }) };
        }
    });
    new window.Function('window', urlFunctions + '\n' +
        body.replace("import('./js/firebase-ai.js?v=1')", 'loadAI()'))(page);
    return { $, window, stubs, game, team, auth, empty, navigations,
        submit: () => $('finish-form').dispatchEvent(new window.Event('submit', { cancelable: true })),
        at: (href, events) => {
            window.history.replaceState(null, '', href);
            events.forEach(type => window.dispatchEvent(new window.Event(type)));
        },
        event: (type, properties) => {
            const event = Object.assign(new window.Event(type, { cancelable: true }), properties);
            window.dispatchEvent(event);
            return event;
        },
        raw: () => raw(auth.currentUser), deliver: user => enrich(user),
        repeat: () => enrich({ ...auth.currentUser }),
        switchTo: uid => { auth.currentUser = uid ? { uid } : null; raw?.(auth.currentUser); enrich(auth.currentUser); },
        route: gameId => { window.history.pushState(null, '', '#gameId=' + gameId); window.dispatchEvent(new window.HashChangeEvent('hashchange')); }
    };
}

describe('Classic Standard visit', () => {
    it.each(['success', 'failure'])('keeps report opt-out during AI verification (%s)', async outcome => {
        const read = deferred();
        const generateContent = vi.fn().mockResolvedValue({ response: { text: () => 'Generated recap' } });
        const h = boot({ isAISummaryEnabled: () => true, getApp: () => ({}) });
        h.stubs.loadAI.mockResolvedValue({
            getAI: () => ({}), GoogleAIBackend: class {}, getGenerativeModel: () => ({ generateContent })
        });
        await flush();
        h.$('finish-btn').click();
        const notes = h.$('gameSummary');
        const choice = h.$('update-report-summary');
        notes.value = 'Typed recap';
        notes.dispatchEvent(new h.window.Event('input', { bubbles: true }));
        await flush();
        expect(choice.checked).toBe(true);
        expect(h.$('emailPreview').textContent).toContain('Typed recap');
        h.stubs.finishRead = read.promise;
        h.$('generateAISummary').click();
        await flush();
        expect(h.stubs.finishRead).toBeUndefined();
        expect(h.$('player-stat-status').textContent).toBe('Checking stats…');

        h.$('sendEmailCheckbox').click();
        choice.click();
        expect(choice.checked).toBe(false);
        if (outcome === 'success') read.resolve(h.game);
        else read.reject(Error('Synthetic read failure'));
        await flush();
        expect(generateContent).not.toHaveBeenCalled();
        expect(h.stubs.loadAI).not.toHaveBeenCalled();
        expect(notes.value).toBe('Typed recap');
        expect(choice.checked).toBe(false);
        expect(h.$('sendEmailCheckbox').checked).toBe(true);
        expect(h.$('emailPreview').textContent).toContain('Typed recap');
        expect(h.$('player-stat-status').textContent).toBe('');
    });

    it('keeps the focused draft and running clock on repeated profile delivery', async () => {
        const h = boot();
        await flush();
        h.$('startBtn').click();
        await h.window.incrementStat('p1', 'pts', 1, false);
        const input = h.$('statsTableBody').querySelector('input');
        input.focus();
        input.value = 'Keep this draft';
        h.repeat();
        await flush();
        expect(h.$('home-score').textContent).toBe('5');
        expect(h.window.document.activeElement).toBe(input);
        expect(input.value).toBe('Keep this draft');
        expect(h.$('stopBtn').disabled).toBe(false);
        expect(h.stubs.setInterval).toHaveBeenCalledTimes(1);
        expect(h.stubs.getPlayers).toHaveBeenCalledTimes(1);
        expect(h.stubs.getGameDayTeamContext).toHaveBeenCalledTimes(2);
    });

    it('does not continue an old load after the route changes', async () => {
        const pending = deferred();
        const h = boot({ getGame: vi.fn(async () => ({ statTrackerConfigId: 'assigned' })),
            getConfigs: vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(publicCatalog) });
        await flush();
        h.route('b');
        await flush();
        expect(h.stubs.getGame).toHaveBeenLastCalledWith('t', 'b');
        pending.resolve([]);
        await flush();
        expect(h.stubs.getDocs.mock.calls).toEqual([['teams/t/games/b/aggregatedStats']]);
        expect(h.stubs.setInterval).toHaveBeenCalledTimes(1);
    });
});

const privateCatalog = [{ id: 'assigned', columns: ['PTS', 'EFFORT'], statDefinitions: [
    { id: 'effort', acronym: 'EFFORT', scope: 'player', visibility: 'private' }
] }];
const publicCatalog = [{ id: 'assigned', columns: ['PTS', 'REB'] }];
const eligible = { name: 'Synthetic team', ownerId: 'scorer', sport: 'Basketball',
    teamPermissions: { scorekeeping: { mode: 'all_confirmed' } } };
const rsvp = { response: 'going' };
const snap = rows => ({ size: rows.length, docs: rows, forEach: fn => rows.forEach(fn) });
const row = (id, data) => ({ id, data: () => data });

const initialStages = ['team', 'game', 'roster', 'rsvp', 'catalog', 'public', 'private'];
const replacements = ['UID', 'sign-out', 'route', 'A→B→A'];
describe.each(initialStages)('waiting for the initial %s read', stage => {
    it.each(replacements.flatMap(change => [false, true].map(reject => [change, reject])))(
        'ignores stale completion after %s (reject=%s)', async (change, reject) => {
            const release = deferred();
            const replacement = deferred();
            const trace = [];
            const read = (name, value) => {
                trace.push(name);
                return name === stage && trace.filter(item => item === stage).length === 1 ? release.promise : Promise.resolve(value);
            };
            let rosterCalls = 0;
            const h = boot({
                getGameDayTeamContext: () => read('team', eligible),
                getGame: (_, id) => read('game', { opponent: id.toUpperCase(), statTrackerConfigId: 'assigned' }),
                getPlayers: () => {
                    if (++rosterCalls === (change === 'A→B→A' ? 3 : 2) && !reject) return replacement.promise;
                    return read('roster', [{ id: 'p1', name: 'Synthetic scorer' }]);
                },
                getMyRsvp: () => read('rsvp', rsvp),
                getConfigs: () => read('catalog', privateCatalog),
                getDocs: path => read(path.endsWith('privatePlayerStats') ? 'private' : 'public', snap([]))
            });
            await flush();
            expect(trace).toContain(stage);
            expect(h.$('standard-tracker').inert).toBe(true);
            expect(h.$('game-title').textContent).toBe('Loading...');
            expect(h.$('statsTableBody').rows).toHaveLength(0);
            if (change === 'UID') h.switchTo('next');
            if (change === 'sign-out') h.switchTo(null);
            if (change === 'route' || change === 'A→B→A') h.route('b');
            if (change === 'A→B→A') h.route('a');
            await flush();
            const before = [...trace];
            const title = h.$('game-title').textContent;
            const intervals = h.stubs.setInterval.mock.calls.length;
            if (reject) release.reject(Error('Late rejection'));
            else release.resolve(stage === 'team' ? eligible : stage === 'game' ? { opponent: 'STALE' } :
                stage === 'roster' || stage === 'catalog' ? [] : stage === 'rsvp' ? rsvp : snap([]));
            await flush();
            expect(trace).toEqual(before);
            expect(h.$('game-title').textContent).toBe(title);
            expect(h.stubs.setInterval).toHaveBeenCalledTimes(intervals);
            expect(h.stubs.alert).not.toHaveBeenCalled();
            expect(h.navigations).toEqual(change === 'sign-out' ? ['/app/#/auth'] : []);
            if (!reject && change !== 'sign-out') replacement.resolve([{ id: 'p2', name: 'Replacement roster' }]);
            await flush();
            if (change !== 'sign-out') {
                expect(h.$('standard-tracker').inert).toBe(false);
                expect(h.$('game-title').textContent).toBe(change === 'route' ? 'vs. B' : 'vs. A');
            }
        }
    );
});

describe('authorization, fallback and history', () => {
    it.each(['team', 'game', 'roster', 'catalog', 'public', 'private'])(
        'keeps a rejected required %s read inert and does not fall back to scoring', async failed => {
            const read = (name, result) => name === failed ? Promise.reject(Error('Unavailable')) : Promise.resolve(result);
            const h = boot({
                getGameDayTeamContext: () => read('team', eligible),
                getGame: () => read('game', { opponent: 'Synthetic', statTrackerConfigId: 'assigned' }),
                getPlayers: () => read('roster', []),
                getConfigs: () => read('catalog', privateCatalog),
                getMyRsvp: async () => rsvp,
                getDocs: path => read(path.endsWith('/privatePlayerStats') ? 'private' : 'public', snap([]))
            });
            await flush();
            if (['catalog', 'public', 'private'].includes(failed)) {
                expect(h.$('player-stat-status').textContent).toBe('Player stats unavailable. Reload to retry.');
                expect(h.$('standard-tracker').inert).toBe(false);
                expect(h.$('finish-btn').disabled).toBe(true);
                expect(h.$('resetBtn').disabled).toBe(true);
                expect(h.$('cancelBtn').disabled).toBe(true);
                expect(h.$('addOpponentBtn').disabled).toBe(false);
            } else {
                expect(h.stubs.alert.mock.calls).toEqual([['Error loading game data.']]);
                expect(h.$('standard-tracker').inert).toBe(true);
                expect(h.$('game-title').textContent).toBe('Loading...');
                expect(h.$('home-score').textContent).toBe('0');
                expect(h.stubs.setInterval).not.toHaveBeenCalled();
            }
            h.$('startBtn').click();
            h.submit();
            expect(h.stubs.runTransaction).not.toHaveBeenCalled();
        }
    );

    it.each([
        ['', [], false, ['pts', 'reb', 'ast', 'stl', 'to']],
        ['key', [], true, ['pts', 'reb', 'ast', 'stl', 'to']],
        ['key', [{ id: 'KEY', columns: ['REB'] }], true, ['pts', 'reb', 'ast', 'stl', 'to']],
        ['key', [{ id: 'key', columns: [] }], true, []],
        ['key', [{ id: 'key', name: 'Default', columns: ['REB'] }], true, ['reb']]
    ])('keeps existing catalog semantics for %j %j', async (assignment, catalog, called, keys) => {
        const h = boot({ getGame: async () => ({ opponent: 'Synthetic', statTrackerConfigId: assignment }),
            getConfigs: vi.fn(async () => catalog) });
        await flush();
        expect(h.stubs.getConfigs).toHaveBeenCalledTimes(called ? 2 : 0);
        expect([...h.$('statsTableBody').querySelectorAll('[id^=stat-p1-]')].map(el => el.id.slice('stat-p1-'.length))).toEqual(keys);
        expect(h.$('standard-tracker').inert).toBe(false);
    });

    it.each([
        [null, 'dashboard.html', 'Game not found'],
        [{ type: 'practice' }, 'edit-schedule.html#teamId=t', 'Practice events cannot be tracked. Use game tracking for games only.'],
        [{ status: 'cancelled' }, 'edit-schedule.html#teamId=t', 'Cancelled games cannot be tracked. Restore or reschedule the game before tracking.'],
        [{ trackingEngine: 'unrecognized' }, 'edit-schedule.html#teamId=t', 'This game uses a newer scoring engine that this tracker cannot edit.'],
        [{ trackingEngine: diamond.DIAMOND_ENGINE }, diamond.buildDiamondTrackerUrl('t', 'a'), null]
    ])('keeps the eligibility exit for %j', async (game, url, message) => {
        const h = boot({ getGame: vi.fn(async () => game) });
        await flush();
        expect(h.navigations).toEqual([url]);
        expect(h.stubs.alert.mock.calls).toEqual(message ? [[message]] : []);
        expect(h.$('standard-tracker').inert).toBe(true);
        expect(h.stubs.getDocs).not.toHaveBeenCalled();
    });

    it('keeps the pending authorized draft on unverified or obsolete rechecks, then retires before an authoritative denial', async () => {
        const h = boot();
        await flush();
        const old = deferred();
        h.stubs.getGame.mockReturnValueOnce(old.promise)
            .mockRejectedValueOnce(Object.assign(Error('Unverified'), { code: 'allplays/game-report-unverified' }))
            .mockResolvedValueOnce({ ...h.game })
            .mockResolvedValueOnce(null);
        h.repeat();
        h.repeat();
        await flush();
        expect(h.navigations).toEqual([]);
        h.repeat();
        await flush();
        old.resolve(null);
        await flush();
        expect(h.$('home-score').textContent).toBe('4');
        expect(h.$('standard-tracker').inert).toBe(false);
        h.repeat();
        await flush();
        expect(h.stubs.alert.mock.calls).toEqual([['You do not have scorekeeping access for this game.']]);
        expect(h.navigations).toEqual(['team.html#teamId=t']);
        expect(h.$('standard-tracker').inert).toBe(true);
        expect(h.$('statsTableBody').rows).toHaveLength(0);
        expect(h.$('home-score').textContent).toBe('0');
    });

    it.each([[true, false], [false, true], [false, false]])(
        'uses only committed server RSVP absence for revocation (cached=%s pending=%s)', async (fromCache, hasPendingWrites) => {
            const h = boot({ getGameDayTeamContext: async () => ({ ...eligible, ownerId: 'another' }),
                getMyRsvp: async () => rsvp, getDocFromServer: vi.fn(async () => ({
                    metadata: { fromCache, hasPendingWrites }, data: () => undefined
                })) });
            await flush();
            h.repeat();
            await flush();
            expect(h.stubs.getDocFromServer).toHaveBeenCalledWith({ path: 'teams/t/games/a/rsvps/scorer' });
            expect(h.navigations).toEqual(fromCache || hasPendingWrites ? [] : ['team.html#teamId=t']);
        }
    );

    it.each([['popstate', 'hashchange'], ['hashchange', 'popstate']])(
        'asks once for paired %s/%s and preserves the accepted URL and focused row on Stay', async (...events) => {
            const h = boot();
            await flush();
            h.$('startBtn').click();
            const input = h.$('statsTableBody').querySelector('input');
            input.focus();
            const accepted = h.window.location.href;
            h.at('#gameId=b', events);
            expect(h.window.location.href).toBe(accepted);
            expect(h.window.document.activeElement).toBe(input);
            expect(h.stubs.confirm).toHaveBeenCalledTimes(1);
            expect(h.window.history.state?.trackingPage).toBe(true);
            h.stubs.confirm.mockReturnValue(true);
            h.at('#gameId=b', events);
            await flush();
            expect(h.$('game-title').textContent).toBe('vs. Synthetic opponent b');
            expect(h.stubs.confirm).toHaveBeenCalledTimes(2);
            expect(h.stubs.getPlayers).toHaveBeenCalledTimes(2);
        }
    );

    it('does not retire on a cancelled unload, and cannot revive after pagehide', async () => {
        const h = boot();
        await flush();
        expect(h.event('beforeunload').defaultPrevented).toBe(true);
        expect(h.$('standard-tracker').inert).toBe(false);
        h.event('pagehide');
        h.repeat();
        h.event('pageshow', { persisted: true });
        await flush();
        expect(h.$('standard-tracker').inert).toBe(true);
        expect(h.stubs.setInterval).toHaveBeenCalledTimes(1);
        expect(h.navigations).toEqual(['reload']);
    });
});

function armBusyFinish(h) {
    const pending = deferred();
    h.$('finish-btn').click();
    h.stubs.finishRead = pending.promise;
    h.submit();
    expect(h.$('finish-form').querySelector('button[type=submit]').disabled).toBe(true);
    return pending;
}

describe.each(['route', 'UID', 'A→B→A'])('actions across %s replacement', change => {
    function replace(h) {
        if (change === 'UID') h.switchTo('next');
        else {
            h.stubs.confirm.mockReturnValue(true);
            h.route('b');
            if (change === 'A→B→A') h.route('a');
        }
    }

    it.each(['start events', 'reset publication', 'cancel events', 'cancel event delete',
        'cancel aggregate query', 'cancel aggregate delete', 'cancel game update', 'finish game', 'finish helper'])(
        'cannot resume %s into a replacement, or release its busy state', async action => {
            const stop = deferred();
            const commit = vi.fn().mockResolvedValue(undefined);
            const reset = vi.fn().mockResolvedValue({ liveResetEventId: 'fresh' });
            let visited = false;
            const firstPath = 'teams/t/games/a';
            const events = { size: 1, docs: [{ ref: { path: firstPath + '/events/old' } }] };
            const totals = { size: 1, docs: [{ ref: { path: firstPath + '/aggregatedStats/p1' } }], forEach() {} };
            const h = boot({
                getGame: vi.fn(async () => ({ opponent: 'Synthetic', status: 'live' })),
                getGameDayTeamContext: async () => eligible,
                getMyRsvp: async () => rsvp,
                commitStandardTrackerFinishData: commit,
                resetStandardTrackerData: reset,
                getDocs: vi.fn(async path => {
                    if (path.endsWith('/events') && ['start events', 'cancel events'].includes(action) ||
                        path.endsWith('/aggregatedStats') && action === 'cancel aggregate query' && actionBegun && !visited) {
                        visited = true;
                        return stop.promise;
                    }
                    if (path.endsWith('/privatePlayerStats')) return snap([]);
                    if (!path.startsWith(firstPath + '/')) return snap([]);
                    if (path.endsWith('/events')) return action === 'cancel game update' ? snap([]) : events;
                    return action === 'cancel game update' && actionBegun ? snap([]) : totals;
                }),
                deleteDoc: vi.fn(async ref => {
                    if (ref.path.endsWith('/events/old') && action === 'cancel event delete' ||
                        ref.path.endsWith('/aggregatedStats/p1') && action === 'cancel aggregate delete') return stop.promise;
                })
            });
            let actionBegun = false;
            await flush();
            actionBegun = true;
            h.stubs.confirm.mockReturnValue(true);
            if (action === 'start events') h.$('startBtn').click();
            if (action === 'reset publication') {
                reset.mockReturnValueOnce(stop.promise);
                h.$('resetBtn').click();
            }
            if (action.startsWith('cancel ')) {
                if (action === 'cancel game update') h.stubs.updateGame.mockReturnValueOnce(stop.promise);
                h.$('cancelBtn').click();
            }
            if (action === 'finish helper') commit.mockReturnValueOnce(stop.promise);
            if (action.startsWith('finish ')) {
                h.$('finish-btn').click();
                if (action === 'finish game') h.stubs.finishRead = stop.promise;
                h.$('sendEmailCheckbox').checked = true;
                h.submit();
            }
            await flush();
            expect(h.$('standard-tracker').inert).toBe(true);
            replace(h);
            await flush();
            const overlapping = change !== 'route' && ['cancel event delete', 'cancel aggregate delete', 'cancel game update'].includes(action);
            if (overlapping) expect(h.$('standard-tracker').inert).toBe(true);
            let next = !overlapping && armBusyFinish(h);
            const calls = Object.fromEntries(['getGame', 'getDocs', 'deleteDoc', 'updateGame', 'confirm', 'setTimeout']
                .map(key => [key, h.stubs[key].mock.calls.length]));
            const commits = commit.mock.calls.length;
            if (change === 'UID') stop.reject(Error('Old request refused'));
            else stop.resolve(action === 'cancel events' || action === 'start events' ? events :
                action === 'cancel aggregate query' ? totals : action === 'reset publication' ?
                    { homeScore: 0, liveResetEventId: 'late' } : { status: 'live' });
            await flush();
            for (const [key, count] of Object.entries(calls))
                expect(h.stubs[key]).toHaveBeenCalledTimes(count + Number(overlapping && ['getGame', 'getDocs'].includes(key)));
            if (overlapping) next = armBusyFinish(h);
            expect(commit).toHaveBeenCalledTimes(commits);
            expect(h.stubs.alert).not.toHaveBeenCalled();
            expect(h.navigations).toEqual([]);
            expect(h.$('standard-tracker').inert).toBe(true);
            expect(h.$('finish-modal').classList.contains('hidden')).toBe(false);
            expect(h.$('finish-form').querySelector('button[type=submit]').disabled).toBe(true);
            next.resolve({ status: 'cancelled' });
            await flush();
            expect(h.$('standard-tracker').inert).toBe(false);
        });

    it.each(['AI import', 'AI generation', 'mail delay'])('ignores a late %s callback', async phase => {
        const stop = deferred();
        const generateContent = vi.fn().mockReturnValue(stop.promise);
        const h = boot({
            getGameDayTeamContext: async () => eligible, getMyRsvp: async () => rsvp,
            isAISummaryEnabled: () => true, getApp: () => ({}),
            commitStandardTrackerFinishData: vi.fn().mockResolvedValue(undefined)
        });
        const sdk = { getAI: () => ({}), GoogleAIBackend: class {}, getGenerativeModel: () => ({ generateContent }) };
        h.stubs.loadAI.mockReturnValue(phase === 'AI import' ? stop.promise : Promise.resolve(sdk));
        await flush();
        h.$('finish-btn').click();
        if (phase === 'mail delay') {
            h.$('sendEmailCheckbox').checked = true;
            h.submit();
        } else h.$('generateAISummary').click();
        await flush();
        const oldTimer = h.stubs.setTimeout.mock.calls.at(-1)?.[0];
        replace(h);
        await flush();
        h.$('finish-btn').click();
        h.$('gameSummary').value = 'Replacement draft';
        if (phase === 'mail delay') {
            expect(h.stubs.clearTimeout).toHaveBeenCalledWith(2);
            oldTimer();
        } else if (change === 'UID') stop.reject(Error('Old AI refusal'));
        else stop.resolve(phase === 'AI import' ? sdk : { response: { text: () => 'Old AI output' } });
        await flush();
        expect(h.$('gameSummary').value).toBe('Replacement draft');
        expect(h.$('aiSummaryLoading').classList.contains('hidden')).toBe(true);
        if (phase === 'AI import') expect(generateContent).not.toHaveBeenCalled();
        expect(h.navigations).toEqual(phase === 'mail delay' ? [expect.stringMatching(/^mailto:/)] : []);
        expect(h.stubs.alert).not.toHaveBeenCalled();
    });
});

function transactionStore({ pauseRead, pauseCommit, gap } = {}) {
    const records = new Map(['a', 'b'].map(id => ['teams/t/games/' + id, { opponent: 'Synthetic opponent ' + id, status: 'scheduled', homeScore: 4, awayScore: 3 }]));
    const mutations = [], reads = [], commits = [], attempts = [];
    let counter = 0;
    return { records, mutations, reads, commits, attempts, run: vi.fn(async (_db, callback) => {
        const number = ++counter;
        const pending = [];
        const tx = {
            async get(ref) {
                if (this !== tx) throw Error('Unexpected SDK receiver');
                reads.push([number, ref.path]);
                if (number === 1 && reads.length === 1 && pauseRead) await pauseRead.promise;
                return snapshot(ref, records.get(ref.path));
            },
            update(ref, value) {
                if (this !== tx) throw Error('Unexpected SDK receiver');
                mutations.push([number, ref.path]);
                pending.push(() => records.set(ref.path, { ...records.get(ref.path), ...value }));
            },
            set(ref, value) {
                if (this !== tx) throw Error('Unexpected SDK receiver');
                mutations.push([number, ref.path]);
                pending.push(() => records.set(ref.path, value));
            },
            delete(ref) {
                if (this !== tx) throw Error('Unexpected SDK receiver');
                mutations.push([number, ref.path]);
                pending.push(() => records.delete(ref.path));
            }
        };
        attempts.push(() => callback(tx)); // The SDK may rerun the exact callback.
        await callback(tx);
        if (number === 1 && pauseCommit) await pauseCommit.promise;
        pending.forEach(apply => apply());
        commits.push(pending.length);
        if (number === 1 && gap) await gap.promise;
    }) };
}

it('preserves current and legacy jersey numbers when Standard Finish saves the roster', async () => {
    const store = transactionStore();
    const cases = [
        [{ num: '23' }, '23'],
        [{ number: null, num: '23' }, '23'],
        [{ number: '7' }, '7'],
        [{ number: '7', num: '23' }, '7'],
        [{ number: 0, num: '23' }, 0],
        [{ number: '', num: '23' }, ''],
        [{ num: 0 }, 0],
        [{ num: null }, ''],
        [{}, '']
    ];
    const players = cases.map(([fields], index) => ({
        id: `p${index + 1}`, name: `Synthetic player ${index + 1}`, ...fields
    }));
    const h = boot({ getPlayers: async () => players, runTransaction: store.run });
    await flush();
    h.$('finish-btn').click();
    await flush();
    h.submit();
    await flush();

    expect(h.stubs.alert).not.toHaveBeenCalled();
    expect(store.records.get('teams/t/games/a').status).toBe('completed');
    expect(players.map(({ id }) =>
        store.records.get(`teams/t/games/a/aggregatedStats/${id}`)?.playerNumber
    )).toEqual(cases.map(([, jersey]) => jersey));
});

describe.each(['Finish', 'Reset'])('real %s helper transaction ownership', action => {
    it.each(['read', 'SDK commit', 'between chunks'])('guards a retired callback at the %s boundary and rejects retries', async boundary => {
        const hold = deferred();
        const store = transactionStore({
            pauseRead: boundary === 'read' && hold,
            pauseCommit: boundary === 'SDK commit' && hold,
            gap: boundary === 'between chunks' && hold
        });
        const h = boot({ runTransaction: store.run, getGameDayTeamContext: async () => eligible, getMyRsvp: async () => rsvp });
        await flush();
        h.stubs.confirm.mockReturnValue(true);
        if (action === 'Finish') {
            h.$('startBtn').click();
            await h.window.incrementStat('p1', 'pts', 1, false);
            h.$('finish-btn').click();
            h.submit();
        } else h.$('resetBtn').click();
        await flush();
        const readCount = boundary !== 'read' ? 2 : 1;
        expect(store.reads).toEqual(Array(readCount).fill([1, 'teams/t/games/a']));
        const count = store.mutations.length;
        const listCount = h.stubs.getDocs.mock.calls.length;
        h.route('b');
        await flush();
        await expect(store.attempts[0]()).rejects.toThrow('Tracker visit ended');
        hold.resolve();
        await flush();
        expect(store.run).toHaveBeenCalledTimes(1);
        expect(store.reads).toHaveLength(readCount);
        expect(store.mutations).toHaveLength(count);
        expect(store.commits).toHaveLength(boundary === 'read' ? 0 : 1);
        expect(h.stubs.getDocs.mock.calls.slice(listCount)).toEqual([['teams/t/games/b/aggregatedStats']]);
        expect(store.records.get('teams/t/games/b')).toMatchObject({ status: 'scheduled', homeScore: 4, awayScore: 3 });
        expect(store.records.get('teams/t/games/a')).toMatchObject({ status: 'scheduled',
            homeScore: action === 'Reset' && boundary !== 'read' ? 0 : 4 });
        expect(h.navigations).toEqual([]);
        expect(h.stubs.alert).not.toHaveBeenCalled();
    });
});

it('writes only the replacement public draft after an old private read settles on the same game', async () => {
    const prior = deferred();
    let switched = false;
    const store = transactionStore();
    store.records.set('teams/t/games/a', { opponent: 'Synthetic', homeScore: 4, awayScore: 3, statTrackerConfigId: 'assigned' });
    store.records.set('teams/t/statTrackerConfigs/assigned', publicCatalog[0]);
    store.records.set('teams/t/games/a/aggregatedStats/p1', { stats: { pts: 4, reb: 0 } });
    const h = boot({
        getGame: vi.fn(async () => ({ opponent: 'Synthetic', homeScore: 4, awayScore: 3, statTrackerConfigId: 'assigned' })),
        getGameDayTeamContext: async () => eligible, getMyRsvp: async () => rsvp,
        getConfigs: vi.fn().mockResolvedValueOnce(privateCatalog).mockResolvedValue(publicCatalog),
        getDocs: vi.fn(async path => path.endsWith('/privatePlayerStats') ? (!switched ? prior.promise : snap([])) :
            snap([row('p1', { stats: { pts: 4, reb: 0 } })])),
        runTransaction: store.run
    });
    await flush();
    switched = true;
    h.switchTo('next');
    await flush();
    prior.resolve(snap([row('p1', { stats: { effort: 77 } })]));
    await flush();
    expect(h.$('stat-p1-effort')).toBeNull();
    h.$('startBtn').click();
    await h.window.incrementStat('p1', 'reb', 1, false);
    h.$('finish-btn').click();
    h.submit();
    await flush();
    expect(store.records.get('teams/t/games/a')).toMatchObject({ completedBy: 'next', status: 'completed', homeScore: 4 });
    expect(store.records.get('teams/t/games/a/aggregatedStats/p1').stats).toEqual({ pts: 4, reb: 1 });
    expect(store.records.has('teams/t/games/a/privatePlayerStats/p1')).toBe(false);
});

it('blocks input before the auth listener and ignores out-of-order enrichment', async () => {
    const h = boot({ getGameDayTeamContext: async () => eligible, getMyRsvp: async () => rsvp });
    await flush();
    h.$('startBtn').click();
    await h.window.incrementStat('p1', 'pts', 1, false);
    const stale = h.auth.currentUser;
    h.auth.currentUser = { uid: 'next' };
    await h.window.incrementStat('p1', 'pts', 1, false);
    h.submit();
    expect(h.$('home-score').textContent).toBe('5');
    expect(h.stubs.getGame).toHaveBeenCalledTimes(1);
    h.raw();
    h.deliver(stale);
    h.deliver(null);
    expect(h.$('game-title').textContent).toBe('Loading...');
    expect(h.$('standard-tracker').inert).toBe(true);
    expect(h.navigations).toEqual([]);
    expect(h.stubs.getGame).toHaveBeenCalledTimes(1);
    h.deliver(h.auth.currentUser);
    await flush();
    expect(h.$('home-score').textContent).toBe('4');
    expect(h.$('standard-tracker').inert).toBe(false);
    expect(h.window.history.length).toBe(2); // Same accepted URL, no extra sentinel.
});

it('keeps the clock, log, new opponent and Finish action across same-user checks', async () => {
    const h = boot({ commitStandardTrackerFinishData: vi.fn().mockResolvedValue(undefined) });
    await flush();
    h.$('startBtn').click();
    h.$('addOpponentBtn').click();
    const period = h.window.document.querySelector('.period-btn[data-period=Q2]');
    period.click();
    const interval = h.stubs.setInterval.mock.calls[0][0];
    const started = h.window.Date.now();
    h.window.Date.now = () => started + 5000;
    interval();
    await h.window.incrementStat('p1', 'pts', 1, false);
    h.$('undoLastBtn').click();
    await flush();
    const log = h.$('gameLog').textContent;
    const rows = [...h.$('opponentTableBody').rows];
    const finishRead = armBusyFinish(h);
    h.repeat();
    h.repeat();
    await flush();
    expect(h.$('gameLog').textContent).toBe(log);
    expect(h.$('timer').textContent).toBe('00:05');
    expect([...h.$('opponentTableBody').rows]).toEqual(rows);
    expect(period.classList.contains('font-bold')).toBe(true);
    expect(h.stubs.setInterval).toHaveBeenCalledTimes(1);
    expect(h.window.history.length).toBe(2);
    h.submit();
    finishRead.resolve({ status: 'scheduled' });
    await flush();
    expect(h.stubs.commitStandardTrackerFinishData).toHaveBeenCalledTimes(1);
    expect(h.stubs.commitStandardTrackerFinishData).toHaveBeenCalledWith(expect.objectContaining({
        currentUserUid: 'scorer', teamId: 't', gameId: 'a', expectedEpoch: '',
        finalHome: 4, finalAway: 3
    }));
});

it('keeps the established missing-assignment controls and reverses the original entry across a note edit', async () => {
    const h = boot({
        getGame: async () => ({ homeScore: 4, awayScore: 3, statTrackerConfigId: 'missing' }),
        getDocs: async path => snap(path.endsWith('/aggregatedStats') ? [row('p1', { stats: { pts: 4, reb: 0, legacy: 8 } })] : [])
    });
    await flush();
    h.$('startBtn').click();
    await h.window.incrementStat('p1', 'pts', 1, false);
    expect(h.$('home-score').textContent).toBe('5');
    const undo = h.window.undoLogEntry(0);
    h.$('notes-p1').value = 'Later observation';
    h.window.updatePlayerNote('p1', 'Later observation');
    h.window.logPlayerNote('p1');
    await undo;
    expect(h.$('gameLog').textContent).toContain('Later observation');
    expect(h.$('home-score').textContent).toBe('4');
    h.stubs.confirm.mockReturnValue(true);
    await h.window.decrementStat('p1', 'pts', false);
    expect(h.$('home-score').textContent).toBe('1');
    await h.window.incrementStat('p1', 'ast', 1, false);
    expect(h.$('stat-p1-ast').textContent).toBe('0');
    expect(h.$('player-stat-status').textContent).toContain('Check the stat configuration');
});

it('keeps completion latched when the optional mail handoff fails', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    const recipient = vi.fn(() => { throw Error('Mail unavailable'); });
    const h = boot({ commitStandardTrackerFinishData: commit, resolveSummaryRecipient: recipient });
    await flush();
    h.$('finish-btn').click();
    h.$('sendEmailCheckbox').checked = true;
    h.submit();
    h.submit();
    await flush();
    h.submit();
    await flush();
    expect(commit).toHaveBeenCalledOnce();
    expect(recipient).toHaveBeenCalledOnce();
    expect(h.navigations).toEqual(['game.html#teamId=t&gameId=a']);
    expect(h.stubs.alert).not.toHaveBeenCalled();
});
