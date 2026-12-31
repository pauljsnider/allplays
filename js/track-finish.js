import { getLiveStatsEpoch, liveStatsMetadata, readLiveStatsForWrite } from './live-aggregate-stats.js?v=2';
import { splitPlayerStatsByVisibility } from './stat-leaderboards.js?v=10';

export const STANDARD_TRACKER_MAX_PRIMARY_BATCH_WRITES = 500;
export const STANDARD_TRACKER_MAX_EVENT_BATCH_WRITES = 500;
export const STANDARD_TRACKER_MAX_AGGREGATED_STATS_BATCH_WRITES = 450;

export function buildFinishEventDocumentId(index) {
    return `finish-log-${String(Number(index || 0) + 1).padStart(6, '0')}`;
}

export function buildNormalizedPlayerStats(playerStats = {}, columns = []) {
    const playerStatsByLowerKey = {};
    const normalizedStats = {};

    Object.entries(playerStats || {}).forEach(([statKey, value]) => {
        playerStatsByLowerKey[String(statKey).toLowerCase()] = Number(value) || 0;
    });

    (Array.isArray(columns) ? columns : []).forEach((col) => {
        const key = String(col || '').toLowerCase();
        normalizedStats[key] = Object.prototype.hasOwnProperty.call(playerStatsByLowerKey, key)
            ? playerStatsByLowerKey[key]
            : 0;
    });

    Object.entries(playerStats || {}).forEach(([statKey, value]) => {
        const normalizedKey = String(statKey).toLowerCase();
        if (normalizedStats[statKey] === undefined && normalizedStats[normalizedKey] === undefined) {
            normalizedStats[statKey] = Number(value) || 0;
        }
    });

    return normalizedStats;
}

function hasTrackedPlayerActivity(playerStats = {}, normalizedStats = {}, includeTimeMs = false) {
    const hasStatActivity = Object.entries(normalizedStats || {}).some(([key, value]) => {
        if (includeTimeMs && String(key).toLowerCase() === 'time') return false;
        return Number(value) !== 0;
    });

    if (hasStatActivity) return true;

    return includeTimeMs && (Number(playerStats.time) || 0) > 0;
}

export function buildAggregatedStatsWrites({ players = [], playerStatsByPlayerId = {}, playerParticipationByPlayerId = {}, columns = [], statTrackerConfig = {}, includeTimeMs = false } = {}) {
    const safePlayers = Array.isArray(players) ? players : [];
    const safeStatsByPlayerId = playerStatsByPlayerId && typeof playerStatsByPlayerId === 'object'
        ? playerStatsByPlayerId
        : {};
    const safeParticipationByPlayerId = playerParticipationByPlayerId && typeof playerParticipationByPlayerId === 'object'
        ? playerParticipationByPlayerId
        : {};

    return safePlayers.map((player) => {
        const hasPlayerStatsRecord = Object.prototype.hasOwnProperty.call(safeStatsByPlayerId, player.id);
        const playerStats = hasPlayerStatsRecord ? safeStatsByPlayerId[player.id] || {} : {};

        const normalizedStats = buildNormalizedPlayerStats(playerStats, columns);
        const participation = safeParticipationByPlayerId[player.id] || {};
        const hasStoredParticipation = participation.participated === true
            || participation.participated === false
            || participation.didNotPlay === true
            || ['appeared', 'did-not-appear'].includes(participation.participationStatus);
        const hasActivity = hasTrackedPlayerActivity(playerStats, normalizedStats, includeTimeMs);
        const playerAppeared = hasActivity || (hasStoredParticipation
            ? participation.didNotPlay !== true && (participation.participated === true || participation.participationStatus === 'appeared')
            : false);
        // If we are including timeMs, ensure the internal 'time' accumulator is not persisted as a stat.
        if (includeTimeMs && normalizedStats.time !== undefined) {
            delete normalizedStats.time;
        }
        const { publicStats, privateStats } = splitPlayerStatsByVisibility(statTrackerConfig, normalizedStats);

        const playerNumber = player.number ?? player.num ?? '';
        const baseParticipationData = {
            playerName: player.name,
            playerNumber,
            participated: playerAppeared,
            participationStatus: playerAppeared ? 'appeared' : 'did-not-appear',
            participationSource: 'standard-tracker-finish',
            ...(playerAppeared ? {} : { didNotPlay: true })
        };
        const publicData = {
            ...baseParticipationData,
            stats: publicStats
        };
        const privateData = Object.keys(privateStats).length > 0 ? {
            ...baseParticipationData,
            stats: privateStats
        } : null;

        if (includeTimeMs) {
            publicData.timeMs = Number(playerStats.time) || 0;
            if (privateData) {
                privateData.timeMs = Number(playerStats.time) || 0;
            }
        }

        return {
            playerId: player.id,
            publicData,
            privateData
        };
    });
}

