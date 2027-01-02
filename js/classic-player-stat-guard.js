import { buildPlayerStatPolicy, canUsePlayerStatRoute, checkPlayerStatFreshness } from './player-stat-visibility.js?v=3';
import { normalizeStatTrackerConfig, getPrivatePlayerStatIds, splitPlayerStatsByVisibility } from './stat-leaderboards.js?v=11';
import { getLiveStatsEpoch, liveStatsMatchEpoch, readLiveStatsForWrite } from './live-aggregate-stats.js?v=2';
import { getTeamScorePair } from './season-record.js';
import { shouldMirrorSharedGame } from './shared-schedule-sync.js?v=7';

const unavailable = 'Player stats unavailable. Reload to retry.';
const incompatible = 'Check the stat configuration before saving.';
const review = 'Check saved stats before continuing. Reload the game.';
const lanes = new Map();
let sequence = 0;
function requireEvidence(ok, message = unavailable) {
    if (!ok) throw Error(message);
}
const safe = key => typeof key === 'string' && !!key.trim() && !['constructor', '__proto__', 'prototype'].includes(key);
const record = data => data && Object.getPrototypeOf(data) === Object.prototype;
// Keep immutable SDK values intact (timestamps, references, bytes); copy only containers.
function capture(value) {
    if (Array.isArray(value)) return value.map(capture);
    if (record(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, capture(v)]));
    return value;
}
function equal(a, b) {
    if (Object.is(a, b)) return true;
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
    if (record(a)) return record(b) && Object.keys(a).length === Object.keys(b).length &&
        Object.keys(a).every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
    if (a?.firestore && a.path) return a.firestore === b?.firestore && a.path === b.path;
    return !!a?.isEqual?.(b);
}
const finishFields = ['status', 'liveStatus', 'homeScore', 'awayScore', 'summary', 'opponentStats', 'opponent', 'completedBy', 'completedAt'];
function checkGame(game, target) {
    requireEvidence(finishFields.every(key => Object.hasOwn(game, key) === Object.hasOwn(target, key)
        && equal(game[key], target[key])), review);
}
function complete(snapshot) {
    requireEvidence(snapshot.metadata?.fromCache === false && snapshot.metadata.hasPendingWrites === false
        && !snapshot.partial && !snapshot.isPartial && snapshot.full !== false);
}
function identity(data, fields) {
    requireEvidence(record(data) && Object.entries(fields).every(([key, value]) =>
        !Object.hasOwn(data, key) || data[key] === value));
}

// A pending SDK delete can disappear from the local query before server settlement.
// Keep this fence across visit replacement; never time out a dispatched mutation.
function laneFor(path) {
    if (!lanes.has(path)) lanes.set(path, { pending: new Set(), version: 0 });
    return lanes.get(path);
}

export function pendingClassicWrites(teamId, gameId) {
    const pending = lanes.get(`teams/${teamId}/games/${gameId}`)?.pending;
    return pending?.size ? Promise.allSettled([...pending]) : null;
}

