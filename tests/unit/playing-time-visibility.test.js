import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    EXCLUDE_PLAYING_TIME_AI_INSTRUCTION,
    appendExcludePlayingTimeAiInstruction,
    filterPlayingTimeStatColumns,
    filterPlayingTimeStatEntries,
    filterPlayingTimeStatsByPlayer,
    isPlayingTimeExcluded,
    isPlayingTimeStatKey
} from '../../js/playing-time-visibility.js';
import { generateGameInsights, generatePlayerGameInsights } from '../../js/post-game-insights.js';

function readRepoFile(relativePath) {
    return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

describe('playing-time visibility helpers', () => {
    it('detects excludePlayingTime on team or game projection and defaults to false', () => {
        expect(isPlayingTimeExcluded()).toBe(false);
        expect(isPlayingTimeExcluded({ team: {}, game: {} })).toBe(false);
        expect(isPlayingTimeExcluded({ team: { excludePlayingTime: false }, game: { excludePlayingTime: false } })).toBe(false);
        expect(isPlayingTimeExcluded({ team: { excludePlayingTime: true } })).toBe(true);
        expect(isPlayingTimeExcluded({ game: { excludePlayingTime: true } })).toBe(true);
    });

    it('matches playing-time stat keys without touching regular stat keys', () => {
        for (const key of ['min', 'MIN', 'mins', 'minutes', 'time', 'timeMs', 'playingTime', 'playing_time', 'Playing Time']) {
            expect(isPlayingTimeStatKey(key)).toBe(true);
        }
        for (const key of ['pts', 'reb', 'ast', 'stl', 'blk', 'to', 'fouls', 'fgm', 'ftm', 'goals', 'saves']) {
            expect(isPlayingTimeStatKey(key)).toBe(false);
        }
    });

    it('filters playing-time keys and columns only when excludePlayingTime is enabled', () => {
        const stats = { pts: 12, reb: 4, min: 22, timeMs: 1320000, playing_time: 18 };
        expect(filterPlayingTimeStatEntries(stats, false)).toEqual(stats);
        expect(filterPlayingTimeStatEntries(stats, true)).toEqual({ pts: 12, reb: 4 });

        const columns = ['PTS', 'REB', 'MIN', 'TIME', 'AST'];
        expect(filterPlayingTimeStatColumns(columns, false)).toEqual(columns);
        expect(filterPlayingTimeStatColumns(columns, true)).toEqual(['PTS', 'REB', 'AST']);

        expect(filterPlayingTimeStatsByPlayer({ p1: stats }, true)).toEqual({ p1: { pts: 12, reb: 4 } });
    });

    it('appends AI prompt instruction once only when excludePlayingTime is enabled', () => {
        const basePrompt = 'Write a match report.';
        expect(appendExcludePlayingTimeAiInstruction(basePrompt, false)).toBe(basePrompt);

        const guarded = appendExcludePlayingTimeAiInstruction(basePrompt, true);
        expect(guarded).toContain(EXCLUDE_PLAYING_TIME_AI_INSTRUCTION);
        expect(appendExcludePlayingTimeAiInstruction(guarded, true)).toBe(guarded);
    });
});

describe('post-game insights playing-time toggle', () => {
    const baseInput = {
        team: { name: 'Sun Devils' },
        game: { status: 'completed', liveStatus: 'completed' },
        players: [
            { id: 'p1', name: 'James Hali', number: '2' },
            { id: 'p2', name: 'Will Snider', number: '0' }
        ],
        statsMap: {
            p1: { pts: 14, reb: 6, fouls: 2 },
            p2: { pts: 8, ast: 3, fouls: 1 }
        },
        timeMap: {
            p1: 34.8 * 60 * 1000,
            p2: 20.8 * 60 * 1000
        },
        events: []
    };

    it('includes Rotation pattern and Workload insights when excludePlayingTime is off', () => {
        const result = generateGameInsights(baseInput);
        expect(result.teamInsights.some((item) => item.title === 'Rotation pattern')).toBe(true);
        expect(result.playerInsightsById.p1.some((item) => item.title === 'Workload')).toBe(true);
        expect(result.playerInsightsById.p2.some((item) => item.title === 'Workload')).toBe(true);
    });

    it('omits Rotation pattern and Workload insights when team.excludePlayingTime is on while keeping stat insights', () => {
        const result = generateGameInsights({
            ...baseInput,
            team: { ...baseInput.team, excludePlayingTime: true }
        });
        expect(result.teamInsights.some((item) => item.title === 'Rotation pattern')).toBe(false);
        expect(result.teamInsights.some((item) => item.title === 'Offensive catalyst')).toBe(true);
        expect(result.playerInsightsById.p1.some((item) => item.title === 'Workload')).toBe(false);
        expect(result.playerInsightsById.p1.some((item) => item.title === 'Scoring load')).toBe(true);
        expect(result.playerInsightsById.p2.some((item) => item.title === 'Workload')).toBe(false);
    });

    it('omits player Workload insight when excludePlayingTime or game.excludePlayingTime is on', () => {
        const fromFlag = generatePlayerGameInsights({
            player: baseInput.players[0],
            game: baseInput.game,
            playerStats: baseInput.statsMap.p1,
            playerTimeMs: baseInput.timeMap.p1,
            gameTeamStats: baseInput.statsMap,
            events: [],
            excludePlayingTime: true
        });
        expect(fromFlag.some((item) => item.title === 'Workload')).toBe(false);
        expect(fromFlag.some((item) => item.title === 'Scoring load')).toBe(true);

        const fromGame = generatePlayerGameInsights({
            player: baseInput.players[0],
            game: { ...baseInput.game, excludePlayingTime: true },
            playerStats: baseInput.statsMap.p1,
            playerTimeMs: baseInput.timeMap.p1,
            gameTeamStats: baseInput.statsMap,
            events: []
        });
        expect(fromGame.some((item) => item.title === 'Workload')).toBe(false);
    });
});

describe('legacy dashboard, match report, live viewer, team, player, and tracker contracts', () => {
    it('wires the team setting checkbox in edit-team.html', () => {
        const html = readRepoFile('edit-team.html');
        expect(html).toContain('id="excludePlayingTime"');
        expect(html).toContain('Exclude playing time from match report and live game');
        expect(html).toContain("document.getElementById('excludePlayingTime').checked = team.excludePlayingTime === true;");
        expect(html).toContain("excludePlayingTime: document.getElementById('excludePlayingTime').checked");
    });

    it('gates MIN column, Playing Time Distribution, Insights, and AI summary in game.html while preserving stat-editor timeMap', () => {
        const html = readRepoFile('game.html');
        expect(html).toContain("from './js/playing-time-visibility.js?v=1'");
        expect(html).toContain("from './js/post-game-insights.js?v=3'");
        expect(html).toContain('const excludePlayingTime = isPlayingTimeExcluded({ team: resolvedTeam, game });');
        expect(html).toContain('const computeHasPlayingTime = () => !excludePlayingTime && Object.values(timeMap).some((t) => t > 0);');
        expect(html).toContain('const tableStatKeys = filterPlayingTimeStatColumns(rawTableStatKeys, excludePlayingTime);');
        expect(html).toContain('timeMap: excludePlayingTime ? {} : timeMap');
        expect(html).toContain('appendExcludePlayingTimeAiInstruction(');
        // Post-game stat editor still keeps raw timeMap so tracking data is preserved on stat corrections.
        expect(html).toContain('setupPostGameStatEditor({');
        expect(html).toContain('timeMap,\n                        resolvedConfig');
    });

    it('hides Playing Time Insights in team.html when excludePlayingTime is enabled', () => {
        const html = readRepoFile('team.html');
        expect(html).toContain("from './js/playing-time-visibility.js?v=1'");
        expect(html).toContain('if (isPlayingTimeExcluded({ team })) {');
    });

    it('hides MIN/G, TOTAL MIN, Playing Time Trend, per-game MIN, and Workload insight in player.html when excludePlayingTime is enabled', () => {
        const html = readRepoFile('player.html');
        expect(html).toContain("from './js/playing-time-visibility.js?v=1'");
        expect(html).toContain("from './js/post-game-insights.js?v=3'");
        expect(html).toContain('const excludePlayingTime = isPlayingTimeExcluded({ team, game: selectedGame });');
        expect(html).toContain('if (!excludePlayingTime && gamesWithTime > 0)');
        expect(html).toContain('if (!excludePlayingTime && gamesWithTime >= 2)');
        expect(html).toContain('playerTimeMs: excludePlayingTime ? 0 : (selectedStats?.timeMs || 0)');
        expect(html).toContain('const avgMin = !excludePlayingTime && gamesWithTime > 0');
    });

    it('filters playing-time stats and guards AI assistant prompts in live-game-overlay.js and live-game.js', () => {
        const overlayJs = readRepoFile('js/live-game-overlay.js');
        const overlayHtml = readRepoFile('live-game-overlay.html');
        expect(overlayHtml).toContain('src="js/live-game-overlay.js?v=83"');
        expect(overlayJs).toContain("from './playing-time-visibility.js?v=1'");
        expect(overlayJs).toContain('function shouldExcludePlayingTime(state = uiState.game)');
        expect(overlayJs).toContain('filterPlayingTimeStatEntries(stats, excludePlayingTime)');
        expect(overlayJs).toContain('appendExcludePlayingTimeAiInstruction(');

        const liveGameJs = readRepoFile('js/live-game.js');
        const liveGameHtml = readRepoFile('live-game.html');
        expect(liveGameHtml).toContain('src="js/live-game.js?v=443385"');
        expect(liveGameJs).toContain("from './playing-time-visibility.js?v=1'");
        expect(liveGameJs).toContain('filterPlayingTimeStatsByPlayer(state.stats, excludePlayingTime)');
        expect(liveGameJs).toContain('filterPlayingTimeStatColumns(state.statColumns, excludePlayingTime)');
        expect(liveGameJs).toContain('appendExcludePlayingTimeAiInstruction(');
    });

    it('guards tracker AI summaries without altering playing-time persistence', () => {
        for (const filePath of ['js/live-tracker.js', 'js/track-basketball.js', 'track-live.html']) {
            const source = readRepoFile(filePath);
            expect(source).toContain('isPlayingTimeExcluded({ team: currentTeam, game: currentGame })');
            expect(source).toContain('filterPlayingTimeStatColumns(currentConfig?.columns || [], excludePlayingTime)');
            expect(source).toContain('appendExcludePlayingTimeAiInstruction(');
        }
    });
});
