import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';

const html = readFileSync(new URL('../../track.html', import.meta.url), 'utf8');
const renderer = html.match(/        function renderOpponentTable\(\) \{[\s\S]*?^        \}/m)[0];
const addOpponent = html.match(/        document\.getElementById\('addOpponentBtn'\)\.addEventListener[\s\S]*?^        \}\);/m)[0];

test('renders saved opponent counts on reopen and retains them when adding a row', () => {
    const dom = new JSDOM(html, { runScripts: 'outside-only' });
    const { document } = dom.window;
    const gameState = {
        opponentStats: {
            first: { pts: 7, points: 3, shots: 4 },
            second: { pts: 2, points: 1, goals: 2, shots: '<span>99</span>' }
        }
    };
    const opponentPlayers = [{ id: 'first', name: 'Opponent A' }, { id: 'second', name: 'Opponent B' }];
    const currentConfig = { columns: ['PTS', 'Points', 'Shots', 'GOALS'] };
    const counts = id => ['pts', 'points', 'shots', 'goals'].map(
        key => document.getElementById(`stat-${id}-${key}`).textContent
    );
    const assertSavedCounts = () => {
        expect(counts('first')).toEqual(['7', '3', '4', '0']);
        expect(counts('second')).toEqual(['2', '1', '0', '2']);
    };

    try {
        new Function('document', 'gameState', 'opponentPlayers', 'currentConfig', 'escapeHtml',
            `${renderer}\n${addOpponent}\nrenderOpponentTable();`
        )(document, gameState, opponentPlayers, currentConfig, value => value);
        assertSavedCounts();

        document.getElementById('addOpponentBtn').click();
        expect(opponentPlayers).toHaveLength(3);
        expect(counts(opponentPlayers[2].id)).toEqual(['0', '0', '0', '0']);
        assertSavedCounts();
    } finally {
        dom.window.close();
    }
});
