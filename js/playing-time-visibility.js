const PLAYING_TIME_STAT_KEY_PATTERN = /^(?:time|timems|min|mins|minute|minutes|playingtime)$/;

export const EXCLUDE_PLAYING_TIME_AI_INSTRUCTION =
    'IMPORTANT: Do not mention, report, or estimate player playing time or minutes played.';

export function normalizePlayingTimeStatKey(key) {
    return String(key || '')
        .trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, '');
}

export function isPlayingTimeStatKey(key) {
    return PLAYING_TIME_STAT_KEY_PATTERN.test(normalizePlayingTimeStatKey(key));
}

export function isPlayingTimeExcluded({ team = null, game = null } = {}) {
    return team?.excludePlayingTime === true || game?.excludePlayingTime === true;
}

export function filterPlayingTimeStatEntries(stats = {}, excludePlayingTime = false) {
    if (!excludePlayingTime) {
        return { ...(stats || {}) };
    }
    return Object.fromEntries(
        Object.entries(stats || {}).filter(([key]) => !isPlayingTimeStatKey(key))
    );
}

export function filterPlayingTimeStatColumns(columns = [], excludePlayingTime = false) {
    const safeColumns = Array.isArray(columns) ? columns : [];
    if (!excludePlayingTime) {
        return [...safeColumns];
    }
    return safeColumns.filter((column) => !isPlayingTimeStatKey(column));
}

export function filterPlayingTimeStatsByPlayer(statsByPlayer = {}, excludePlayingTime = false) {
    if (!excludePlayingTime) {
        return statsByPlayer || {};
    }
    return Object.fromEntries(
        Object.entries(statsByPlayer || {}).map(([playerId, stats]) => [
            playerId,
            filterPlayingTimeStatEntries(stats, true)
        ])
    );
}

export function appendExcludePlayingTimeAiInstruction(prompt, excludePlayingTime = false) {
    const text = String(prompt || '');
    if (!excludePlayingTime) {
        return text;
    }
    if (text.includes(EXCLUDE_PLAYING_TIME_AI_INSTRUCTION)) {
        return text;
    }
    return `${text}\n\n${EXCLUDE_PLAYING_TIME_AI_INSTRUCTION}`;
}
