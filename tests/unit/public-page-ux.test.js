import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    cleanPlayByPlayText,
    filterMeaningfulOpponentPlayers,
    filterRecentAndUpcomingScheduleEvents,
    formatStatColumnHeader,
    formatStatLabelForCount,
    getInitials,
    getScoringUnitForSport,
    renderAvatarMarkup,
    renderGameVisualsMarkup,
    renderPlayerTrendChartMarkup,
    renderTeamPerformanceGraphs,
    resolveGameScoresForTeam
} from '../../js/public-page-ux.js';

describe('public-page-ux helpers', () => {
    it('preserves real player photos in renderAvatarMarkup and falls back to monogram initials otherwise', () => {
        const withPhoto = renderAvatarMarkup({
            photoUrl: 'https://cdn.example.com/will.jpg',
            name: 'Will Snider'
        });
        expect(withPhoto).toContain('<img ');
        expect(withPhoto).toContain('https://cdn.example.com/will.jpg');
        expect(withPhoto).toContain('alt="Will Snider"');

        const withoutPhoto = renderAvatarMarkup({
            photoUrl: '',
            name: 'Bennett Kurtz'
        });
        expect(withoutPhoto).not.toContain('<img ');
        expect(withoutPhoto).toContain('>BK<');
        expect(getInitials('Will Snider')).toBe('WS');
    });

    it('escapes malicious names and URLs in avatars and SVG graphs', () => {
        const xssAvatar = renderAvatarMarkup({
            photoUrl: 'https://cdn.example.com/a.jpg" onerror="alert(1)',
            name: '<script>alert(1)</script>'
        });
        expect(xssAvatar).not.toContain('<script>');
        expect(xssAvatar).toContain('&quot;');

        const chartHtml = renderTeamPerformanceGraphs({
            games: [
                { id: 'g1', status: 'completed', date: '2026-12-19T18:00:00Z', homeScore: 2, awayScore: 11, opponent: '<img src=x onerror=alert(1)>' }
            ],
            sport: 'Soccer',
            teamName: '<b>Vipers</b>',
            teamId: 'team-1'
        });
        expect(chartHtml).toContain('<svg');
        expect(chartHtml).not.toContain('<img src=x');
        expect(chartHtml).not.toContain('<b>Vipers</b>');
    });

    it('humanizes raw stat column keys and singularizes count labels', () => {
        expect(formatStatColumnHeader('SHOTS_ON_TARGET')).toEqual({ short: 'SOT', full: 'Shots on Target' });
        expect(formatStatColumnHeader('CUSTOM_STAT_KEY')).toEqual({ short: 'Custom Stat Key', full: 'Custom Stat Key' });
        expect(formatStatLabelForCount('GOALS', 1)).toBe('Goal');
        expect(formatStatLabelForCount('GOALS', 2)).toBe('Goals');
        expect(formatStatLabelForCount('SHOTS', 1)).toBe('Shot');
        expect(formatStatLabelForCount('SHOTS', 3)).toBe('Shots');
        expect(formatStatLabelForCount('ASSISTS', 1)).toBe('Assist');
    });

    it('adapts scoring units by sport and strips unset #- prefixes in play-by-play text', () => {
        expect(getScoringUnitForSport('Soccer').plural).toBe('Goals');
        expect(getScoringUnitForSport('Baseball').plural).toBe('Runs');
        expect(getScoringUnitForSport('Basketball').plural).toBe('Points');

        expect(cleanPlayByPlayText('#- Dominic Persell +1 SAVES')).toBe('Dominic Persell +1 SAVES');
        expect(cleanPlayByPlayText('#12 Will Snider +1 GOALS')).toBe('#12 Will Snider +1 GOALS');
    });

    it('collapses duplicate all-zero generic opponent placeholder rows', () => {
        const players = [
            { id: '1', number: '-', name: 'Opponent Player', stats: { GOALS: 11, SHOTS: 0 } },
            { id: '2', number: '-', name: 'Opponent Player', stats: { GOALS: 0, SHOTS: 0 } },
            { id: '3', number: '-', name: 'Opponent Player', stats: { GOALS: 0, SHOTS: 0 } }
        ];
        const filtered = filterMeaningfulOpponentPlayers(players, ['GOALS', 'SHOTS']);
        expect(filtered).toHaveLength(1);
        expect(filtered[0].id).toBe('1');
    });

    it('filters schedule to the last 3 completed games plus upcoming games', () => {
        const now = new Date('2026-12-20T12:00:00Z');
        const cutoff = new Date(now.getTime() - 3 * 60 * 60 * 1000);
        const events = [
            { id: 'c1', type: 'db', status: 'completed', isPractice: false, date: new Date('2026-12-01T18:00:00Z'), opponent: 'Old' },
            { id: 'c2', type: 'db', status: 'completed', isPractice: false, date: new Date('2026-12-12T18:00:00Z'), opponent: 'Third' },
            { id: 'c3', type: 'db', status: 'completed', isPractice: false, date: new Date('2026-12-13T18:00:00Z'), opponent: 'Second' },
            { id: 'c4', type: 'db', status: 'completed', isPractice: false, date: new Date('2026-12-19T18:00:00Z'), opponent: 'Latest' },
            { id: 'u1', type: 'db', status: 'scheduled', isPractice: false, date: new Date('2026-12-27T18:00:00Z'), opponent: 'Next' },
            { id: 'x1', type: 'db', status: 'scheduled', isPractice: false, isCancelled: true, date: new Date('2026-12-28T18:00:00Z'), opponent: 'Cancelled' }
        ];

        const { completedGames, upcomingEvents, combined } = filterRecentAndUpcomingScheduleEvents(events, { cutoff, recentLimit: 3 });
        expect(completedGames.map((e) => e.id)).toEqual(['c4', 'c3', 'c2']);
        expect(upcomingEvents.map((e) => e.id)).toEqual(['u1']);
        expect(combined.map((e) => e.id)).toEqual(['c4', 'c3', 'c2', 'u1']);
    });

    it('resolves away-game venue, team-opponent, legacy tracker, and shared-mirror scores consistently with season-record', () => {
        expect(resolveGameScoresForTeam({
            isHome: false,
            scoreOrientation: 'venue',
            homeScore: 1,
            awayScore: 3
        })).toEqual({ teamScore: 3, opponentScore: 1, result: 'W' });

        expect(resolveGameScoresForTeam({
            isHome: false,
            scoreOrientation: 'team-opponent',
            homeScore: 3,
            awayScore: 1
        })).toEqual({ teamScore: 3, opponentScore: 1, result: 'W' });

        expect(resolveGameScoresForTeam({
            isHome: false,
            liveHasData: true,
            homeScore: 3,
            awayScore: 1
        })).toEqual({ teamScore: 3, opponentScore: 1, result: 'W' });

        expect(resolveGameScoresForTeam({
            isHome: false,
            sharedScheduleSourceTeamId: 'source-team-1',
            homeScore: 3,
            awayScore: 1
        })).toEqual({ teamScore: 3, opponentScore: 1, result: 'W' });

        const chartHtml = renderTeamPerformanceGraphs({
            games: [
                {
                    id: 'away-win',
                    status: 'completed',
                    date: '2026-12-19T18:00:00Z',
                    isHome: false,
                    scoreOrientation: 'venue',
                    homeScore: 1,
                    awayScore: 3,
                    opponent: 'Road Rival'
                }
            ],
            sport: 'Soccer',
            teamName: 'Vipers',
            teamId: 'team-1'
        });
        expect(chartHtml).toContain('aria-label="1 wins, 0 losses, 0 ties"');
        expect(chartHtml).toContain('3-1');
    });

    it('filters team performance graphs to the selected season and excludes exhibition games', () => {
        const games = [
            {
                id: 'prev-season-win',
                status: 'completed',
                seasonLabel: '2025',
                date: '2025-10-10T18:00:00Z',
                homeScore: 4,
                awayScore: 1,
                opponent: 'Last Year Rival'
            },
            {
                id: 'current-season-loss',
                status: 'completed',
                seasonLabel: '2026',
                date: '2026-10-10T18:00:00Z',
                homeScore: 0,
                awayScore: 2,
                opponent: 'Current Rival'
            },
            {
                id: 'current-exhibition-win',
                status: 'completed',
                seasonLabel: '2026',
                countsTowardSeasonRecord: false,
                date: '2026-10-12T18:00:00Z',
                homeScore: 6,
                awayScore: 0,
                opponent: 'Exhibition Opponent'
            }
        ];

        const season2026 = renderTeamPerformanceGraphs({
            games,
            sport: 'Soccer',
            teamName: 'Vipers',
            teamId: 'team-1',
            seasonLabel: '2026'
        });
        expect(season2026).toContain('aria-label="0 wins, 1 losses, 0 ties"');
        expect(season2026).toContain('Current Rival');
        expect(season2026).not.toContain('Last Year Rival');
        expect(season2026).not.toContain('Exhibition Opponent');

        const teamHtml = readFileSync(new URL('../../team.html', import.meta.url), 'utf8');
        expect(teamHtml).toContain('renderTeamPerformanceGraphsSection(seasonFilterLabel);');
    });

    it('applies negative score corrections and reconciles game visuals to authoritative final score', () => {
        const correctedVisuals = renderGameVisualsMarkup({
            teamName: 'Team',
            opponentName: 'Opponent',
            teamScore: 0,
            opponentScore: 0,
            statsMap: {},
            statKeys: ['GOALS'],
            statLabels: {},
            events: [
                { text: '#7 Pat +1 GOALS', period: 'H1' },
                { text: '#7 Pat -1 GOALS', period: 'H1' }
            ]
        });
        expect(correctedVisuals).toContain('Team (0)');
        expect(correctedVisuals).toContain('Opponent (0)');
        expect(correctedVisuals).not.toContain('Team (1)');
    });

    it('renders SVG game visuals and player trend charts from public game data', () => {
        const gameVisuals = renderGameVisualsMarkup({
            teamName: 'Vipers',
            opponentName: 'Wolfpack KC',
            teamScore: 2,
            opponentScore: 11,
            statsMap: { p1: { GOALS: 2, SHOTS: 3 }, p2: { SAVES: 17 } },
            statKeys: ['GOALS', 'SHOTS', 'SAVES'],
            statLabels: {},
            events: [
                { text: 'Opponent Player (Opp) +1 GOALS', period: 'H1' },
                { text: '#- Will Snider +1 GOALS', period: 'H1' }
            ]
        });
        expect(gameVisuals).toContain('Scoring Progression');
        expect(gameVisuals).toContain('Vipers Key Totals');
        expect(gameVisuals).toContain('<svg');

        const playerTrend = renderPlayerTrendChartMarkup({
            perGameStats: [
                { gameId: 'g1', date: new Date('2026-12-13T18:00:00Z'), opponent: 'Rams', stats: { SHOTS: 1, GOALS: 0 } },
                { gameId: 'g2', date: new Date('2026-12-19T18:00:00Z'), opponent: 'Wolfpack KC', stats: { SHOTS: 3, GOALS: 0 } }
            ],
            statKeys: ['SHOTS', 'GOALS'],
            selectedStat: 'SHOTS',
            selectedGameId: 'g2',
            teamId: 't1'
        });
        expect(playerTrend).toContain('Game-by-Game Production');
        expect(playerTrend).toContain('data-player-trend-stat="SHOTS"');
        expect(playerTrend).toContain('Avg 2.0 / gm');
        expect(playerTrend).not.toMatch(/<svg[\s\S]*Avg 2\.0[\s\S]*<\/svg>/);

        const autoSelectedTrend = renderPlayerTrendChartMarkup({
            perGameStats: [
                { gameId: 'g1', date: new Date('2026-12-13T18:00:00Z'), opponent: 'Rams', stats: { assists: 0, goals: 1, shots: 4 } },
                { gameId: 'g2', date: new Date('2026-12-19T18:00:00Z'), opponent: 'Wolfpack KC', stats: { assists: 0, goals: 0, shots: 3 } }
            ],
            statKeys: ['assists', 'goals', 'shots'],
            selectedStat: '',
            teamId: 't1'
        });
        expect(autoSelectedTrend).toContain('aria-label="Game by game shots trend chart"');
        expect(autoSelectedTrend).toContain('Avg 3.5 / gm');
    });
});

