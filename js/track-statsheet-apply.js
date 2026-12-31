import { splitPlayerStatsByVisibility } from './stat-leaderboards.js?v=10';
export function isTrackStatsheetPointsColumn(colOrKey) {
    const upper = String(colOrKey || '').toUpperCase();
    return upper === 'PTS' || upper === 'POINTS' || upper === 'GOALS';
}

export function getTrackStatsheetPointsKey(columns = []) {
    const match = (columns || []).find((col) => isTrackStatsheetPointsColumn(col));
    return String(match || 'PTS').toLowerCase();
}

export function validateTrackStatsheetApplyRows(homeRows = []) {
    const includedHome = (homeRows || []).filter((row) => row?.include);

    if (includedHome.length === 0) {
        return {
            ok: false,
            alertMessage: 'Please review or map at least one home player before applying.'
        };
    }

    const unmatched = includedHome.filter((row) => !row?.mappedPlayerId);
    if (unmatched.length > 0) {
        return {
            ok: false,
            alertMessage: 'Please map every included home row to a roster player or uncheck it.'
        };
    }

    const duplicateCheck = new Set();
    for (const row of includedHome) {
        if (duplicateCheck.has(row.mappedPlayerId)) {
            return {
                ok: false,
                alertMessage: 'A roster player is selected more than once. Please fix duplicates.'
            };
        }
        duplicateCheck.add(row.mappedPlayerId);
    }

    return {
        ok: true,
        includedHome
    };
}

export function buildTrackStatsheetApplyPlan({
    includedHome = [],
    includedVisitor = [],
    roster = [],
    columns = [],
    statTrackerConfig = {},
    homeScore = 0,
    awayScore = 0,
    statSheetPhotoUrl = null
} = {}) {
    const pointsKey = getTrackStatsheetPointsKey(columns);

    const aggregatedStatsWrites = includedHome.reduce((writes, row) => {
        const player = (roster || []).find((candidate) => candidate.id === row.mappedPlayerId);
        if (!player) {
            return writes;
        }

        const stats = {
            [pointsKey]: Number(row.totalPoints || 0) || 0,
            fouls: Number(row.fouls || 0) || 0
        };

        const { publicStats, privateStats } = splitPlayerStatsByVisibility(statTrackerConfig, stats);
        writes.push({
            playerId: player.id,
            data: {
                playerName: player.name,
                playerNumber: player.number,
                participated: true,
                participationStatus: 'appeared',
                participationSource: 'statsheet-import',
                stats: publicStats
            },
            ...(Object.keys(privateStats).length ? { privateData: { stats: privateStats, participated: true, participationSource: 'statsheet-import' } } : {})
        });
        return writes;
    }, []);

    const opponentStats = {};
    includedVisitor.forEach((row, index) => {
        const opponentId = `statsheet_${index + 1}`;
        opponentStats[opponentId] = {
            name: row.name || '',
            number: row.number || '',
            [pointsKey]: Number(row.totalPoints || 0) || 0,
            fouls: Number(row.fouls || 0) || 0
        };
    });

    return {
        aggregatedStatsWrites,
        gameUpdate: {
            homeScore: Number(homeScore || 0) || 0,
            scoreOrientation: 'team-opponent',
            awayScore: Number(awayScore || 0) || 0,
            opponentStats,
            status: 'completed',
            liveStatus: 'scheduled',
            liveHasData: false,
            liveClockMs: 0,
            liveClockRunning: false,
            liveClockPeriod: 'Q1',
            liveLineup: {
                onCourt: [],
                bench: []
            },
            statSheetPhotoUrl: statSheetPhotoUrl || null
        }
    };
}
