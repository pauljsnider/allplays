import { classicStatFields, normalizeStatKey } from './game-report-stats.js?v=23';
import { normalizeStatTrackerConfig, splitPlayerStatsByVisibility } from './stat-leaderboards.js?v=11';

const DEFAULT_POST_GAME_STAT_FIELDS = [
    { fieldName: 'pts', label: 'PTS' },
    { fieldName: 'reb', label: 'REB' },
    { fieldName: 'ast', label: 'AST' },
    { fieldName: 'fouls', label: 'FOULS' }
];

export { normalizeStatKey };

function validKey(key) {
    return !!key && key === normalizeStatKey(key) && key.length <= 1500 && !/^__.*__$/.test(key);
}

function validCounts(stats) {
    return stats && Object.getPrototypeOf(stats) === Object.prototype
        && Object.entries(stats).every(([key, value]) => validKey(key)
            && (value === null || (Number.isSafeInteger(value) && value >= 0)));
}

export function canEditTeamCounts(teamStats, fields) {
    const keys = new Set(fields.map(field => field.fieldName));
    return keys.size > 0 && keys.size === fields.length && [...keys].every(validKey)
        && validCounts(teamStats) && Object.keys(teamStats).every(key => keys.has(key));
}

// Verify source identity before joining rows, and prove the writer's actual split
// preserves both sides (including values of fields not offered for correction).
export function verifiedPlayerSplit({
    publicRow, privateRow, resolvedConfig, rawDefinitions, statFields, proposed
}, splitStats = splitPlayerStatsByVisibility) {
    if (!validCounts(publicRow) || !validCounts(privateRow)) return null;
    const keys = new Set(statFields.map(field => field.fieldName));
    if (keys.size !== statFields.length || ![...keys].every(validKey)) return null;
    const definitions = rawDefinitions.flatMap(definition =>
        normalizeStatTrackerConfig({ statDefinitions: [definition] }).statDefinitions);
    const privateIds = new Set();
    for (const def of definitions) {
        if (def.visibility !== 'private' || def.scope !== 'player') continue;
        if (definitions.filter(other => other.id === def.id).length !== 1) return null;
        if (def.type === 'base') privateIds.add(def.id);
        else if (keys.has(def.id)) return null;
    }
    if (Object.keys(privateRow).some(key => !privateIds.has(key) || Object.hasOwn(publicRow, key))
        || [...privateIds].some(key => !keys.has(key) || Object.hasOwn(publicRow, key))) return null;

    const stats = proposed ?? { ...publicRow, ...privateRow };
    if (!validCounts(stats)) return null;
    const split = splitStats(resolvedConfig || {}, stats);
    for (const key of new Set([...Object.keys(publicRow), ...Object.keys(privateRow), ...Object.keys(stats), ...keys])) {
        const target = privateIds.has(key) ? split.privateStats : split.publicStats;
        if (!proposed && !Object.hasOwn(stats, key)) continue;
        if (!Object.hasOwn(target, key) || target[key] !== stats[key]
            || (!keys.has(key) && target[key] !== publicRow[key])) return null;
    }
    return split;
}

export function resolvePostGameStatFields({ resolvedConfig = null, statsMap = {} } = {}) {
    const statsObjects = Object.values(statsMap || {});
    let fields = [];

    if (Array.isArray(resolvedConfig?.columns) && resolvedConfig.columns.length > 0) {
        fields = classicStatFields(resolvedConfig.columns, statsObjects);
    }

    if (fields.length === 0) {
        const discoveredKeys = new Set();
        statsObjects.forEach((stats) => {
            Object.keys(stats || {}).forEach((key) => discoveredKeys.add(normalizeStatKey(key)));
        });
        fields = Array.from(discoveredKeys)
            .filter(Boolean)
            .sort()
            .map((key) => ({ fieldName: key, label: key.toUpperCase() }));

        if (fields.length === 0) {
            fields = DEFAULT_POST_GAME_STAT_FIELDS.map((field) => ({ ...field }));
        }
    }

    const existingFieldNames = new Set(fields.map((field) => normalizeStatKey(field?.fieldName)).filter(Boolean));
    const privatePlayerFields = normalizeStatTrackerConfig(resolvedConfig || {}).statDefinitions
        .filter((definition) => definition.scope === 'player' && definition.visibility === 'private' && definition.type === 'base')
        .map((definition) => ({
            fieldName: normalizeStatKey(definition.id),
            label: definition.label || definition.acronym || definition.id.toUpperCase()
        }))
        .filter((field) => field.fieldName && !existingFieldNames.has(field.fieldName));

    privatePlayerFields.forEach((field) => {
        fields.push(field);
        existingFieldNames.add(field.fieldName);
    });

    if (!existingFieldNames.has('fouls')) {
        fields.push({ fieldName: 'fouls', label: 'FOULS' });
    }

    return fields;
}

