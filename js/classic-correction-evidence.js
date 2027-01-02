import { selectClassicReportCatalog, classicStatFields } from './game-report-stats.js?v=21';
import { buildPlayerStatPolicy, canUsePlayerStatRoute } from './player-stat-visibility.js?v=3';
import { getLiveStatsEpoch, liveStatsMatchEpoch, readLiveStatsForWrite } from './live-aggregate-stats.js?v=2';
import { getReportTerminalStatus } from './final-game-lock.js?v=1';
import { isDiamondV2Game } from './diamond-stat-presentation.js?v=7';
import { resolvePostGameStatFields, verifiedPlayerSplit } from './post-game-stat-editor.js?v=25';

export const unavailable = 'Player stats unavailable. Reload to retry.';
export const conflict = 'Check the stat configuration before saving.';
export const changed = 'Player stats changed. Reload to review.';
function check(ok, message = unavailable) {
    if (!ok) throw Object.assign(Error(message), { refused: true });
}
const validId = id => typeof id === 'string' && !!id.trim() && !id.includes('/') && !['.', '..', '__proto__', 'constructor', 'prototype'].includes(id);
const map = v => v != null && Object.getPrototypeOf(v) === Object.prototype;
export function sameEvidence(a, b) {
    if (Object.is(a, b)) return true;
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameEvidence(v, b[i]));
    if (map(a)) return map(b) && Object.keys(a).length === Object.keys(b).length
        && Object.keys(a).every(k => Object.hasOwn(b, k) && sameEvidence(a[k], b[k]));
    if (a?.firestore && a.path) return a.firestore === b?.firestore && a.path === b.path;
    return !!a?.isEqual?.(b);
}
function fresh(snap) {
    check(snap.metadata?.fromCache === false && snap.metadata.hasPendingWrites === false
        && !snap.partial && !snap.isPartial && snap.full !== false);
}
function capture(snap, path, required = true) {
    fresh(snap);
    const id = snap.id, exists = snap.exists(), data = snap.data(); // SDK returns detached containers.
    check(validId(id) && snap.ref.path === path && id === path.split('/').at(-1));
    check(exists === true ? map(data) && !data.partial && !data.isPartial && data.full !== false
        : !required && exists === false && data === undefined);
    return { id, path, exists, data: exists ? data : null };
}
// Only editor inputs participate: unrelated recap or photo changes are independent.
function inputs(row, keys) {
    return row && { ...row, data: Object.fromEntries(keys.filter(k => Object.hasOwn(row.data, k)).map(k => [k, row.data[k]])) };
}
const gameInputs = row => inputs(row, ['id', 'gameId', 'teamId', 'type', 'sport', 'status', 'liveStatus', 'trackingEngine',
    'statTrackerConfigId', 'liveResetAt', 'liveResetEventId', 'badgeScoreControl', 'isSharedGame', 'isPublicProjection',
    'deleted', 'isDeleted', 'isCancelled']);
function selection(game, catalog, team) {
    game = gameInputs(game);
    team = inputs(team, ['sport']);
    const raw = game.data.statTrackerConfigId;
    check(raw == null || typeof raw === 'string', conflict);
    const assigned = raw?.trim();
    const result = selectClassicReportCatalog(catalog.map(row => ({ id: row.id, data: () => row.data })), game.data, team?.data);
    check(assigned ? result.config && validId(assigned) : result.compatible, conflict);
    const selected = catalog[result.index];
    check(buildPlayerStatPolicy(selected?.data ?? {}).ok, conflict);
    return { game, catalog, team, config: result.config, selected: selected?.path ?? null,
        kind: assigned ? 'assigned' : selected ? 'legacy' : 'none', expectedEpoch: getLiveStatsEpoch(game.data) };
}
const needsSport = (game, catalog) => !game.data.statTrackerConfigId?.trim() && !game.data.sport
    && catalog.length > 1 && catalog.some(row => row.data.baseType && row.data.columns?.length);
const paths = (teamId, gameId) => {
    check(validId(teamId) && validId(gameId));
    const team = 'teams/' + teamId, game = team + '/games/' + gameId;
    return { team, game, catalog: team + '/statTrackerConfigs', pub: game + '/aggregatedStats', priv: game + '/privatePlayerStats' };
};

