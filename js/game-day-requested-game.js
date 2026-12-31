import { mergeGamesForTeam } from './shared-games.js?v=2';

export const segment = value => typeof value === 'string' && value.length > 0 && !value.includes('/') && value !== '.' && value !== '..';
export const reserved = id => /^(shared_|shared::|sharedh_)/.test(id);
export const loadError = () => new Error('Invalid or stale Game Day snapshot.');
export const hasCode = (error, code) => error?.code === code || error?.code === `firestore/${code}`;

function requireFresh(snapshot) {
    if (snapshot?.metadata?.fromCache !== false || snapshot.metadata.hasPendingWrites !== false) throw loadError();
}

export function queryRows(snapshot) {
    requireFresh(snapshot);
    if (!Array.isArray(snapshot.docs)) throw loadError();
    return Array.from(snapshot.docs);
}

export function readRecord(snapshot, path, id, allowMissing = false) {
    requireFresh(snapshot);
    if (!segment(id) || snapshot.id !== id || snapshot.ref?.path !== path) throw loadError();
    const exists = snapshot.exists?.();
    if (exists === false && allowMissing) return null;
    if (exists !== true || typeof snapshot.data !== 'function') throw loadError();
    const data = snapshot.data();
    if (!data || typeof data !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(data))) throw loadError();
    return data;
}

export function ordinaryRow(data, id, teamId) {
    const { _sharedGamePath, sharedGamePath, ...fields } = data;
    return { ...fields, id, teamId, isPublicProjection: false, isSharedGame: false };
}

export function sharedRow(data, id, path, teamId) {
    return { ...data, id, teamId, sharedGameId: id, _sharedGamePath: path, sharedGamePath: path,
        isSharedGame: true, isPublicProjection: false };
}

const validRouteSegment = id => segment(id) && id === id.trim() && id.length <= 128 && !/^__[\s\S]*__$/.test(id);
export const isOrdinaryGameRequest = (teamId, gameId) =>
    validRouteSegment(teamId) && validRouteSegment(gameId) && !reserved(gameId);

export function shouldRecoverGame(team, teamId, gameId, games) {
    return isOrdinaryGameRequest(teamId, gameId) && team?.id === teamId && team.isDelegatedTeamContext === true
        && team.delegatedAccess?.full === true && team.delegatedAccess.classicStatsManager === true
        && !games.some(row => row?.id === gameId);
}

// null means confirmed absence, not a cache miss, denial or unvalidated response.
export async function readRequestedGame({ db, doc, getDoc }, teamId, gameId) {
    const snapshot = await getDoc(doc(db, 'teams', teamId, 'games', gameId));
    const data = readRecord(snapshot, `teams/${teamId}/games/${gameId}`, gameId, true);
    return data === null ? null : ordinaryRow(data, gameId, teamId);
}

const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const discarded = ['cancelled', 'canceled', 'deleted'];
export function eligibleAddition(row) {
    return (row.type == null || (typeof row.type === 'string' && ['', 'game'].includes(normalize(row.type))))
        && ![row.status, row.liveStatus].some(status => discarded.includes(normalize(status)));
}

export function needsSharedEvidence(row) {
    const id = row.sharedGameId;
    if (id == null || id === '') return false;
    if (!segment(id) || id !== id.trim()) throw loadError();
    return true;
}

export async function readSharedGames({ db, collectionGroup, query, where, getDocs }, teamId, strict = false) {
    const ref = collectionGroup(db, 'sharedGames');
    const columns = ['homeTeamId', 'awayTeamId'];
    const results = await Promise.allSettled(columns.map(async field => getDocs(query(ref, where(field, '==', teamId)))));
    // Preserve any non-permission SDK failure, even if another branch is denied.
    for (const result of results) {
        if (result.status === 'rejected' && !hasCode(result.reason, 'permission-denied')) throw result.reason;
    }
    if (strict) {
        const denied = results.find(result => result.status === 'rejected');
        if (denied) throw denied.reason;
    }
    const rows = new Map();
    results.forEach((result, index) => {
        if (result.status === 'rejected') return;
        for (const snapshot of queryRows(result.value)) {
            const path = snapshot?.ref?.path;
            const id = snapshot?.id;
            const parts = typeof path === 'string' ? path.split('/') : [];
            if (parts.length % 2 || !parts.every(segment) || parts.at(-2) !== 'sharedGames' || parts.at(-1) !== id) throw loadError();
            const data = readRecord(snapshot, path, id);
            if (data[columns[index]] !== teamId || (strict && Object.hasOwn(data, 'id') && data.id !== id)) throw loadError();
            if (rows.has(path)) continue;
            const row = sharedRow(data, id, path, teamId);
            rows.set(path, row);
        }
    });
    return [...rows.values()];
}

export function remergeWithRecoveredGame(games, row, shared, teamId) {
    return mergeGamesForTeam([...games.filter(game => game?.isSharedGame !== true && !reserved(game?.id)), row], shared, teamId);
}