function normalizeNumericInput(value) {
    const parsed = Number.parseInt(String(value ?? '').trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}


export function resolvePostGameTeamStatFields({ resolvedConfig = null, teamStats = {} } = {}) {
    const definitions = Array.isArray(resolvedConfig?.statDefinitions) ? resolvedConfig.statDefinitions : [];
    const configuredFields = definitions
        .filter((definition) => definition?.scope === 'team' && definition?.type !== 'derived')
        .map((definition) => ({
            fieldName: normalizeStatKey(definition.id || definition.acronym || definition.label),
            label: definition.label || definition.acronym || definition.id || 'Team stat'
        }))
        .filter((field) => field.fieldName);

    const byKey = new Map();
    configuredFields.forEach((field) => {
        if (!byKey.has(field.fieldName)) byKey.set(field.fieldName, field);
    });

    Object.keys(teamStats || {}).forEach((key) => {
        const fieldName = normalizeStatKey(key);
        if (fieldName && !byKey.has(fieldName)) {
            byKey.set(fieldName, { fieldName, label: fieldName.toUpperCase() });
        }
    });

    return Array.from(byKey.values());
}

export function buildCompletedGameTeamStatsPayload({
    statFields = [],
    values = {}
} = {}) {
    const stats = {};
    statFields.forEach((field) => {
        const key = normalizeStatKey(field?.fieldName);
        if (!key) return;
        stats[key] = normalizeNumericInput(values[key]);
    });

    return { stats };
}

export function resolvePostGameEditorDidNotPlay({
    playerId = '',
    didNotPlayMap = {},
    pendingDidNotPlayMap = {}
} = {}) {
    if (Object.prototype.hasOwnProperty.call(pendingDidNotPlayMap || {}, playerId)) {
        return pendingDidNotPlayMap[playerId] === true;
    }
    return didNotPlayMap?.[playerId] === true;
}

export function buildCompletedGamePlayerStatsPayload({
    player = {},
    savedStats = {},
    statFields = [],
    values = {},
    didNotPlay = false,
    existingTimeMs = 0
} = {}) {
    const stats = { ...savedStats };
    statFields.forEach((field) => {
        const key = normalizeStatKey(field?.fieldName);
        if (!key) return;
        stats[key] = didNotPlay ? 0 : normalizeNumericInput(values[key]);
    });

    const appeared = didNotPlay !== true;

    return {
        playerName: player.name || '',
        playerNumber: player.number || player.num || '',
        stats,
        didNotPlay: !appeared,
        timeMs: appeared ? (Number.isFinite(Number(existingTimeMs)) ? Number(existingTimeMs) : 0) : 0,
        participated: appeared,
        participationStatus: appeared ? 'appeared' : 'did-not-appear',
        participationSource: appeared ? 'post-game-stat-editor' : ''
    };
}

export function getPostGameEditorNextIndex(currentIndex, direction, totalPlayers) {
    const total = Number.parseInt(totalPlayers, 10);
    if (!Number.isFinite(total) || total <= 0) return -1;

    const start = Math.min(Math.max(Number.parseInt(currentIndex, 10) || 0, 0), total - 1);
    if (direction === 'previous') {
        return start > 0 ? start - 1 : 0;
    }
    if (direction === 'next') {
        return start < total - 1 ? start + 1 : total - 1;
    }
    return start;
}
