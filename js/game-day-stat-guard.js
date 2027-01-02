import { buildPlayerStatPolicy, canUsePlayerStatRoute, checkPlayerStatFreshness } from './player-stat-visibility.js?v=3';
import { getLiveStatsEpoch, liveStatsMatchEpoch, liveStatsMetadata, readLiveStats, readLiveStatsForWrite } from './live-aggregate-stats.js?v=2';
import { decodeSharedGameSyntheticId } from './shared-games.js?v=2';
import { readRecord, queryRows, reserved, segment } from './game-day-requested-game.js?v=1';
import { isLegacyTrackingEngine } from './tracking-engine.js?v=1';
import { isTeamActive } from './team-visibility.js?v=2';

const unavailable = 'Player stats unavailable. Reload to retry.';
const loading = 'Loading player stats…';
const conflict = 'Check the stat configuration before saving.';
const plain = value => value && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value));
const checking = 'Checking saved stats…';
const validId = id => segment(id) && id.trim() === id && !/^__.*__$|[\u0000-\u001f\u007f-\u009f]|[\ud800-\udfff]/u.test(id)
    && new TextEncoder().encode(id).length <= 1500;
const safe = key => key.trim() && !/^__.*__$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key);
const same = (a, b) => Object.is(a, b) || (plain(a) && plain(b) || Array.isArray(a) && Array.isArray(b)
    ? Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k]))
    : a?.isEqual?.(b) === true);
function requireValid(ok) {
    if (!ok) throw new Error(unavailable);
}

function record(snap, path, identity, optional = false) {
    const id = path.split('/').at(-1);
    const data = readRecord(snap, path, id, optional);
    if (data) requireValid(Object.entries({ path, id, ...identity }).every(([k, v]) => !Object.hasOwn(data, k) || data[k] === v));
    return data;
}

function layout(config) {
    const policy = buildPlayerStatPolicy(config ?? {});
    const pairs = [], notices = new Set();
    if (!policy.ok) return { pairs, notices: [conflict] };
    const columns = (config === null ? ['Goals', 'Assists'] : config.columns ?? []).map(raw => {
        const label = raw.trim();
        return { label, key: label.toLowerCase().replace(/\s+/g, '_') };
    });
    if (!columns.length) notices.add('No stats configured.');
    for (const pair of columns) {
        if (!safe(pair.key) || !safe(pair.label) || columns.some(c => c !== pair && c.key === pair.key)) notices.add(conflict);
        else if (canUsePlayerStatRoute(policy, [pair], 'public').ok) pairs.push(pair);
        else notices.add(canUsePlayerStatRoute(policy, [pair], 'adapted').ok ? 'Private player stats require the full tracker.' : conflict);
    }
    return { pairs, notices: [...notices] };
}

// Validate before the shared readers filter data. Only a proven older epoch can replace a nonempty map.
function counter(row, game, { key, label }, delta = 0) {
    const tag = row?.liveStatsEpoch;
    if (row) {
        requireValid(plain(row.stats) && Object.entries(row.stats).every(([k, n]) => safe(k) && Number.isFinite(n)));
        if (Object.hasOwn(row, 'liveStatsVersion') || Object.hasOwn(row, 'liveStatsEpoch')) {
            const time = Number(tag?.slice(5));
            requireValid(row.liveStatsVersion === 1 && (tag === '' || getLiveStatsEpoch(game) &&
                (tag.startsWith('id:') && validId(tag.slice(3)) || time > 0 && Number.isFinite(time) && tag === 'time:' + time)));
        } else requireValid(!getLiveStatsEpoch(game) || !Object.keys(row.stats).length);
    }
    const stats = (delta ? readLiveStatsForWrite : readLiveStats)(row ?? {}, game);
    const n = Object.hasOwn(stats, key) ? stats[key] : Object.hasOwn(stats, label) ? stats[label] : 0;
    requireValid(Number.isSafeInteger(n) && Number.isSafeInteger(n + delta));
    return n + delta;
}