export async function readCorrection({ db, sdk, teamId, gameId, current }) {
    const p = paths(teamId, gameId);
    const { doc, collection, query, orderBy, getDocFromServer, getDocsFromServer, waitForPendingWrites } = sdk;
    const exact = async path => {
        check(current());
        const snap = await getDocFromServer(doc(db, path));
        check(current());
        return capture(snap, path);
    };
    let publicSnapshot;
    async function list(path) {
        check(current());
        const ref = collection(db, path);
        const snap = await getDocsFromServer(path === p.catalog ? query(ref, orderBy('name')) : ref);
        check(current());
        fresh(snap);
        check(snap.size === snap.docs.length && snap.empty === !snap.size);
        const rows = snap.docs.map(row => capture(row, path + '/' + row.id));
        check(new Set(rows.map(row => row.id)).size === rows.length);
        if (path === p.pub) publicSnapshot = snap;
        return rows;
    }
    check(current());
    await waitForPendingWrites(db);
    check(current());
    const [game, catalog] = await Promise.all([exact(p.game), list(p.catalog)]);
    check(['teamId', 'gameId'].every(key => !Object.hasOwn(game.data, key) || game.data[key] === (key === 'teamId' ? teamId : gameId)));
    check(current() && getReportTerminalStatus(game.data) === 'Final' && !isDiamondV2Game(game.data)
        && (game.data.status === 'completed' || game.data.liveStatus === 'completed')
        && !game.data.isSharedGame && !game.data.isPublicProjection && (!Object.hasOwn(game.data, 'id') || game.data.id === gameId));
    const raw = game.data.statTrackerConfigId;
    check(raw == null || typeof raw === 'string', conflict);
    if (raw?.trim()) {
        check(validId(raw.trim()), conflict);
        const assigned = await exact(p.catalog + '/' + raw.trim());
        const peer = catalog.find(row => row.id === assigned.id);
        if (!peer) { check(!Object.hasOwn(assigned.data, 'name')); catalog.push(assigned); }
        else check(sameEvidence(peer, assigned), changed);
    }
    const team = needsSport(game, catalog) ? await exact(p.team) : null;
    const binding = selection(game, catalog, team);
    const [pub, priv] = await Promise.all([list(p.pub), list(p.priv)]);
    check(current());
    const resolvedConfig = binding.config;
    const config = catalog.find(row => row.path === binding.selected)?.data ?? {};
    const rawDefinitions = config.statDefinitions ?? [];
    function source(id) {
        const counts = rows => {
            const data = rows.find(row => row.id === id)?.data;
            if (!data) return {};
            if (['teamId', 'gameId', 'playerId'].some(k => Object.hasOwn(data, k) && data[k] !== ({ teamId, gameId, playerId: id })[k])
                || !liveStatsMatchEpoch(data, game.data) || (Object.hasOwn(data, 'stats') && !map(data.stats))
                || (data.timeMs != null && (!Number.isFinite(data.timeMs) || data.timeMs < 0))) return null;
            const stats = readLiveStatsForWrite(data, game.data);
            return Object.keys(data.stats ?? {}).every(k => data.stats[k] === null || Object.hasOwn(stats, k)) ? data.stats ?? {} : null;
        };
        return { publicRow: counts(pub), privateRow: counts(priv), resolvedConfig, rawDefinitions };
    }
    const safe = pub.filter(({ id, data }) => verifiedPlayerSplit({ ...source(id),
        statFields: resolvePostGameStatFields({ resolvedConfig, statsMap: { row: data.stats } }) }));
    const statsMap = Object.fromEntries(safe.map(({ id, data }) => [id, data.stats ?? {}]));
    const fields = resolvePostGameStatFields({ resolvedConfig, statsMap });
    const policy = buildPlayerStatPolicy(config);
    const controls = (config.columns ?? []).flatMap(label => classicStatFields([label], Object.values(statsMap)));
    // Classic preserves distinct underscore keys. A literal configured public key may
    // share a compact spelling with a separately edited, uncaptioned private ID.
    function compatible({ label, fieldName: key }) {
        if (canUsePlayerStatRoute(policy, [{ label, key }], 'split').ok) return true;
        const owner = policy.bind([], 'split').lookup(key);
        return typeof owner === 'string' && owner !== key && key.includes('_') && label === key
            && config.columns?.includes(key) && owner.replaceAll('_', '') === key.replaceAll('_', '')
            && !rawDefinitions.some(def => def.id === owner && (def.label || def.acronym))
            && rawDefinitions.some(def => def.id === owner)
            && fields.some(field => field.fieldName === owner);
    }
    const allowed = [...controls, ...fields].every(compatible);
    function pair(playerId) {
        check(validId(playerId));
        const row = (rows, path) => rows.find(item => item.id === playerId)
            ?? { id: playerId, path: path + '/' + playerId, exists: false, data: null };
        return [row(pub, p.pub), row(priv, p.priv)];
    }
    const inventory = Object.fromEntries(fields.map(field => [field.fieldName, field.label]));
    return { binding, fields, inventory, allowed, source, pair, publicSnapshot };
}

export async function verifyCorrectionTransaction({ transaction, ref, evidence, teamId, gameId, playerId, uid, payload }) {
    const p = paths(teamId, gameId);
    check(validId(playerId) && uid && uid === evidence?.uid && evidence.current()
        && evidence.teamId === teamId && evidence.gameId === gameId && evidence.playerId === playerId);
    const { binding, pair, current } = evidence;
    async function read(path, required) {
        check(current());
        const snap = await transaction.get(ref(path));
        check(current());
        return capture(snap, path, required);
    }
    const game = await read(p.game);
    check(getLiveStatsEpoch(game.data) === payload.expectedEpoch, 'Tracking reset changed; edit was not saved.');
    check(sameEvidence(gameInputs(game), binding.game), changed);
    const catalog = await Promise.all(binding.catalog.map(row => {
        check(validId(row.id));
        return read(p.catalog + '/' + row.id);
    }));
    const team = needsSport(game, catalog) ? await read(p.team) : null;
    check(current() && sameEvidence(binding, selection(game, catalog, team))
        && sameEvidence(payload.statTrackerConfig, binding.config), conflict);
    const rows = await Promise.all([p.pub, p.priv].map(path => read(path + '/' + playerId, false)));
    check(current() && sameEvidence(pair, rows), changed);
    return game.data;
}
