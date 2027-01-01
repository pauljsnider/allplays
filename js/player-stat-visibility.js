import { validatePlayerStatConfig } from './player-stat-config-validation.js?v=1';
import { normalizeStatTrackerConfig, splitPlayerStatsByVisibility } from './stat-leaderboards.js?v=11';

const refused = Object.freeze({ ok: false });
const uncertain = Symbol('uncertain');
const record = value => value !== null && typeof value === 'object'
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = value => typeof value === 'string' && value.trim() !== '';
const own = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;

function forms(value) {
    const lower = value.trim().toLowerCase();
    return new Set([lower, lower.replace(/[^a-z0-9_]/g, ''), lower.replace(/\s+/g, '_'),
        lower.replace(/[^a-z0-9]/g, '')].filter(Boolean));
}

function indexName(index, name, id) {
    for (const key of forms(name)) {
        if (!index.has(key)) index.set(key, new Set());
        index.get(key).add(id);
    }
}

// Generated bases can be written back by either editor. Compare those in column order,
// but retain the separate insertion order of explicit overrides before the normalizer merges them.
export function buildPlayerStatPolicy(raw) {
    try {
        if (!validatePlayerStatConfig(raw, normalizeStatTrackerConfig)) return refused;
        const input = Object.hasOwn(raw, 'columns') ? own(raw, 'columns') : [];
        if (!Array.isArray(input)) return refused;
        const columns = [];
        for (let i = 0; i < input.length; i++) {
            const column = own(input, i);
            if (!text(column)) return refused;
            columns.push(column);
        }
        const bases = normalizeStatTrackerConfig({ columns });
        const implicit = new Map(bases.statDefinitions.map(row => [row.id, row]));
        const explicit = new Map();
        const rows = own(raw, 'statDefinitions') ?? [];
        for (let i = 0; i < rows.length; i++) {
            const source = own(rows, i);
            const [row] = normalizeStatTrackerConfig({ columns: [], statDefinitions: [source] }).statDefinitions;
            if (!explicit.has(row.id)) explicit.set(row.id, { row, peers: [] });
            const names = [own(source, 'label'), own(source, 'acronym')].filter(text);
            explicit.get(row.id).peers.push(new Set(names.map(name => name.trim())));
        }
        const statDefinitions = [...explicit.values()].map(entry => entry.row);
        const config = normalizeStatTrackerConfig({ columns, statDefinitions });
        const index = new Map();
        const overrides = [];
        for (const { row, peers } of explicit.values()) {
            const { id, label, acronym, scope, visibility, type, formula } = row;
            const bindings = [];
            // Public matches never displace a private owner, including generated columns.
            if (scope === 'player' && visibility === 'private') {
                indexName(index, id, id);
                // Normalization can supply a caption. Equal peers must agree on
                // actual names; a stored Stat/Stat fallback is itself uncertain.
                for (const name of new Set([label, acronym])) {
                    if (!peers.some(peer => peer.has(name)) || name.toLowerCase() === id) continue;
                    const ambiguous = (label === 'Stat' && acronym === 'Stat') || peers.some(peer => !peer.has(name));
                    indexName(index, name, ambiguous ? uncertain : id);
                    bindings.push([name, ambiguous]);
                }
            }
            if (JSON.stringify(implicit.get(id)) !== JSON.stringify(row)) {
                overrides.push([id, label, acronym, scope, visibility, type, formula, bindings]);
            }
        }
        const signature = JSON.stringify([bases.columns, overrides]);
        return Object.freeze({ ok: true, signature, bind: (columns, mode) => bind(config, index, columns, mode) });
    } catch {
        return refused;
    }
}

function resolve(index, ...names) {
    const owners = new Set();
    for (const name of names) {
        for (const form of forms(name)) {
            for (const id of index.get(form) ?? []) owners.add(id);
        }
    }
    return owners.size > 1 ? uncertain : owners.values().next().value;
}

