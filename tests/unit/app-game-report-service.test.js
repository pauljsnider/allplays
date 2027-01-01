import { dbWriter, storeFixture } from "../fixtures/completed-game-writer.js";
import { buildCompletedGamePlayerStatsPayload, buildCompletedGameTeamStatsPayload, resolvePostGameStatFields, resolvePostGameTeamStatFields, verifiedPlayerSplit } from "../../js/post-game-stat-editor.js";
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
    getConfigs: vi.fn(),
    getGame: vi.fn(),
    getGameEvents: vi.fn(),
    getPlayers: vi.fn(),
    getTeam: vi.fn(),
    getTeamStatsForGame: vi.fn()
}));

const firebaseMocks = vi.hoisted(() => ({
    db: {},
    functions: {},
    collection: vi.fn((db, path) => ({ db, path })),
    query: (ref, order) => ({ ...ref, order }),
    orderBy: field => field,
    getDocs: vi.fn(),
    httpsCallable: vi.fn()
}));

vi.mock('../../js/db.js', () => dbMocks);
vi.mock('../../js/firebase.js', () => firebaseMocks);

import { loadGameReportSections } from '../../apps/app/src/lib/gameReportService.ts';

function snapshot(docs) {
    return {
        forEach(callback) {
            docs.forEach((entry) => {
                callback({
                    id: entry.id,
                    data: () => entry.data
                });
            });
        }
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', sport: 'basketball' });
    dbMocks.getGame.mockResolvedValue({
        id: 'game-1',
        opponent: 'Falcons',
        status: 'completed',
        liveStatus: 'completed',
        homeScore: 42,
        awayScore: 38,
        summary: 'The Bears closed the game well.',
        opponentStats: {
            'opp-1': { name: 'Opp Guard', number: '2', pts: 8, fouls: 2 }
        }
    });
    dbMocks.getPlayers.mockResolvedValue([
        { id: 'player-1', name: 'Pat', number: '7' },
        { id: 'player-2', name: 'Sam', number: '9' },
        { id: 'player-3', name: 'Drew', number: '11' },
        { id: 'player-4', name: 'Casey', number: '15' }
    ]);
    dbMocks.getGameEvents.mockResolvedValue([
        { id: 'play-2', playerId: 'player-2', text: 'Sam grabbed a rebound', period: 'Q2', gameTime: '4:30', timestamp: { seconds: 1779393900 } },
        { id: 'play-1', playerId: 'player-1', statKey: 'pts', value: 2, text: 'Pat scored in transition', period: 'Q1', gameTime: '8:12', timestamp: { seconds: 1779393000 } }
    ]);
    dbMocks.getTeamStatsForGame.mockResolvedValue({ turnovers: 6, assists: 11 });
    firebaseMocks.getDocs.mockImplementation(async ref => ref.path.endsWith('/statTrackerConfigs') ? { docs: [{ id: 'cfg-1', data: () => ({ name: 'Standard', baseType: 'basketball', columns: ['PTS', 'REB'] }) }] } : snapshot([
        { id: 'player-1', data: { stats: { pts: 12, reb: 5, fouls: 1 }, timeMs: 1200000 } },
        { id: 'player-2', data: { stats: {}, timeMs: 0, didNotPlay: false } },
        { id: 'player-3', data: { stats: {}, timeMs: 0, didNotPlay: true, participationStatus: 'did-not-appear' } }
    ]));
});

describe('React app game report service', () => {
    it('loads game.html report sections from the existing data contracts', async () => {
        const report = await loadGameReportSections('team-1', 'game-1');

        expect(dbMocks.getTeam).toHaveBeenCalledWith('team-1', { includeInactive: true });
        expect(dbMocks.getGame).toHaveBeenCalledWith('team-1', 'game-1');
        expect(dbMocks.getPlayers).toHaveBeenCalledWith('team-1', { includeInactive: true });
        expect(firebaseMocks.collection).toHaveBeenCalledWith(firebaseMocks.db, 'teams/team-1/games/game-1/aggregatedStats');
        expect(dbMocks.getGameEvents).toHaveBeenCalledWith('team-1', 'game-1', { limit: 100 });
        expect(dbMocks.getTeamStatsForGame).toHaveBeenCalledWith('team-1', 'game-1');

        expect(report.summary).toBe('The Bears closed the game well.');
        expect(report.statKeys).toEqual(['pts', 'reb', 'fouls']);
        expect(report.playerRows[0]).toMatchObject({
            playerId: 'player-1',
            playerName: 'Pat',
            stats: { pts: 12, reb: 5, fouls: 1 },
            timeMs: 1200000
        });
        expect(report.visiblePlayerRows.map((player) => player.playerId)).toEqual(['player-1', 'player-2', 'player-3']);
        expect(report.deferredPlayerRows.map((player) => player.playerId)).toEqual(['player-4']);
        expect(report.visiblePlayerRows[1]).toMatchObject({
            playerId: 'player-2',
            didNotPlay: false,
            participated: false,
            participationStatus: '',
            participationSource: ''
        });
        expect(report.visiblePlayerRows[2]).toMatchObject({
            playerId: 'player-3',
            didNotPlay: true
        });
        expect(report.hasPlayingTime).toBe(true);
        expect(report.plays.map((play) => play.id)).toEqual(['play-1', 'play-2']);
        expect(report.opponentRows[0]).toMatchObject({
            id: 'opp-1',
            name: 'Opp Guard',
            stats: { pts: 8, fouls: 2 }
        });
        expect(report.teamStats).toEqual({ turnovers: 6, assists: 11 });
        expect(report.teamStatKeys).toEqual(['turnovers', 'assists']);
        expect(report.teamInsights.some((insight) => insight.title === 'Offensive catalyst')).toBe(true);
    });

    it('keeps the report shell usable when optional report subcollections fail', async () => {
        dbMocks.getConfigs.mockRejectedValue(new Error('configs unavailable'));
        dbMocks.getGameEvents.mockRejectedValue(new Error('events unavailable'));
        dbMocks.getTeamStatsForGame.mockRejectedValue(new Error('team stats unavailable'));
        firebaseMocks.getDocs.mockRejectedValue(new Error('stats unavailable'));

        const report = await loadGameReportSections('team-1', 'game-1');

        expect(report.playerRows).toHaveLength(4);
        expect(report.visiblePlayerRows).toHaveLength(0);
        expect(report.deferredPlayerRows).toHaveLength(4);
        expect(report.playerRows[0].stats).toEqual({});
        expect(report.plays).toEqual([]);
        expect(report.teamStats).toEqual({});
        expect(report.statKeys).toEqual(['ast', 'fouls', 'pts', 'rebs']);
        expect(report.emptyInsightsMessage).toContain('No post-game insights');
    });

    it('throws a clear error when the game report does not exist', async () => {
        dbMocks.getGame.mockResolvedValue(null);

        await expect(loadGameReportSections('team-1', 'missing-game')).rejects.toThrow('Game not found');
    });
});