export function createClassicGuard({ teamId, gameId, uid, active, status, beta = false, live,
    isCancelledGame, onCancelled, db, doc, collection, getDocFromServer, getDocsFromServer, getCountFromServer, runTransaction, resetStandardTrackerData }) {
    const gamePath = `teams/${teamId}/games/${gameId}`;
    const lane = laneFor(gamePath);
    const session = String(++sequence);
    let expected, configPath, configId, raw, policy, controls, privateIds, legacy, baseline;
    let effective, assignment, selected;
    const conflicts = new Set();
    async function selection(game) {
        if (assignment) return assignment;
        const path = `teams/${teamId}/statTrackerConfigs`;
        const catalog = live.query(collection(db, path), live.orderBy('name'));
        const rows = await read(() => getDocsFromServer(catalog));
        complete(rows);
        requireEvidence(rows.query === catalog && rows.size === rows.docs.length && rows.empty === !rows.size);
        const originals = new Map();
        const configs = rows.docs.map(row => {
            complete(row);
            const data = row.data();
            requireEvidence(row.ref.firestore === catalog.firestore && row.exists() && safe(row.id) && !originals.has(row.id) && !row.id.includes('/') &&
                row.ref.path === path + '/' + row.id && Object.hasOwn(data, 'name') &&
                !data.partial && !data.isPartial && data.full !== false);
            originals.set(row.id, data);
            return normalizeStatTrackerConfig({ ...data, id: row.id });
        });
        const id = live.resolveLiveStatConfig({ configs, team: live.team, game })?.id ?? null;
        selected = capture(originals.get(id));
        return id;
    }
    function samePolicy(config, other) {
        return ['baseType', 'columns', 'scoringColumn', 'statDefinitions'].every(k => equal(config?.[k], other?.[k]));
    }
    const checked = new Map();
    let generation = 0, pending = 0, tail = Promise.resolve(), uncertain = false, refreshFailed = false;
    const assert = () => requireEvidence(active(), 'Tracker visit ended.');
    const show = message => { if (active()) status.textContent = message; };
    function fail(error) {
        refreshFailed = true;
        show(uncertain ? review : error?.message === incompatible ? incompatible : unavailable);
    }
    function write(start) {
        assert();
        lane.version++;
        const task = Promise.resolve().then(() => { assert(); return start(); });
        lane.pending.add(task);
        return task.finally(() => { lane.pending.delete(task); lane.version++; });
    }
    async function read(start) {
        assert();
        const version = lane.version;
        let timer;
        try {
            const result = await Promise.race([start(), new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error(unavailable)), 10000);
            })]);
            assert();
            requireEvidence(version === lane.version);
            return result;
        } finally { clearTimeout(timer); }
    }
    async function exact(path, tx) {
        const ref = doc(db, path);
        const snap = await read(() => tx ? tx.get(ref) : getDocFromServer(ref));
        const id = path.split('/').at(-1);
        requireEvidence(snap.ref.path === path && snap.id === id);
        if (!tx || snap.metadata) complete(snap);
        if (live) requireEvidence(snap.ref.firestore === ref.firestore);
        const exists = snap.exists();
        const data = snap.data();
        if (exists) requireEvidence(exists === true && !data.partial && !data.isPartial && data.full !== false);
        if (exists) identity(data, { id, path, teamId: path.split('/')[1],
            ...(path === configPath ? { configId: id, statTrackerConfigId: id } : { gameId: id }) });
        else requireEvidence(exists === false && data === undefined && path === configPath);
        return { data, path, id, exists, metadata: snap.metadata, full: true, source: 'server' };
    }
    function match(game, target, patch = {}) {
        const fields = ['type', 'status', 'liveStatus', 'trackingEngine', 'scoreOrientation', 'isHome',
            'sharedScheduleSourceTeamId', 'statTrackerConfigId', 'liveResetEventId', 'liveResetAt'];
        if (live) fields.push('sport', 'homeScore', 'awayScore', 'opponentStats', 'liveStartedAt', 'sharedScheduleId', 'sharedScheduleOpponentGameId');
        const orientation = data => getTeamScorePair({ ...data, homeScore: 1, awayScore: 2 }).teamScore;
        requireEvidence(orientation(game) === orientation(target) && fields.every(key => equal(game[key], target[key])) &&
            Object.keys(patch).every(key => equal(game[key], patch[key])), incompatible);
    }
    async function verify(target = expected, patch = {}, tx, finishCheck) {
        if (live) {
            const team = await read(live.getTeam);
            requireEvidence(team?.id === teamId && team.delegatedAccess?.scorekeeping === true && team.sport === live.team.sport);
            requireEvidence(await selection(target) === configId && (assignment || samePolicy(selected, raw)), incompatible);
        }
        const game = await exact(gamePath, tx);
        finishCheck?.(game.data);
        match(game.data, target, patch);
        const config = configPath ? await exact(configPath, tx) : null;
        if (live) requireEvidence(samePolicy(config?.data, raw), incompatible);
        if (finishCheck) requireEvidence(equal(config?.data?.scoringColumn, raw?.scoringColumn), incompatible);
        requireEvidence(equal(config?.data?.columns, raw?.columns) &&
            (config?.data?.scoringColumn ?? null) === (raw?.scoringColumn ?? null) &&
            equal(config?.data?.statDefinitions, raw?.statDefinitions) && !!config?.exists === !!raw, incompatible);
        // A held config response must not carry an old game into the next edit.
        if (configPath && !tx) {
            const latest = await exact(gamePath);
            finishCheck?.(latest.data);
            match(latest.data, target, patch);
        }
        if (!tx && !legacy && !live) {
            const scope = { uid, session, generation, teamId, gameId, gamePath, configId, configPath,
                epoch: getLiveStatsEpoch(target), config: raw };
            const result = await checkPlayerStatFreshness(scope, {
                current: () => active() && scope, readGame: () => game, readConfig: () => config, getLiveStatsEpoch
            });
            requireEvidence(result === (configPath ? 'ready' : 'unassigned'), incompatible);
        }
        assert();
        return game.data;
    }
    async function inventory(ref) {
        const path = ref.path;
        const [list, count] = await read(() => Promise.all([getDocsFromServer(ref), getCountFromServer(ref)]));
        complete(list);
        if (live) requireEvidence(list.query === ref && count.query === ref);
        requireEvidence(list.query.path === path && count.query.path === path && Array.isArray(list.docs)
            && list.size === list.docs.length && list.size === count.data().count && list.empty === !list.size);
        const seen = new Set();
        for (const row of list.docs) {
            complete(row);
            requireEvidence(row.exists() && safe(row.id) && !row.id.includes('/') && !seen.has(row.id)
                && row.ref.path === path + '/' + row.id);
            if (live) requireEvidence(row.ref.firestore === ref.firestore);
            seen.add(row.id);
            const data = row.data();
            identity(data, { teamId, gameId, path: row.ref.path, ...(!path.endsWith('/events') && { id: row.id, playerId: row.id }) });
            requireEvidence(!data.partial && data.full !== false);
        }
        return list;
    }
    const list = name => inventory(collection(db, gamePath + '/' + name));
    // Group emitted competitors, not roster rows. Both the button spelling and
    // the direct stored key must survive the tracker's actual split unchanged.
    function destination(key) {
        const { publicStats, privateStats } = splitPlayerStatsByVisibility(effective, { [key]: 1 });
        return Object.keys(privateStats)[0] || Object.keys(publicStats)[0];
    }
    function compatible(key) {
        if (!checked.has(key)) checked.set(key, checkBinding(key));
        return checked.get(key);
    }
    function checkBinding(key) {
        if (!safe(key) || (beta && key === 'time')) return false;
        const target = destination(key);
        const binding = policy.bind([], 'split');
        const owner = binding.lookup(key);
        const peers = controls.filter(c => c.key === key || c.target === target || (owner &&
            (binding.lookup(c.key) === owner || binding.lookup(c.label) === owner)));
        if (peers.length > 1 || !safe(target)) return false;
        const control = peers[0];
        if (control && (!canUsePlayerStatRoute(policy, peers, 'split').ok ||
            !canUsePlayerStatRoute(policy, [{ label: control.display, key: control.direct }], 'split').ok ||
            control.key !== control.direct)) return false;
        return canUsePlayerStatRoute(policy, [{ label: key, key }], 'split').ok;
    }
    function allowed(key) {
        return !!baseline && !uncertain && active() && controls.some(c => c.key === key) &&
            compatible(key) && (!legacy || baseline.keys.has(key));
    }
    async function stage(game, afterReset = false, finish = false) {
        const [pub, companion] = await Promise.all([list('aggregatedStats'),
            live || beta || privateIds.size || legacy || afterReset || finish ? list('privatePlayerStats') : null]);
        const stats = {}, participation = {}, keys = new Set(), rows = new Map();
        requireEvidence(!legacy || companion.empty, incompatible);
        for (const source of [pub, companion]) for (const row of source?.docs || []) {
            const data = row.data();
            requireEvidence(!data.isPartial);
            rows.set(row.ref.path, capture(data));
            requireEvidence((!Object.hasOwn(data, 'stats') || record(data.stats)) &&
                Object.entries(data.stats || {}).every(([k, v]) => safe(k) && Number.isFinite(v)));
            if ('liveStatsEpoch' in data || 'liveStatsVersion' in data)
                requireEvidence(data.liveStatsVersion === 1 && typeof data.liveStatsEpoch === 'string');
            const values = readLiveStatsForWrite(data, game);
            if (!liveStatsMatchEpoch(data, game)) {
                if (live && data.liveStatsEpoch) requireEvidence(getLiveStatsEpoch(game) &&
                    /^(?:time:[1-9]\d*|id:[^/]+)$/.test(data.liveStatsEpoch));
                requireEvidence(!afterReset);
                continue;
            }
            const target = stats[row.id] ??= {};
            for (const [key, value] of Object.entries(values)) {
                const valid = key === destination(key) && compatible(key) && !Object.hasOwn(target, key)
                    && privateIds.has(key) === (source === companion);
                if (live && !valid) { conflicts.add(row.id); continue; }
                requireEvidence(valid, incompatible);
                target[key] = value;
                keys.add(key);
            }
            if (source === pub) {
                const { participated, participationStatus, didNotPlay, timeMs } = data;
                requireEvidence([participated, didNotPlay].every(flag => flag === undefined || typeof flag === 'boolean') &&
                    (participationStatus === undefined || typeof participationStatus === 'string'));
                participation[row.id] = { participated, participationStatus, didNotPlay };
                if (beta && timeMs !== undefined) {
                    requireEvidence(Number.isFinite(timeMs));
                    target.time = timeMs;
                }
            }
        }
        return { rows, stats, participation, keys, size: pub.size + (companion?.size || 0) };
    }
    async function load(game, defaults) {
        show('Loading player stats…');
        try {
            requireEvidence([teamId, gameId].every(id => safe(id) && id.trim() === id && !id.includes('/')));
            if (live) requireEvidence(!live.synthetic && uid && live.team.id === teamId);
            while (lane.pending.size) { await Promise.allSettled([...lane.pending]); assert(); }
            const version = lane.version;
            const first = await exact(gamePath);
            match(first.data, game);
            expected = capture(first.data);
            if (expected.liveResetEventId != null)
                requireEvidence(safe(expected.liveResetEventId) && expected.liveResetEventId === expected.liveResetEventId.trim());
            if (expected.liveResetAt != null) requireEvidence(getLiveStatsEpoch(expected));
            requireEvidence(!('statTrackerConfigId' in expected) || expected.statTrackerConfigId !== undefined, incompatible);
            configId = expected.statTrackerConfigId ?? null;
            if (live) {
                requireEvidence(configId === null || typeof configId === 'string', incompatible);
                assignment = configId?.trim();
                configId = await selection(expected);
            }
            requireEvidence(configId === null || configId === '' || (typeof configId === 'string' &&
                configId.trim() === configId && !/[\/\x00-\x1f]/.test(configId) && !/^(?:\.{1,2}|__.*__)$/.test(configId)), incompatible);
            configPath = configId ? `teams/${teamId}/statTrackerConfigs/${configId}` : null;
            raw = configPath ? (await exact(configPath)).data : null;
            legacy = configId !== null && !raw;
            if (live) requireEvidence(!legacy && (assignment || samePolicy(selected, raw)));
            if (raw) {
                requireEvidence(raw.scoringColumn == null || typeof raw.scoringColumn === 'string', incompatible);
                raw = capture(raw);
            }
            policy = buildPlayerStatPolicy(raw || {});
            requireEvidence(policy.ok, incompatible);
            const config = raw ? normalizeStatTrackerConfig({ ...raw, id: configId }) : defaults;
            effective = config;
            controls = config.columns.map((label, i) => ({
                label: raw?.columns[i] ?? label, display: beta ? label.toUpperCase() : label, direct: label.toLowerCase(),
                key: (beta ? label.toUpperCase() : label).toLowerCase()
            }));
            if (live?.goalInput?.(config) && !controls.some(c => c.key === 'goals')) {
                controls.push({ key: 'goals', direct: 'goals', label: 'goals', display: 'goals' });
            }
            if (beta) {
                const implicit = { label: 'FLS', display: 'FLS', direct: 'fouls', key: 'fouls' };
                // Beta renders both buttons, but they edit one counter only for a verified public pair.
                const configured = controls.find(c => c.key === implicit.key && c.direct === implicit.direct);
                if (!configured || !canUsePlayerStatRoute(policy, [configured, implicit], 'public').ok) {
                    controls.push(implicit);
                }
            }
            for (const control of controls) control.target = destination(control.key);
            privateIds = getPrivatePlayerStatIds(config);
            if (live) { assert(); live.display?.(config); }
            const data = await stage(expected);
            if (live) {
                data.liveEvents = await live.readLiveInventory(collection(db, gamePath + '/liveEvents'), expected,
                    read, verify, complete, { ...live, getDocsFromServer });
                const latest = await stage(expected);
                requireEvidence(latest.rows.size === data.rows.size &&
                    [...latest.rows].every(([path, row]) => equal(row, data.rows.get(path))));
            }
            await verify();
            assert();
            requireEvidence(lane.version === version && live?.unchanged?.() !== false);
            baseline = data;
            loadedGame = capture(game);
            show(conflicts.size || controls.some(c => !compatible(c.key)) || (legacy && !data.keys.size) ? incompatible : '');
            return { config, ...(live && { liveEvents: data.liveEvents }), stats: data.stats, participation: data.participation, size: data.size, keys: data.keys };
        } catch (error) {
            fail(error);
            if (live && active()) {
                const team = await read(live.getTeam).catch(e => e.code?.endsWith('permission-denied') ? null : undefined);
                if (team !== undefined && !team?.delegatedAccess?.scorekeeping) throw error;
            }
            return { config: effective || defaults };
        }
    }
    async function refresh() {
        requireEvidence(baseline && !uncertain);
        assert();
        if (legacy) {
            await verify();
            const data = await stage(expected);
            requireEvidence(equal([...baseline.keys].sort(), [...data.keys].sort()), incompatible);
        }
        await verify();
    }
    // Input order is local to this visit, independent of wall clock and SDK latency.
    const orders = new WeakMap();
    let serial = 0;
    const mark = () => ++serial;
    const order = item => orders.get(item) ?? 0;
    function insert(log, entry, at) {
        orders.set(entry, at);
        const index = log.findIndex(item => order(item) < at);
        log.splice(index < 0 ? log.length : index, 0, entry);
    }
    function intent(keys, apply) {
        if (!active() || uncertain || !baseline) return;
        if (!keys.every(allowed)) { show(incompatible); return; }
        return command(() => ({ keys, apply }));
    }
    // Resolve relative commands only after all preceding intents have settled.
    function command(prepare) {
        if (!active()) return;
        const prepared = pending ? null : prepare();
        if (!pending && !prepared) return;
        if (prepared && !prepared.keys.length) return prepared.apply();
        if (uncertain || !baseline) return;
        pending++;
        tail = tail.then(async () => {
            assert();
            const next = prepared || prepare();
            if (!next) return;
            const { keys, apply } = next;
            if (!keys.length) return apply();
            requireEvidence(keys.every(allowed), incompatible);
            await refresh();
            assert();
            refreshFailed = false;
            show('');
            await apply(refresh);
        }).catch(fail).finally(() => { pending--; });
        return tail;
    }
    async function events() {
        requireEvidence(baseline && !uncertain);
        const result = await list('events');
        await refresh();
        assert();
        return result;
    }
    let loadedGame, checking;
    const operations = new Map();
    function dismiss(kind) {
        for (const [key, op] of operations) {
            if (kind && key !== kind) continue;
            operations.delete(key);
            if (checking === op) { checking = null; show(uncertain ? review : ''); }
            op.cleanup?.();
        }
    }
    function finish(kind) {
        if (!active() || !baseline || uncertain || (operations.get(kind)?.loading && kind !== 'open')) return;
        dismiss(kind === 'save' ? undefined : kind);
        const start = generation;
        let version = lane.version, committed = 0;
        const owns = () => active() && generation === start && operations.get(kind) === op;
        const current = () => owns() && lane.version === version && !pending && !uncertain;
        const ensure = () => { assert(); requireEvidence(current()); };
        const cancelled = Error('cancelled');
        const compare = game => {
            ensure();
            if (isCancelledGame?.(game)) throw cancelled;
            checkGame(game, expected);
            checkGame(game, loadedGame);
        };
        function report(error) {
            if (!owns() || (checking !== op && kind !== 'save')) return;
            const message = error?.message;
            show(uncertain || message === review ? review : message === incompatible ? incompatible : unavailable);
            if (!uncertain && error === cancelled) onCancelled?.();
            else if (kind === 'save' && op.loading && status.textContent === unavailable) op.unavailable = unavailable;
        }
        async function check() {
            if (!owns()) return false;
            checking = op;
            show('Checking stats…');
            try {
                ensure();
                requireEvidence(!refreshFailed && !lane.pending.size);
                requireEvidence(controls.every(c => compatible(c.key)) && (!legacy || baseline.keys.size), incompatible);
                await verify(expected, {}, null, compare);
                ensure();
                const { rows } = await stage(expected, false, true);
                ensure();
                requireEvidence(rows.size === baseline.rows.size &&
                    [...rows].every(([path, data]) => equal(data, baseline.rows.get(path))), review);
                await verify(expected, {}, null, compare);
                ensure();
                if (checking === op) show('');
                return true;
            } catch (error) { report(error); return false; }
            finally { op.loading = false; }
        }
        async function transaction(database, callback) {
            if (committed && !current()) uncertain = true;
            ensure();
            // The SDK may discard an attempt. Only its outer resolution confirms a chunk.
            let dispatched = false;
            version++;
            try {
                await write(() => runTransaction(database, async tx => {
                    dispatched = false;
                    ensure();
                    await verify(expected, {}, tx, compare);
                    ensure();
                    const guarded = Object.fromEntries(['set', 'update', 'delete'].map(method =>
                        [method, (...args) => { ensure(); return tx[method](...args); }]));
                    guarded.get = async ref => {
                        ensure();
                        const row = await read(() => tx.get(ref));
                        ensure();
                        requireEvidence(row.ref.path === ref.path && row.id === ref.path.split('/').at(-1));
                        if (row.metadata) complete(row);
                        if (ref.path === gamePath) compare(row.data());
                        else requireEvidence(row.exists() === baseline.rows.has(ref.path) &&
                            equal(row.data(), baseline.rows.get(ref.path)), review);
                        return row;
                    };
                    await callback(guarded);
                    ensure();
                    dispatched = true;
                }));
                version++;
                committed++;
                ensure();
            } catch (error) {
                uncertain ||= !!committed || (dispatched && !['permission-denied', 'aborted'].includes(error.code));
                throw error;
            }
        }
        const op = { current, owns, check, report, transaction, loading: true };
        operations.set(kind, op);
        return op;
    }
    async function reset() {
        dismiss();
        requireEvidence(!pending);
        await refresh();
        assert();
        const resetEventId = crypto.randomUUID(), resetAt = Date.now();
        const patch = { liveResetEventId: resetEventId, liveResetAt: resetAt, status: 'scheduled',
            homeScore: 0, awayScore: 0, opponentStats: {}, summary: '' };
        const target = { ...expected, ...patch };
        let published = false;
        async function transaction(database, callback) {
            await write(() => runTransaction(database, async tx => {
                await verify(published ? target : expected, published ? patch : {}, tx);
                assert();
                const guarded = Object.fromEntries(['get', 'update', 'delete'].map(method =>
                    [method, (...args) => { assert(); return tx[method](...args); }]));
                await callback(guarded);
                assert();
            }));
            published = true;
        }
        uncertain = true;
        const saved = await resetStandardTrackerData({ db, doc, collection, teamId, gameId, resetEventId, resetAt,
            expectedEpoch: getLiveStatsEpoch(expected), getDocs: inventory, runTransaction: transaction });
        assert();
        const [data, remaining] = await Promise.all([stage(target, true), list('events')]);
        requireEvidence(remaining.docs.every(row => liveStatsMatchEpoch(row.data(), target)));
        await verify(target, patch);
        assert();
        expected = loadedGame = target;
        generation++;
        baseline = data;
        uncertain = refreshFailed = false;
        show('');
        return { patch: saved, stats: data.stats, participation: data.participation, size: data.size, keys: data.keys };
    }
    async function cancel(confirm, remove, update) {
        dismiss();
        requireEvidence(!pending);
        await refresh();
        assert();
        if (!confirm()) return false;
        assert();
        const targets = () => Promise.all(['events', 'aggregatedStats'].map(list));
        await verify();
        assert();
        const rows = (await targets()).flatMap(group => group.docs);
        await refresh();
        assert();
        uncertain = true;
        const results = await Promise.allSettled(rows.map(row => write(() => remove(row.ref))));
        requireEvidence(results.every(result => result.status === 'fulfilled'));
        assert();
        requireEvidence((await targets()).every(group => group.empty));
        const game = await verify();
        assert();
        const patch = {};
        if (game.status !== 'scheduled') {
            Object.assign(patch, { status: 'scheduled', homeScore: 0, awayScore: 0 });
            for (const key of ['opponent', 'opponentTeamId', 'opponentTeamName', 'opponentTeamPhoto'])
                if (key in game) patch[key] = game[key];
            await write(() => update(teamId, gameId, patch));
        }
        const saved = await verify({ ...expected, ...patch }, patch);
        if (patch.status && shouldMirrorSharedGame(saved, teamId)) {
            requireEvidence(saved.sharedScheduleId && saved.sharedScheduleOpponentGameId &&
                saved.sharedScheduleOpponentTeamId === saved.opponentTeamId);
            const mirror = await exact(`teams/${saved.opponentTeamId}/games/${saved.sharedScheduleOpponentGameId}`);
            requireEvidence(mirror.data.sharedScheduleId === saved.sharedScheduleId &&
                mirror.data.sharedScheduleSourceTeamId === teamId && mirror.data.sharedScheduleOpponentGameId === gameId &&
                mirror.data.status === 'scheduled' && mirror.data.homeScore === 0 && mirror.data.awayScore === 0);
        }
        requireEvidence((await targets()).every(group => group.empty));
        assert();
        return true;
    }
    return {
        ...(live && { write, isPrivate: key => privateIds?.has(key),
            canEdit: (id, key) => safe(id) && allowed(key) && !conflicts.has(id),
            canDisplay: id => !!baseline && !conflicts.has(id) }),
        load, intent, command, finish, dismiss, mark, order, insert, events, reset, cancel, fail, allowed,
        drain: () => tail,
        async settleForCleanup() {
            await tail;
            return this.ready && !pending && !refreshFailed;
        },
        get pending() { return pending; },
        get ready() { return active() && !!baseline && !uncertain; },
        get uncertain() { return uncertain; },
        get canFinish() { return this.ready && !conflicts.size && !refreshFailed && controls.every(c => compatible(c.key)) && (!legacy || baseline.keys.size > 0); }
    };
}
