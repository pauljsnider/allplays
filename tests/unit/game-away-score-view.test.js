import { getTeamScorePair } from '../../js/season-record.js';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

function readGameHtml() {
    return readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
}

function extractFunctionBody(source, functionName) {
    const escapedName = functionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = source.match(new RegExp(`function ${escapedName}\\(game = \\{\\}\\) \\{([\\s\\S]*?)\\n        \\}`));
    return match ? match[1] : null;
}

describe('game away score view regression', () => {
    it('preserves legacy team-relative tracker scores for away games', () => {
        const source = readGameHtml();
        const functionBody = extractFunctionBody(source, 'resolveGameReportScoreView');

        expect(functionBody).toBeTruthy();

        const resolveGameReportScoreView = game => new Function('game', 'getTeamScorePair', functionBody)(game, getTeamScorePair);

        expect(resolveGameReportScoreView({
            isHome: false,
            scoreOrientation: 'team-opponent',
            homeScore: 70,
            awayScore: 55,
            status: 'completed'
        })).toEqual({
            teamScore: 70,
            opponentScore: 55,
            teamFinal: 70,
            opponentFinal: 55,
            isWin: true,
            isLoss: false,
            isTie: false
        });

        expect(resolveGameReportScoreView({
            isHome: false,
            teamScore: 61,
            opponentScore: '58',
            scoreOrientation: 'team-opponent',
            homeScore: 70,
            awayScore: 55,
            status: 'completed'
        })).toEqual({
            teamScore: 61,
            opponentScore: 58,
            teamFinal: 61,
            opponentFinal: '58',
            isWin: true,
            isLoss: false,
            isTie: false
        });
    });

    it('uses the team-relative score view for summary prompts and report header', () => {
        const source = readGameHtml();

        expect(source).toContain('const scoreView = resolveGameReportScoreView(game);');
        expect(source).toContain('Final Score: ${scoreView.teamScore} - ${scoreView.opponentScore}');
        expect(source).toContain('const teamScore = final ? parseFinalReportScore(useVenueScores');
        expect(source).toMatch(/\}\">\$\{teamScore \?\? "—"\}<\/div>/);
        expect(source).toMatch(/\}\">\$\{opponentScore \?\? "—"\}<\/div>/);
    });
});