it.each([true, false])('reads exact classic corrections from persisted writer snapshots (reverse=%s)', async reverse => {
    const f = storeFixture({});
    const savePlayer = dbWriter('setCompletedGamePlayerStats', f);
    const saveTeam = dbWriter('setCompletedGameTeamStats', f);
    const [touch, hidden] = reverse ? ['qa__touch', 'qa_touch'] : ['qa_touch', 'qa__touch'];
    const rawDefinitions = [{ id: hidden, visibility: 'private', scope: 'player' }];
    const resolvedConfig = { baseType: 'basketball', columns: ['PTS', 'Points', touch, '3-Pt'], statDefinitions: rawDefinitions };
    const stats = { pts: 12, [touch]: 4, retired_count: 17, '3pt': 5, fouls: 0 };
    const team = { turnovers: 3, team_touch: 8, team__touch: 7, teamtouch: 0 };
    f.rows.set(f.publicRef.path, { stats: { ...stats } });
    f.rows.set(f.teamRef.path, { stats: { ...team }, marker: 1 });
    for (const step of reverse ? [1, 0] : [0, 1]) {
        const publicRow = f.snapshot(f.publicRef).data().stats;
        const privateRow = f.snapshot(f.privateRef).data()?.stats ?? {};
        const statFields = resolvePostGameStatFields({ resolvedConfig, statsMap: { p: publicRow } });
        const key = step ? touch : 'pts';
        stats[key] = step ? 6 : 13;
        const payload = buildCompletedGamePlayerStatsPayload({ statFields, savedStats: publicRow, existingTimeMs: 42,
            values: { ...publicRow, [key]: stats[key], [hidden]: privateRow[hidden] ?? 77 } });
        expect(verifiedPlayerSplit({ publicRow, privateRow, statFields, resolvedConfig, rawDefinitions, proposed: payload.stats }))
            .toEqual({ publicStats: stats, privateStats: { [hidden]: 77 } });
        await savePlayer('t', 'g', 'p', { ...payload, expectedEpoch: '', statTrackerConfig: resolvedConfig });
        const teamStats = f.snapshot(f.teamRef).data().stats;
        const teamKey = step ? 'team_touch' : 'turnovers';
        team[teamKey] = step ? 10 : 5;
        await saveTeam('t', 'g', buildCompletedGameTeamStatsPayload({
            statFields: resolvePostGameTeamStatFields({ teamStats }), values: { ...teamStats, [teamKey]: team[teamKey] }
        }));
        expect(f.snapshot(f.publicRef).data().stats).toEqual(stats);
        expect(f.snapshot(f.privateRef).data().stats).toEqual({ [hidden]: 77 });
        expect(f.snapshot(f.teamRef).data()).toMatchObject({ stats: team, marker: 1 });
        firebaseMocks.getDocs.mockImplementation(async ref => ref.path === 'teams/t/statTrackerConfigs'
            ? { docs: [{ id: 'cfg-1', data: () => ({ name: 'Standard', ...resolvedConfig }) }] }
            : snapshot([{ id: 'player-1', data: f.snapshot(f.publicRef).data() }]));
        dbMocks.getTeamStatsForGame.mockResolvedValue(f.snapshot(f.teamRef).data().stats);
        const report = await loadGameReportSections('t', 'g');
        expect(report.statKeys).toEqual(['pts', touch, '3pt', 'fouls']);
        expect(report.visiblePlayerRows[0].stats).toEqual(stats);
        expect(report.teamStats).toEqual(team);
        expect(report.teamStatKeys).toEqual(Object.keys(team));
    }
});