function splitsAs(config, key, id) {
    const marker = {};
    const { privateStats, publicStats } = splitPlayerStatsByVisibility(config, { [key]: marker });
    return id ? Object.hasOwn(privateStats, id) && privateStats[id] === marker : Object.values(publicStats).includes(marker);
}

// Supply the original pairs (including implicit controls) before any UI deduplication.
function bind(config, index, columns, mode) {
    if (!Array.isArray(columns) || !['public', 'split', 'adapted'].includes(mode)) return refused;
    const editable = new Map();
    const aliases = new Map(index);
    const blocked = new Set();
    const pairs = [];
    for (const column of columns) {
        if (!text(column?.label) || !text(column?.key)) return refused;
        const { label, key } = column;
        const id = resolve(index, label, key);
        pairs.push({ key, id });
        // Include the actual emitted spelling without modifying the shared index.
        if (id) {
            for (const form of forms(key)) aliases.set(form, new Set([...(aliases.get(form) ?? []), id]));
        }
    }
    const compatible = new Map();
    function canonical(id) {
        if (!compatible.has(id)) compatible.set(id, resolve(index, id) === id && splitsAs(config, id, id));
        return compatible.get(id);
    }
    let ok = true;
    for (const { key, id } of pairs) {
        const target = resolve(aliases, key);
        if (target !== id || id === uncertain || (id && (mode === 'public' || editable.has(id) || !canonical(id)))) {
            ok = false;
            blocked.add(id);
            continue;
        }
        if ((!id || mode === 'split') && !splitsAs(config, key, id)) ok = false;
        if (id) editable.set(id, key);
    }
    function lookup(key) {
        const id = resolve(aliases, key);
        if (id && (id === uncertain || blocked.has(id) || !canonical(id))) return uncertain;
        return id;
    }
    return { ok, editable, lookup };
}

export function canUsePlayerStatRoute(policy, columns, mode) {
    return policy?.ok && policy.bind(columns, mode).ok ? { ok: true } : refused;
}

// Options are lossy display data, never a policy to use for a save or a freshness check.
export function canDisplayPlayerStatRoute(option, columns, mode) {
    if (!Array.isArray(option?.statDefinitions)) return refused;
    const statDefinitions = option.statDefinitions.map(row => {
        if (!record(row)) return row;
        const copy = { ...row };
        if (copy.scope === '') delete copy.scope;
        if (copy.visibility === '') delete copy.visibility;
        return copy;
    });
    return canUsePlayerStatRoute(buildPlayerStatPolicy({ columns: option.columns, statDefinitions }), columns, mode);
}

function select(binding, sources, projecting) {
    const entries = new Map();
    const candidates = new Map();
    let ok = binding.ok;
    for (const source of sources) {
        if (!record(source)) return refused;
        for (const [key, value] of Object.entries(source)) {
            const id = binding.lookup(key);
            if (id === uncertain) ok = false;
            else if (!id) {
                if (entries.has(key) && !Object.is(entries.get(key), value)) {
                    ok = false;
                    entries.delete(key);
                } else entries.set(key, value);
            } else {
                if (!candidates.has(id)) candidates.set(id, []);
                candidates.get(id).push({ key, value });
            }
        }
    }
    for (const [id, group] of candidates) {
        const canonical = group.filter(item => item.key === id);
        const chosen = canonical.length ? canonical : group;
        const value = chosen[0].value;
        if (!chosen.every(item => Object.is(item.value, value))) {
            ok = false;
            continue;
        }
        entries.set(projecting ? binding.editable.get(id) ?? id : id, value);
    }
    return { ok, stats: Object.fromEntries(entries) };
}

export function preparePlayerStats(policy, columns, players) {
    const binding = policy?.ok && policy.bind(columns, 'adapted');
    if (!binding?.ok || !record(players)) return refused;
    const prepared = [];
    for (const [player, row] of Object.entries(players)) {
        const result = select(binding, [row], false);
        if (!result.ok) return refused;
        prepared.push([player, result.stats]);
    }
    return { ok: true, players: Object.fromEntries(prepared) };
}

