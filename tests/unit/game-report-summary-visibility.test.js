import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { isPlayingTimeExcluded } from '../../js/playing-time-visibility.js';

const source = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');

function loadReportSummaryRenderer() {
    const start = source.indexOf('        function renderReportSummary(');
    const end = source.indexOf('        async function setupSummaryControls(', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const escapeHtml = vi.fn((value) => value.replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
    const render = runInNewContext(source.slice(start, end) + '\nrenderReportSummary;', {
        escapeHtml, isPlayingTimeExcluded
    });
    return { escapeHtml, render };
}

describe('legacy match report saved summary visibility', () => {
    it('renders the saved summary whether playing time is excluded or not', () => {
        const summary = 'Sample player logged 18 minutes.\n<strong>Final score: 20–10.</strong>';
        const game = Object.freeze({ summary });
        const target = { innerHTML: '' };
        const { render } = loadReportSummaryRenderer();

        render(target, game, { excludePlayingTime: false });
        const originalHtml = target.innerHTML;
        expect(originalHtml).toContain('18 minutes.<br>&lt;strong&gt;Final score: 20–10.');

        render(target, game, { excludePlayingTime: true });
        expect(target.innerHTML).toBe(originalHtml);
        expect(target.innerHTML).toContain('18 minutes');
        expect(target.innerHTML).not.toContain('Summary hidden while playing time is excluded.');

        render(target, game, { excludePlayingTime: false });
        expect(target.innerHTML).toBe(originalHtml);
        expect(game.summary).toBe(summary);
    });

    it('renders the summary when only the projected game flag excludes playing time and keeps the empty state', () => {
        const { render } = loadReportSummaryRenderer();
        const target = { innerHTML: '' };
        render(target, { summary: 'Sample player logged 18 minutes.', excludePlayingTime: true }, null);
        expect(target.innerHTML).toContain('18 minutes');
        render(target, { summary: '' }, { excludePlayingTime: true });
        expect(target.innerHTML).toContain('No summary available.');
    });

    it('renders through renderReportSummary on initial load and after an explicit editor save', () => {
        expect(source).toContain('renderReportSummary(summaryDiv, game, resolvedTeam);');
        expect(source).toMatch(/game\.summary = finalSummary;\s+renderReportSummary\(summaryDiv, game, team\);/);
        expect(source).toContain('await updateGame(teamId, gameId, { summary: finalSummary });');
    });
});
