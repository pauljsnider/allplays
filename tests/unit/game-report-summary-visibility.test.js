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
    it('replaces already-rendered prose when on and restores the same summary when off', () => {
        const summary = 'Sample player logged 18 minutes.\n<strong>Final score: 20–10.</strong>';
        const game = Object.freeze({ summary });
        const target = { innerHTML: '' };
        const { escapeHtml, render } = loadReportSummaryRenderer();

        render(target, game, { excludePlayingTime: false });
        const originalHtml = target.innerHTML;
        expect(originalHtml).toContain('18 minutes.<br>&lt;strong&gt;Final score: 20–10.');
        escapeHtml.mockClear();

        render(target, game, { excludePlayingTime: true });
        expect(target.innerHTML).toContain('Summary hidden while playing time is excluded.');
        expect(target.innerHTML).not.toContain('18 minutes');
        expect(escapeHtml).not.toHaveBeenCalled();

        render(target, game, { excludePlayingTime: false });
        expect(target.innerHTML).toBe(originalHtml);
        expect(game.summary).toBe(summary);
    });

    it('honors the projected flag and keeps the empty state', () => {
        const { render } = loadReportSummaryRenderer();
        const target = { innerHTML: '' };
        render(target, { summary: 'Sample player logged 18 minutes.', excludePlayingTime: true }, null);
        expect(target.innerHTML).not.toContain('18 minutes');
        render(target, { summary: '' }, { excludePlayingTime: true });
        expect(target.innerHTML).toContain('No summary available.');
    });

    it('uses the same display gate on initial load and after an explicit editor save', () => {
        expect(source).toContain('renderReportSummary(summaryDiv, game, resolvedTeam);');
        expect(source).toMatch(/game\.summary = finalSummary;\s+renderReportSummary\(summaryDiv, game, team\);/);
        expect(source).toContain('await updateGame(teamId, gameId, { summary: finalSummary });');
    });
});
