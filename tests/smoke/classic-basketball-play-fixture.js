import { expect } from '@playwright/test';
import { releaseVersion } from '../helpers/browser-release.js';

export function visitingBasketballPlays(scoreOrientation) {
    return [
        { id: 'opening', type: 'stat', statKey: 'pts', value: 2, description: 'Opening basket', playerId: 'p9', playerNumber: '0', playerName: 'Fixture Player' },
        { id: 'rebound', type: 'stat', statKey: 'REB', value: 1, description: 'Opponent rebound', isOpponent: true },
        { id: 'deduction', type: 'stat', statKey: 'PoInTs', value: '-1', description: 'Point corrected', playerId: 'p9', playerNumber: '0', playerName: 'Fixture Player' },
        { id: 'next', type: 'stat', statKey: 'pts', value: 3, description: 'Next basket', playerId: 'p9' }
    ].map((row, index) => {
        const managed = [2, 2, 1, 4][index];
        return {
            isOpponent: false, ...row, scoreOrientation, period: 'Q1',
            homeScore: scoreOrientation === 'venue' ? 0 : managed,
            awayScore: scoreOrientation === 'venue' ? managed : 0,
            gameClockMs: (index + 1) * 1000,
            createdAt: 10000 + (index + 1) * 1000
        };
    });
}

export function expectBasketballModules(page, entry) {
    return Promise.all([
        `/js/${entry}.js?v=${releaseVersion(`js/${entry}.js`)}`,
        '/js/live-basketball-play.js?v=1'
    ].map(async path => {
        const response = await page.waitForResponse(response => response.url().endsWith(path));
        expect(response.ok()).toBe(true);
        expect(response.headers()['content-type']).toMatch(/javascript/);
    }));
}