// Only for an already authorized pair. A partial projection must not be saved.
export function projectStaffStats(policy, columns, pair) {
    const binding = policy?.ok && policy.bind(columns, 'adapted');
    if (!binding?.lookup) return refused;
    return select(binding, [pair?.publicStats, pair?.privateStats], true);
}

function documentId(id) {
    return text(id) && id.trim() === id && !/^(?:\.{1,2}|__[\s\S]*__)$|[/\u0000-\u001f\u007f-\u009f]|[\ud800-\udfff]/u.test(id)
        && new TextEncoder().encode(id).length <= 1500;
}

function snapshot(scope) {
    if (!scope) return null;
    const { uid, session, generation, teamId, gameId, gamePath, configId, configPath, epoch, config } = scope;
    if (![uid, session].every(text) || !Number.isSafeInteger(generation) || typeof epoch !== 'string'
        || !documentId(teamId) || !documentId(gameId) || gamePath !== `teams/${teamId}/games/${gameId}`) return null;
    if (configId === null) {
        if (configPath !== null) return null;
    } else if (!documentId(configId) || configPath !== `teams/${teamId}/statTrackerConfigs/${configId}`) return null;
    const policy = buildPlayerStatPolicy(configId === null && config === null ? {} : config);
    if (!policy.ok) return null;
    return { uid, session, generation, teamId, gameId, gamePath, configId, configPath, epoch, signature: policy.signature };
}

// The injected reader attests the actual reference and full raw server document, not data.id.
function verified(doc, path, id, teamId, field) {
    if (doc?.path !== path || doc.id !== id || doc.exists !== true || doc.full !== true || doc.source !== 'server'
        || doc.metadata?.fromCache !== false || doc.metadata.hasPendingWrites !== false || !record(doc.data)) return false;
    const identity = { id, teamId, path, [field]: id };
    if (field === 'configId') identity.statTrackerConfigId = id;
    return Object.entries(identity).every(([key, value]) =>
        !Object.hasOwn(doc.data, key) || doc.data[key] === value);
}

function matchesEpoch(game, epoch, getLiveStatsEpoch) {
    const { liveResetEventId: id, liveResetAt: stamp } = game;
    if (id != null && !documentId(id)) return false;
    if (id == null && stamp != null && typeof stamp !== 'number' && typeof stamp !== 'string'
        && !(stamp instanceof Date) && typeof stamp.toDate !== 'function' && typeof stamp.toMillis !== 'function') return false;
    const actual = getLiveStatsEpoch(game);
    return actual === epoch && (actual !== '' || (id == null && stamp == null));
}

// Caller owns generation (including teardown/remount) and must recheck before every effect.
export async function checkPlayerStatFreshness(expected, { current, readGame, readConfig, getLiveStatsEpoch }) {
    const scope = snapshot(expected);
    if (!scope) return 'not-ready';
    const active = () => {
        try {
            const now = snapshot(current());
            return now && Object.keys(scope).every(key => now[key] === scope[key]);
        } catch {
            return false;
        }
    };
    let result = 'not-ready';
    try {
        if (!active()) return 'retired';
        const game = await readGame(scope.gamePath);
        if (!active()) return 'retired';
        if (!verified(game, scope.gamePath, scope.gameId, scope.teamId, 'gameId')
            || !matchesEpoch(game.data, scope.epoch, getLiveStatsEpoch)
            || (Object.hasOwn(game.data, 'statTrackerConfigId') ? game.data.statTrackerConfigId : null) !== scope.configId) return 'not-ready';
        if (scope.configId === null) result = 'unassigned';
        else {
            if (!active()) return 'retired';
            const config = await readConfig(scope.configPath);
            if (!active()) return 'retired';
            if (verified(config, scope.configPath, scope.configId, scope.teamId, 'configId')
                && buildPlayerStatPolicy(config.data).signature === scope.signature) result = 'ready';
        }
    } catch {
        result = 'not-ready';
    }
    return active() ? result : 'retired';
}