describe('public pages banner and layout contracts', () => {
    it('adds the shared ap-page-banner across all team-associated public pages', () => {
        for (const file of ['team.html', 'game.html', 'player.html', 'teams.html', 'athlete-profile.html']) {
            const html = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
            expect(html, `${file} should include ap-page-banner`).toContain('ap-page-banner');
        }
    });

    it('prioritizes schedule and public graphs ahead of team-advanced-stats on team.html', () => {
        const html = readFileSync(new URL('../../team.html', import.meta.url), 'utf8');
        expect(html.indexOf('id="schedule-list"')).toBeLessThan(html.indexOf('id="team-performance-graphs"'));
        expect(html.indexOf('id="team-performance-graphs"')).toBeLessThan(html.indexOf('id="team-advanced-stats"'));
    });

    it('renders roster, overview, and graphs before awaiting secondary async tasks on team.html', () => {
        const html = readFileSync(new URL('../../team.html', import.meta.url), 'utf8');
        expect(html.indexOf('// Render Roster immediately using already-loaded players')).toBeLessThan(
            html.indexOf('const scheduleTask = (async () => {')
        );
        expect(html.indexOf('renderTeamPerformanceGraphsSection(seasonFilterLabel);')).toBeLessThan(
            html.indexOf('const scheduleTask = (async () => {')
        );
        const sponsorBlockStart = html.indexOf('const adSpaceSponsorsTask = (async () => {');
        const sponsorBlockEnd = html.indexOf('const localAttractionsTask =', sponsorBlockStart);
        const sponsorBlock = html.slice(sponsorBlockStart, sponsorBlockEnd);
        expect(sponsorBlock).toContain('renderTournamentStandingsSection(tournamentStandings, team);');
        expect(sponsorBlock).toContain('renderScheduleFromControls();');
    });

    it('renders player hero header before awaiting per-game stats on player.html and parallelizes legacy game reads on game.html', () => {
        const playerHtml = readFileSync(new URL('../../player.html', import.meta.url), 'utf8');
        expect(playerHtml.indexOf("document.getElementById('player-header').innerHTML =")).toBeLessThan(
            playerHtml.indexOf('const managerStatLoad =')
        );
        const gameHtml = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
        expect(gameHtml).toContain('const legacyParallelReads = !diamondGame');
    });

    it('orders the player trend, analytics, videos and stats tabs without padding blank overview cards', () => {
        const html = readFileSync(new URL('../../player.html', import.meta.url), 'utf8');
        const positions = ['player-header', 'season-overview', 'player-trend-chart-section', 'advanced-stats', 'content-clips', 'tab-games']
            .map(id => html.indexOf(`id="${id}"`));
        expect(positions).not.toContain(-1);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
        expect(html).not.toContain("overviewCards.push({ label: '—', value: '—', sub: '' });");
    });

    it('uses preferPublicProjection for anonymous visitors and avoids duplicate getGames in team.html schedule tracking', () => {
        const teamHtml = readFileSync(new URL('../../team.html', import.meta.url), 'utf8');
        const gameHtml = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
        const playerHtml = readFileSync(new URL('../../player.html', import.meta.url), 'utf8');

        expect(teamHtml).toContain('const preferPublicProjection = !currentUser;');
        expect(teamHtml).toContain('getTeam(teamId, { preferPublicProjection })');
        expect(teamHtml).toContain('getGames(teamId, { preferPublicProjection })');
        expect(teamHtml).toContain('getTrackedCalendarEventUids(teamId, dbGames)');

        expect(gameHtml).toContain('const preferPublicProjection = !currentUser;');
        expect(gameHtml).toContain('getTeam(teamId, { includeInactive: true, preferPublicProjection })');
        expect(gameHtml).toContain('getGame(teamId, gameId, { exactPublicDiamondReport: true, preferPublicProjection })');

        expect(playerHtml).toContain('const preferPublicProjection = !currentUser;');
        expect(playerHtml).toContain('getTeam(teamId, { preferPublicProjection })');
        expect(playerHtml).toContain('getGames(teamId, { preferPublicProjection })');
    });
});

