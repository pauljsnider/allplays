import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PUBLIC_HOMEPAGE_GAMES_URL } from '../../js/public-homepage-games.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const firebaseVersion = read('js/db.js').match(/firebase\.js\?v=\d+/)[0];

describe('public page load performance', () => {
    it.each(['teams', 'live-game'])('starts App Check early from the body of %s.html', (page) => {
        const html = read(`${page}.html`);
        const script = html.indexOf(`<script type="module" async src="./js/${firebaseVersion}"></script>`);
        // reCAPTCHA setup appends to document.body, so this must not run from head.
        expect(script).toBeGreaterThan(html.indexOf('<body'));
    });

    it.each(['index', 'teams', 'live-game', 'live-game-overlay'])('preloads the Firebase version %s.html uses', (page) => {
        expect(read(`${page}.html`)).toContain(`<link rel="modulepreload" href="./js/${firebaseVersion}">`);
    });

    it('preloads only module versions the pages go on to import', () => {
        const database = read('js/live-game-overlay.js').match(/import\('\.\/(db\.js\?v=\d+)'\)/)[1];
        expect(read('live-game-overlay.html')).toContain(`<link rel="modulepreload" href="./js/${database}">`);
        const index = read('index.html');
        const auth = index.match(/import\('\.\/js\/(auth\.js\?v=\d+)'\)/)[1];
        expect(index).toContain(`<link rel="modulepreload" href="./js/${auth}">`);
    });

    it('requests homepage games immediately, without waiting for auth', () => {
        const html = read('index.html');
        expect(html).toContain(`<link rel="preload" as="fetch" crossorigin="anonymous" href="${PUBLIC_HOMEPAGE_GAMES_URL}">`);
        expect(html).toContain("createDeferredAuth(import('./js/auth.js");
        expect(html).not.toMatch(/await Promise\.all\(\[\s*import\('\.\/js\/auth\.js/);
    });

    it('reads completed replay events in bulk in both viewers', () => {
        expect(read('js/live-game.js')).toContain('getLiveEvents(state.teamId, state.gameId, { completed: hasCompletedReplayLifecycle(state.game) })');
        expect(read('js/live-game-overlay.js')).toMatch(/getLiveEvents\(teamId, gameId, \{\s*completed: hasCompletedReplayLifecycle\(uiState\.game\.game\)/);
        expect(read('game-day.html')).toContain('getLiveEvents(state.teamId, state.gameId, { completed: true })');
    });
});