export async function commitStandardTrackerFinishData({
    db,
    runTransaction,
    expectedEpoch,
    doc,
    collection,
    teamId,
    gameId,
    currentUserUid,
    serverTimestamp,
    gameLog = [],
    players = [],
    playerStatsByPlayerId = {},
    playerParticipationByPlayerId = {},
    columns = [],
    statTrackerConfig = {},
    finalHome,
    finalAway,
    summary,
    opponentStats = {},
    maxPrimaryBatchWrites = STANDARD_TRACKER_MAX_PRIMARY_BATCH_WRITES,
    maxEventBatchWrites = STANDARD_TRACKER_MAX_EVENT_BATCH_WRITES,
    maxAggregatedStatsBatchWrites = STANDARD_TRACKER_MAX_AGGREGATED_STATS_BATCH_WRITES,
    includeTimeMs = false
} = {}) {
    if (typeof expectedEpoch !== 'string' || typeof runTransaction !== 'function') {
        throw new Error('Missing player totals reset epoch or transaction support.');
    }
    if (typeof currentUserUid !== 'string' || !currentUserUid.trim() || typeof serverTimestamp !== 'function') {
        throw new Error('Missing scorer or server timestamp for completion attribution.');
    }
    const gameRef = doc(db, `teams/${teamId}/games`, gameId);
    // Stage each bounded chunk, then validate its epoch and every existing stat
    // destination before any writes. SDK retries re-read after a racing reset.
    function writeBatch() {
        const writes = [];
        return {
            set: (ref, data) => writes.push({ kind: 'set', ref, data }),
            update: (ref, data) => writes.push({ kind: 'update', ref, data }),
            delete: (ref) => writes.push({ kind: 'delete', ref }),
            async commit() {
                await runTransaction(db, async transaction => {
                    const game = (await transaction.get(gameRef)).data();
                    if (!game || getLiveStatsEpoch(game) !== expectedEpoch) {
                        throw new Error('Tracking reset changed; finish was not saved.');
                    }
                    const statWrites = writes.filter(write => /\/(aggregatedStats|privatePlayerStats)\//.test(write.ref.path));
                    const rows = await Promise.all(statWrites.map(write => transaction.get(write.ref)));
                    rows.forEach(row => readLiveStatsForWrite(row.data() || {}, game));
                    for (const write of writes) {
                        if (write.kind === 'delete') transaction.delete(write.ref);
                        else if (write.kind === 'update') {
                            // This is the final game update. Recompute attribution for every
                            // transaction attempt without modifying the staged patch.
                            const firstCompletion = ['scheduled', 'live'].includes(game.status ?? 'scheduled')
                                && game.liveStatus !== 'completed';
                            transaction.update(write.ref, firstCompletion
                                ? { ...write.data, completedBy: currentUserUid, completedAt: serverTimestamp() }
                                : write.data);
                        } else {
                            const isEpochBound = /\/(events|aggregatedStats|privatePlayerStats)\//.test(write.ref.path);
                            transaction.set(write.ref, isEpochBound ? { ...write.data, ...liveStatsMetadata(game) } : write.data);
                        }
                    }
                });
            }
        };
    }
    const safeGameLog = Array.isArray(gameLog) ? gameLog : [];
    const legacyPrimaryBatchWriteCount = safeGameLog.length + 1;
    const aggregatedStatsWrites = buildAggregatedStatsWrites({
        players,
        playerStatsByPlayerId,
        playerParticipationByPlayerId,
        columns,
        statTrackerConfig,
        includeTimeMs
    });

    const eventBatchSizes = [];
    let eventBatch = null;
    let eventBatchWriteCount = 0;

    function ensureEventBatch() {
        if (!eventBatch) {
            eventBatch = writeBatch(db);
        }
    }

    async function commitEventBatch() {
        if (!eventBatch || eventBatchWriteCount === 0) return;
        eventBatchSizes.push(eventBatchWriteCount);
        await eventBatch.commit();
        eventBatch = null;
        eventBatchWriteCount = 0;
    }

    for (const [eventIndex, entry] of safeGameLog.entries()) {
        if (eventBatchWriteCount >= maxEventBatchWrites) {
            await commitEventBatch();
        }
        ensureEventBatch();
        const eventRef = doc(db, `teams/${teamId}/games/${gameId}/events`, buildFinishEventDocumentId(eventIndex));
        eventBatch.set(eventRef, {
            text: entry.text,
            gameTime: entry.time ?? entry.clock,
            period: entry.period,
            timestamp: entry.timestamp || entry.ts || Date.now(),
            type: entry.undoData?.type || 'game_log',
            playerId: entry.undoData?.playerId || null,
            statKey: entry.undoData?.statKey || null,
            value: entry.undoData?.value || null,
            isOpponent: entry.undoData?.isOpponent || false,
            createdBy: currentUserUid
        });
        eventBatchWriteCount += 1;
    }
    await commitEventBatch();

    const aggregatedStatsBatchSizes = [];
    let statsBatch = null;
    let statsBatchWriteCount = 0;

    function ensureStatsBatch() {
        if (!statsBatch) {
            statsBatch = writeBatch(db);
        }
    }

    async function commitStatsBatch() {
        if (!statsBatch || statsBatchWriteCount === 0) return;
        aggregatedStatsBatchSizes.push(statsBatchWriteCount);
        await statsBatch.commit();
        statsBatch = null;
        statsBatchWriteCount = 0;
    }

    for (const { playerId, publicData, privateData } of aggregatedStatsWrites) {
        const writeCount = 2;
        if (statsBatchWriteCount > 0 && statsBatchWriteCount + writeCount > maxAggregatedStatsBatchWrites) {
            await commitStatsBatch();
        }

        ensureStatsBatch();
        const statsRef = doc(db, `teams/${teamId}/games/${gameId}/aggregatedStats`, playerId);
        const privateStatsRef = doc(db, `teams/${teamId}/games/${gameId}/privatePlayerStats`, playerId);
        statsBatch.set(statsRef, publicData);
        statsBatchWriteCount += 1;

        if (privateData) {
            statsBatch.set(privateStatsRef, privateData);
        } else {
            statsBatch.delete(privateStatsRef);
        }
        statsBatchWriteCount += 1;
    }
    await commitStatsBatch();

    const gameUpdateBatch = writeBatch(db);
    gameUpdateBatch.update(gameRef, {
        homeScore: finalHome,
        awayScore: finalAway,
        scoreOrientation: 'team-opponent',
        ...(typeof summary === 'string' ? { summary } : {}),
        status: 'completed',
        opponentStats
    });
    await gameUpdateBatch.commit();

    return {
        primaryBatchWriteCount: legacyPrimaryBatchWriteCount,
        eventBatchSizes,
        gameUpdateBatchSize: 1,
        aggregatedStatsBatchSizes,
        aggregatedStatsWriteCount: aggregatedStatsBatchSizes.reduce((total, size) => total + size, 0)
    };
}

// Publish the new epoch before cleanup so an old-session finish cannot recreate
// rows after their cleanup chunk. Every cleanup chunk checks the new epoch, so
// another reset cannot cause this operation to delete its accepted rows.
export async function resetStandardTrackerData({ db, runTransaction, doc, collection, getDocs,
    teamId, gameId, expectedEpoch, resetEventId = crypto.randomUUID(), resetAt = Date.now() }) {
    if (typeof expectedEpoch !== 'string' || !resetEventId) throw new Error('Missing reset epoch.');
    const gameRef = doc(db, `teams/${teamId}/games`, gameId);
    const patch = { liveResetEventId: resetEventId, liveResetAt: resetAt,
        homeScore: 0, awayScore: 0, opponentStats: {}, status: 'scheduled', summary: '' };
    async function transact(epoch, callback) {
        await runTransaction(db, async transaction => {
            const game = (await transaction.get(gameRef)).data();
            if (!game || getLiveStatsEpoch(game) !== epoch) {
                throw new Error('Tracking reset changed; reload before resetting again.');
            }
            await callback(transaction, game);
        });
    }
    await transact(expectedEpoch, transaction => transaction.update(gameRef, patch));
    const resetEpoch = getLiveStatsEpoch(patch);
    const snapshots = await Promise.all(['events', 'aggregatedStats', 'privatePlayerStats'].map(name =>
        getDocs(collection(db, `teams/${teamId}/games/${gameId}/${name}`))));
    const refs = snapshots.flatMap(snapshot => snapshot.docs.map(row => row.ref));
    for (let start = 0; start < refs.length; start += 450) {
        const chunk = refs.slice(start, start + 450);
        await transact(resetEpoch, async transaction => {
            const rows = await Promise.all(chunk.map(ref => transaction.get(ref)));
            rows.forEach((row, index) => {
                const data = row.data();
                if (data?.liveStatsVersion === 1 && data.liveStatsEpoch === resetEpoch) return;
                transaction.delete(chunk[index]);
            });
        });
    }
    await transact(resetEpoch, transaction => transaction.update(gameRef, patch));
    return patch;
}