export function createGameDayStats({ state, current, canEdit = current, session, firebase, api, sdk, document }) {
    const { teamId, gameId, user: { uid } } = state;
    const { db, auth, collection, onSnapshot, runTransaction } = firebase;
    const { doc, FieldPath, getDocFromServer } = sdk;
    const shared = decodeSharedGameSyntheticId(gameId);
    const gamePath = shared || 'teams/' + teamId + '/games/' + gameId;
    const rowsPath = gamePath + '/aggregatedStats';
    const [table, undo, status] = ['stats-player-table', 'stats-undo', 'stats-status'].map(id => document.getElementById(id));
    let scope, generation = 0, disposed = false, focus, message, lock, last, revision;
    const stops = [], fresh = [];
    const active = () => !disposed && current() && uid === auth.currentUser?.uid && state.teamId === teamId && state.gameId === gameId;
    const visible = () => state.mode === 'gameday' && state.gameViewTab === 'stats';
    const ready = () => scope?.rows && fresh.every(Boolean) && active();
    function players() {
        const going = state.rsvpBreakdown?.going?.map(p => p.playerId);
        return state.players.filter(p => p.active !== false && (!going?.length || going.includes(p.id)))
            .sort((a, b) => (parseInt(a.number) || 999) - (parseInt(b.number) || 999));
    }
    const matches = (p, t) => p && p.active !== false && p.name === t.playerName && String(p.number ?? '') === t.playerNumber;
    const eligible = t => scope === t.scope && scope.pairs.includes(t.pair) && matches(players().find(p => p.id === t.playerId), t)
        && canUsePlayerStatRoute(buildPlayerStatPolicy(scope.config ?? {}), [t.pair], 'public').ok;
    const writable = game => isLegacyTrackingEngine(game.trackingEngine) && !game.badgeScoreControl && !game.isPublicProjection && !game.isSharedGame;
    const shape = game => [game.statTrackerConfigId, game.trackingEngine, game.badgeScoreControl, getLiveStatsEpoch(game), writable(game)];
    const pathRef = path => doc(db, path);

    // Each observer owns its descendants: game -> raw config -> complete public collection.
    function cancel() {
        clearTimeout(lock?.timer);
        lock = message = null;
    }
    function reset(depth) {
        stops.splice(depth).forEach(stop => stop());
        fresh.length = depth;
        cancel();
        scope = last = null;
        if (depth < 2) revision = null;
        generation++;
    }
    function watch(depth, ref, receive) {
        const fail = () => {
            if (active() && stops[depth] === stop) { reset(depth); message = unavailable; render(); }
        };
        const stop = onSnapshot(ref, { includeMetadataChanges: true }, snap => {
            if (!active() || stops[depth] !== stop) return;
            try {
                fresh[depth] = !(snap.metadata?.fromCache || snap.metadata?.hasPendingWrites);
                if (fresh[depth]) receive(snap);
                else if (scope && (depth !== 2 || !lock || snap.metadata.fromCache)) scope.grant = null;
                render();
                activate();
            } catch {
                reset(depth === 2 ? depth : depth + 1);
                message = unavailable;
                render();
            }
        }, fail);
        stops[depth] = stop;
    }
    function configure(game, configId, configPath, config) {
        if (scope && same(config, scope.config)) return;
        reset(2);
        scope = { uid, session, generation, teamId, gameId, gamePath, game, configId, configPath, config,
            epoch: getLiveStatsEpoch(game), ...layout(config) };
        watch(2, collection(db, rowsPath), snap => {
            requireValid(snap.query?.path === rowsPath);
            scope.rows = new Map(queryRows(snap).map(d => [d.id, record(d, rowsPath + '/' + d.id, { playerId: d.id, teamId, gameId: shared ? shared.split('/').at(-1) : gameId })]));
        });
    }
    function select(snap) {
        const id = gamePath.split('/').at(-1);
        const game = record(snap, gamePath, shared ? { gameId: id } : { teamId, gameId });
        requireValid(!shared || [game.homeTeamId, game.awayTeamId].includes(teamId));
        const configId = Object.hasOwn(game, 'statTrackerConfigId') ? game.statTrackerConfigId : null;
        requireValid(configId === null || validId(configId));
        requireValid(game.liveResetEventId == null ? game.liveResetAt == null || getLiveStatsEpoch(game) : validId(game.liveResetEventId));
        if (same(revision, shape(game))) return;
        reset(1);
        revision = shape(game);
        if (configId === null) { fresh[1] = true; configure(game, null, null, null); return; }
        const path = 'teams/' + teamId + '/statTrackerConfigs/' + configId;
        watch(1, pathRef(path), s => configure(game, configId, path, record(s, path, { configId, teamId, statTrackerConfigId: configId })));
    }

    async function verify(s, owns, read = getDocFromServer, target) {
        const valid = () => scope === s && owns() && ready() && (!target || eligible(target));
        requireValid(valid());
        const team = await api.getDelegatedTeamContext(teamId, gameId).catch(error =>
            error.code?.endsWith('permission-denied') ? null : Promise.reject(error));
        requireValid(valid());
        const grant = team?.delegatedAccess;
        if (!(team?.id === teamId && team.isDelegatedTeamContext === true && !team.isPublicProjection && team.active === true &&
            team.archived === false && isTeamActive(team) && grant?.full === true && grant.classicStatsManager === true)) {
            s.grant = false;
            last = null;
            throw new Error(unavailable);
        }
        async function exact(path) {
            const snap = await read(pathRef(path));
            const data = readRecord(snap, path, snap.id);
            requireValid(path === gamePath ? same(shape(data), shape(s.game)) && writable(data) : same(data, s.config));
            return { path: snap.ref.path, id: snap.id, data, exists: snap.exists(), metadata: snap.metadata, source: 'server', full: true };
        }
        const result = await checkPlayerStatFreshness(s, { current: () => valid() ? s : null, readGame: exact, readConfig: exact, getLiveStatsEpoch });
        requireValid(valid() && result === (s.configId === null ? 'unassigned' : 'ready'));
        if (!target) return;
        const { playerId } = target;
        const playerPath = 'teams/' + teamId + '/players/' + playerId;
        const player = record(await read(pathRef(playerPath)), playerPath, { teamId, playerId });
        requireValid(valid() && matches(player, target));
        const ref = pathRef(rowsPath + '/' + playerId);
        const row = record(await read(ref), ref.path, { playerId, gameId, teamId }, true);
        requireValid(valid());
        counter(row, s.game, target.pair);
        return { row, ref };
    }
    async function activate() {
        const s = scope;
        if (!ready() || shared || !writable(s.game) || s.grant != null || lock || !s.pairs.length) return;
        const ticket = s.grant = {};
        const owns = () => scope === s && s.grant === ticket && active();
        try {
            const observed = s.rows;
            const result = await verify(s, owns, getDocFromServer, s.reconcile);
            if (owns()) {
                if (result && observed === s.rows) observed.set(s.reconcile.playerId, result.row);
                s.grant = true;
                s.reconcile = null;
                if (message === checking) message = '';
            }
        } catch {
            if (owns()) { s.grant = false; message = unavailable; }
        }
        if (active() && scope === s) render();
    }

    async function act(t, reversing) {
        if (!canEdit()) return;
        if (!ready() || !visible() || lock || scope.grant !== true || !eligible(t) || reversing && last !== t) return;
        const op = lock = { target: t }, s = scope;
        const owns = () => active() && canEdit() && lock === op;
        const { playerName, playerNumber, playerId, pair } = t;
        const period = state.activePeriodGD;
        message = '';
        render();
        function finish(text, reconcile = false) {
            if (!owns()) return;
            cancel();
            message = text;
            if (reconcile && s.grant !== false) { s.grant = null; s.reconcile = t; }
            render();
            activate();
        }
        let staged = false;
        try {
            await runTransaction(db, async tx => {
                const { row, ref } = await verify(s, owns, ref => tx.get(ref), t);
                const stats = { [pair.key]: counter(row, s.game, pair, reversing ? -1 : 1) };
                const currentRow = row && liveStatsMatchEpoch(row, s.game);
                requireValid(!reversing || currentRow);
                const field = currentRow ? new FieldPath('stats', pair.key) : 'stats';
                requireValid(owns() && ready() && eligible(t) && s.grant === true && (!reversing || last === t));
                tx.set(ref, { playerName, playerNumber, stats, ...liveStatsMetadata(s.game) },
                    { mergeFields: ['playerName', 'playerNumber', field, 'liveStatsEpoch', 'liveStatsVersion'] });
                staged = true;
            }, { maxAttempts: 1 });
        } catch {
            if (!owns()) return;
            if (staged) last = null;
            return finish(staged ? checking : reversing ? 'Undo not saved. Try again.' : 'Stat not saved. Try again.', staged);
        }
        if (!owns()) return;
        last = reversing || !eligible(t) ? null : t;
        if (!last) return finish('');
        message = 'Stat saved. Live update pending.';
        render();
        op.timer = setTimeout(() => finish('Stat saved. Live update not confirmed.', true), 8000);
        try {
            const { row } = await verify(s, owns, getDocFromServer, t);
            requireValid(owns() && ready() && eligible(t) && row && liveStatsMatchEpoch(row, s.game));
            await api.broadcastLiveEvent(teamId, gameId, { type: 'stat', playerId, playerName, stat: pair.label, value: 1, period });
            finish('');
        } catch { finish('Stat saved. Live update failed.', true); }
    }

    function render() {
        if (!active()) return;
        const focused = document.activeElement;
        if (!visible()) focus = null;
        else if (focused !== document.body) focus = focused?.dataset?.cell;
        table.querySelectorAll('button').forEach(b => b.disabled = true);
        table.replaceChildren();
        undo.disabled = true;
        const s = scope;
        if (lock && !eligible(lock.target)) cancel();
        const notices = new Set([message, ...(s?.notices ?? [])]);
        const pairs = ready() ? s.pairs : [];
        if (!ready() && !message) notices.add(loading);
        if (s?.grant === false) notices.add(unavailable);
        const roster = players();
        if (!roster.length) notices.add('No players available.');
        const enabled = ready() && s.grant === true && !lock && visible();
        if (last && !eligible(last)) last = null;
        function append(parent, className, text = '', tag = 'div') {
            const node = Object.assign(document.createElement(tag), { className, textContent: text });
            parent.append(node);
            return node;
        }
        const header = append(table, 'flex items-center px-4 py-2 bg-gray-50 text-xs text-gray-500 font-semibold gap-2');
        append(header, 'flex-1', 'Player');
        for (const { label } of pairs) append(header, 'text-center', label).style.width = '52px';
        for (const p of roster) {
            const line = append(table, 'flex items-center px-4 py-3 gap-2 border-b border-gray-50 hover:bg-gray-50');
            const playerName = p.name, playerNumber = String(p.number ?? '');
            append(line, 'flex-1 min-w-0 text-sm font-semibold text-gray-900 truncate', (playerNumber ? '#' + playerNumber + ' ' : '') + playerName);
            for (const pair of pairs) {
                const cell = append(line, 'text-center');
                cell.style.minWidth = '52px';
                const t = { scope: s, playerId: p.id, playerName, playerNumber, pair };
                try {
                    requireValid(validId(p.id) && typeof playerName === 'string' && roster.filter(r => r.id === p.id).length === 1);
                    const value = counter(s.rows.get(p.id), s.game, pair);
                    if (shared || !writable(s.game) || s.grant === false) { cell.textContent = value; continue; }
                    const b = append(cell, 'stat-btn w-12 h-11 rounded-xl bg-gray-100 text-gray-800 hover:bg-primary-100 hover:text-primary-700 active:scale-95 transition-all font-bold', value, 'button');
                    b.dataset.cell = JSON.stringify([p.id, pair.key]);
                    b.setAttribute('aria-label', playerName + ' ' + pair.label + ' ' + value);
                    b.disabled = !enabled || !Number.isSafeInteger(value + 1);
                    b.onclick = () => !b.disabled && table.contains(b) && act(t, false);
                    if (focus === b.dataset.cell && !b.disabled) b.focus({ preventScroll: true });
                    if (last?.playerId === p.id && last.pair === pair && s.rows.has(p.id)) {
                        const token = last;
                        undo.disabled = !enabled || !Number.isSafeInteger(value - 1);
                        undo.onclick = () => !undo.disabled && act(token, true);
                    }
                } catch { notices.add(unavailable); }
            }
        }
        status.textContent = [...notices].filter(Boolean).join(' ');
    }
    try {
        requireValid(validId(teamId) && (shared || !reserved(gameId) && validId(gameId)));
        watch(0, pathRef(gamePath), select);
    } catch { message = unavailable; }
    render();
    return { render, dispose() {
        reset(0);
        disposed = undo.disabled = true;
        table.querySelectorAll('button').forEach(b => b.disabled = true);
        table.replaceChildren();
        status.textContent = '';
    } };
}
