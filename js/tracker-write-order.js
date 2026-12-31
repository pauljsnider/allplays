// A marked document supplies one stable predicate for its lifetime. A fresh
// scope never waits for retired work, even if it opens the same game.
const scopes = new WeakMap();
const fieldGroups = new Map([
    ['homeScore', 'score'], ['awayScore', 'score'], ['scoreOrientation', 'score'],
    ['liveClockMs', 'clock'], ['liveClockRunning', 'clock'], ['liveClockPeriod', 'clock'], ['liveClockUpdatedAt', 'clock'],
    ['opponent', 'opponent'], ['opponentTeamId', 'opponent'], ['opponentTeamName', 'opponent'], ['opponentTeamPhoto', 'opponent']
]);

export function trackerPatchKeys(patch) {
    return Object.keys(patch).map(field => 'game:' + (fieldGroups.get(field) ?? field));
}

const gameKey = (teamId, gameId) => JSON.stringify([teamId, gameId]);

export async function orderTrackerWrite(isCurrent, teamId, gameId, keys, write) {
    if (!isCurrent) return write();
    if (!isCurrent()) return;

    const games = scopes.get(isCurrent) ?? new Map();
    scopes.set(isCurrent, games);
    const path = gameKey(teamId, gameId);
    const pending = games.get(path) ?? new Map();
    games.set(path, pending);

    const predecessors = new Set(keys.map(key => pending.get(key)).filter(Boolean));
    const result = (async () => {
        if (predecessors.size) await Promise.all(predecessors);
        if (isCurrent()) return write();
    })();

    // A failed write still frees its slot; only its caller gets the error.
    const completed = result.then(() => {}, () => {});
    for (const key of keys) pending.set(key, completed);
    try {
        return await result;
    } finally {
        for (const key of keys) {
            if (pending.get(key) === completed) pending.delete(key);
        }
        if (!pending.size) games.delete(path);
    }
}

export async function waitForTrackerWrites(isCurrent, teamId, gameId) {
    const pending = scopes.get(isCurrent)?.get(gameKey(teamId, gameId));
    if (pending) await Promise.all(new Set(pending.values()));
}

// A snapshot is absolute, not a delta. Keep only the most recent submission
// for each independent writer, even when an older attempt fails late.
export function createTrackerSnapshotRetry({ isCurrent, canRetry, isRetryable, onRetryError }) {
    const latest = new Map();
    let reconnectVersion = 0;

    function retry(key, entry) {
        if (!isCurrent() || !canRetry() || entry.running || latest.get(key) !== entry) return;
        return attempt(key, entry).catch(onRetryError);
    }

    async function attempt(key, entry) {
        const startedAt = reconnectVersion;
        entry.running = true;
        let retryable = false;
        try {
            return await entry.write();
        } catch (error) {
            retryable = isCurrent() && isRetryable(error);
            throw error;
        } finally {
            entry.running = false;
            if (latest.get(key) === entry) {
                if (!retryable) latest.delete(key);
                // The browser can announce reconnection while the SDK is
                // still rejecting the request from the previous connection.
                else if (startedAt !== reconnectVersion) retry(key, entry);
            }
        }
    }

    return {
        submit(key, write) {
            if (!isCurrent()) return;
            const entry = { write, running: false };
            latest.set(key, entry);
            return attempt(key, entry);
        },
        has: key => latest.has(key),
        reconnect() {
            reconnectVersion++;
            for (const [key, entry] of latest) retry(key, entry);
        },
        clear: () => latest.clear()
    };
}
