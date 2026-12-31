import * as firebase from './firebase.js?v=4433200';
import { projectSharedGameForTeam } from './shared-games.js?v=2';

import {
    segment, reserved, loadError, hasCode, queryRows, readRecord, ordinaryRow, sharedRow,
    isOrdinaryGameRequest, readRequestedGame, eligibleAddition, needsSharedEvidence, readSharedGames
} from './game-day-requested-game.js?v=1';

export function createGameDayEntryReads(sdk) {
    const { db, functions, httpsCallable, collection, doc, query, orderBy, getDocs, getDoc } = sdk;
    // Bind physical targets to original inventory rows, not copied route data.
    const recoveredMirrors = new WeakSet();
    const sharedTargets = new WeakMap();
    const call = async (name, payload) => (await httpsCallable(functions, name)(payload)).data;

    return {
        context: (teamId, gameId) => call('getGameDayEntryContext', gameId == null ? { teamId } : { teamId, gameId }),
        candidates: teamId => call('listGameDayCandidates', { teamId }),

        async managerGames(teamId, requestedGameId) {
            if (!segment(teamId)) throw loadError();
            const path = `teams/${teamId}/games`;
            const ref = collection(db, path);
            const ordered = query(ref, orderBy('date'));
            let result;
            try {
                result = await getDocs(ordered);
            } catch (error) {
                if (!hasCode(error, 'failed-precondition') || !/\b(?:requires an index|requires a composite index|missing index)\b/i.test(error.message)) throw error;
                result = await getDocs(ref);
            }
            const rows = queryRows(result).flatMap(snapshot => {
                const id = snapshot?.id;
                const data = readRecord(snapshot, `${path}/${id}`, id);
                return reserved(id) ? [] : [ordinaryRow(data, id, teamId)];
            });
            if (isOrdinaryGameRequest(teamId, requestedGameId) && !rows.some(row => row.id === requestedGameId)) {
                const row = await readRequestedGame(sdk, teamId, requestedGameId);
                if (row && eligibleAddition(row)) {
                    if (needsSharedEvidence(row)) recoveredMirrors.add(rows);
                    rows.push(row);
                }
            }
            return rows;
        },

        async sharedGames(teamId, inventory) {
            if (!segment(teamId)) throw loadError();
            const rows = await readSharedGames(sdk, teamId, recoveredMirrors.has(inventory));
            for (const row of rows) {
                sharedTargets.set(row, Object.freeze({ teamId, path: row.sharedGamePath, id: row.id }));
            }
            return rows;
        },

        async detail(teamId, target) {
            if (!segment(teamId)) throw loadError();
            if (target?.kind === 'ordinary') {
                const { id } = target;
                if (!segment(id) || reserved(id)) throw loadError();
                const snapshot = await getDoc(doc(db, 'teams', teamId, 'games', id));
                const data = readRecord(snapshot, `teams/${teamId}/games/${id}`, id, true);
                return data === null ? null : ordinaryRow(data, id, teamId);
            }
            if (target?.kind !== 'shared') throw loadError();
            const { row } = target;
            const evidence = sharedTargets.get(row);
            if (!evidence || evidence.teamId !== teamId || row.teamId !== teamId) throw loadError();
            const { path, id } = evidence;
            if (row.id !== id || row.sharedGameId !== id || row._sharedGamePath !== path || row.sharedGamePath !== path) throw loadError();
            const snapshot = await getDoc(doc(db, path));
            const data = readRecord(snapshot, path, id, true);
            if (data === null) return null;
            const projected = projectSharedGameForTeam(sharedRow(data, id, path, teamId), teamId);
            if (!projected) throw Object.assign(new Error('Game is no longer shared with this team.'), { code: 'permission-denied' });
            return { ...projected, type: data.type ?? projected.type };
        }
    };
}

export const gameDayEntryReads = createGameDayEntryReads(firebase);
