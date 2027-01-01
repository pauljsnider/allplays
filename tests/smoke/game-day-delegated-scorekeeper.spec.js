import { test, expect } from '@playwright/test';

import { buildUrl } from './helpers/boot-path.js';
import { installGameDayControls } from './helpers/game-day-controls.js';

const STORE_KEY = '__gameDayDelegatedScorekeeperStore';

function createScenario(overrides = {}) {
    return {
        team: {
            id: 'team-1',
            name: 'Comets',
            sport: 'Basketball',
            isDelegatedTeamContext: true,
            delegatedAccess: {
                full: false,
                scorekeeping: true,
                videography: false,
                streaming: false,
                media: false
            },
            teamPermissions: {
                scorekeeping: {
                    mode: 'selected',
                    memberIds: ['scorekeeper-1']
                }
            }
        },
        game: {
            id: 'game-1',
            opponent: 'Rockets',
            date: '2026-04-03T18:00:00.000Z',
            status: 'scheduled',
            liveStatus: 'scheduled',
            statTrackerConfigId: 'cfg-basketball'
        },
        players: [
            { id: 'p1', name: 'Ava Cole', number: '3' },
            { id: 'p2', name: 'Mia Diaz', number: '5' }
        ],
        configs: [
            {
                id: 'cfg-basketball',
                name: 'Basketball',
                baseType: 'Basketball',
                columns: ['PTS', 'REB', 'AST']
            }
        ],
        user: {
            uid: 'scorekeeper-1',
            email: 'scorekeeper@example.com'
        },
        coachesOnlyNoteReadCalls: 0,
        ...overrides
    };
}

async function installModuleMocks(page) {
    await installGameDayControls(page, STORE_KEY);
    const dbModule = `
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function clone(value) {
            return JSON.parse(JSON.stringify(value));
        }

        export async function getDelegatedTeamContext() { return clone(loadStore().team); }
        export async function getGameDayTeamContext() {
            window.__DELEGATED_TEAM_CONTEXT_COUNT__ = (window.__DELEGATED_TEAM_CONTEXT_COUNT__ || 0) + 1;
            if (loadStore().delegatedContextError) throw new Error('Delegated context unavailable');
            return clone(loadStore().team);
        }

        export async function getTeam() {
            window.__CANONICAL_TEAM_READ_COUNT__ = (window.__CANONICAL_TEAM_READ_COUNT__ || 0) + 1;
            throw Object.assign(new Error('Canonical team read denied'), { code: 'permission-denied' });
        }

        export async function getGame() {
            return clone(loadStore().game);
        }

        export async function getPlayers() {
            return clone(loadStore().players || []);
        }

        export async function getGames() {
            return [clone(loadStore().game)];
        }

        export async function getConfigs() {
            return clone(loadStore().configs || []);
        }

        export async function getMyRsvp() {
            return null;
        }

        export async function getRsvpBreakdownByPlayer(...args) {
            return window.gameDayTest.call('read', args, {});
        }

        export async function getAggregatedStatsForGames() {
            return {};
        }

        export async function updateGame() {
            return null;
        }

        export async function logStatEvent() {
            return null;
        }

        export async function updatePlayerStats() {
            return null;
        }

        export async function broadcastLiveEvent() {
            return null;
        }

        export function subscribeGame(_teamId, _gameId, callback) {
            window.__GAME_DAY_SUBSCRIBE_COUNT__ = (window.__GAME_DAY_SUBSCRIBE_COUNT__ || 0) + 1;
            window.__EMIT_GAME_DAY_GAME__ = (game) => window.gameDayTest.emit('game', 0, clone(game));
            return window.gameDayTest.retain('game', callback, clone(loadStore().game));
        }

        export function subscribeLiveEvents(_teamId, _gameId, callback) {
            return window.gameDayTest.retain('events', callback, []);
        }

        export async function getLiveEvents() {
            return [];
        }

        export function subscribeAggregatedStats(_teamId, _gameId, callback) {
            return window.gameDayTest.retain('stats', callback, {});
        }

        export async function setGameLiveStatus() {
            return null;
        }

        export async function submitRsvpForPlayer() {
            return null;
        }

        export async function postChatMessage() {
            return null;
        }
    `;

    const utilsModule = `
        export function renderHeader(container) {
            if (container) container.innerHTML = '<div data-test-id="mock-header"></div>';
        }

        export function renderFooter(container) {
            if (container) container.innerHTML = '<div data-test-id="mock-footer"></div>';
        }

        export function getUrlParams() {
            const raw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.search.slice(1);
            return Object.fromEntries(new URLSearchParams(raw));
        }

        export function formatDate(value) {
            return String(value || '').slice(0, 10);
        }

        export function formatTime(value) {
            return String(value || '').slice(11, 16);
        }

        export function escapeHtml(value) {
            return String(value || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        }
    `;

    const firebaseAppModule = `
        export function getApp() {
            return {};
        }
    `;

    const firebaseAiModule = `
        export class GoogleAIBackend {}
        export function getAI() { return {}; }
        export function getGenerativeModel() {
            return {
                async generateContent() {
                    return { response: { text() { return '{}'; } } };
                }
            };
        }
    `;

    const firebaseModule = `
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};
        export const db = {};
        export const auth = window.gameDayTest.auth;
        export const onAuthStateChanged = (_auth, callback) => window.gameDayTest.observeRaw(callback);

        export function doc(_db, ...segments) {
            return { path: segments.join('/') };
        }

        export async function getDoc() {
            const store = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
            store.coachesOnlyNoteReadCalls = (store.coachesOnlyNoteReadCalls || 0) + 1;
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
            throw new Error('Delegated helpers must not read coaches-only notes');
        }

        export async function setDoc() {
            throw new Error('Delegated helpers must not write coaches-only notes');
        }

        export function serverTimestamp() {
            return { type: 'server-timestamp' };
        }
    `;

    await page.route('https://cdn.tailwindcss.com/**', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'window.tailwind = window.tailwind || {};'
    }));

    await page.route(/\/js\/telemetry\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: ''
    }));

    await page.route(/\/js\/db\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: dbModule
    }));

    await page.route(/\/js\/utils\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: utilsModule
    }));

    await page.route(/\/js\/firebase\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: firebaseModule
    }));

    await page.route(/\/js\/vendor\/firebase-firestore\.js$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: firebaseModule.replace('export async function getDoc()', 'export async function getDocFromServer()')
    }));

    await page.route(/\/js\/vendor\/firebase-app\.js$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: firebaseAppModule
    }));

    await page.route(/\/js\/firebase-ai\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: firebaseAiModule
    }));
}

async function seedScenario(page, baseURL, scenario) {
    await page.goto(buildUrl(baseURL, '/game-day.html'), {
        waitUntil: 'domcontentloaded'
    });
    await page.evaluate(({ storeKey, value }) => {
        localStorage.removeItem(storeKey);
        localStorage.setItem(storeKey, JSON.stringify(value));
    }, { storeKey: STORE_KEY, value: scenario });
}

async function openGameDay(page, baseURL) {
    await page.goto(buildUrl(baseURL, '/game-day.html#teamId=team-1&gameId=game-1'), {
        waitUntil: 'domcontentloaded'
    });
    await expect(page.getByText('Scorekeeping access')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open scorekeeper' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__DELEGATED_TEAM_CONTEXT_COUNT__ || 0)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.__CANONICAL_TEAM_READ_COUNT__ || 0)).toBe(0);
}

async function expectManagementControlsHidden(page) {
    await expect(page.locator('#rsvp-panel button')).toHaveCount(0);
    expect(await page.evaluate(() => window.gameDayTest.calls.filter(call => call.kind === 'read'))).toEqual([]);
    await expect(page.locator('#pre-game-view')).toHaveClass(/hidden/);
    await expect(page.locator('#game-day-view')).toHaveClass(/hidden/);
    await expect(page.locator('#game-subbanner')).toHaveClass(/hidden/);
    await expect(page.locator('#coaches-only-note-panel')).toHaveClass(/hidden/);
    await expect(page.locator('a[href^="edit-roster.html"]')).toHaveCount(0);
    await expect(page.locator('a[href^="edit-schedule.html"]')).toHaveCount(0);
    await expect(page.locator('a[href^="edit-team.html"]')).toHaveCount(0);
    await expect(page.locator('a[href^="edit-config.html"]')).toHaveCount(0);
    await expect(page.locator('a[href*="section=staff-permissions"]')).toHaveCount(0);
    await expect.poll(() => page.evaluate((storeKey) => {
        return JSON.parse(localStorage.getItem(storeKey) || '{}').coachesOnlyNoteReadCalls || 0;
    }, STORE_KEY)).toBe(0);
}

test.beforeEach(async ({ page }) => {
    await installModuleMocks(page);
});

test('delegated basketball scorekeeper sees limited Game Day access and opens basketball tracker', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario());
    await openGameDay(page, baseURL);

    await expect(page.getByText('Roster management, schedule editing, team settings, and other coach/admin controls remain restricted.')).toBeVisible();
    await expectManagementControlsHidden(page);

    await page.getByRole('link', { name: 'Open scorekeeper' }).click();
    await expect(page).toHaveURL(/\/track-basketball\.html#teamId=team-1&gameId=game-1$/);
});

test('delegated non-basketball scorekeeper opens standard tracker', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario({
        team: {
            ...createScenario().team,
            sport: 'Volleyball'
        },
        game: {
            ...createScenario().game,
            statTrackerConfigId: 'cfg-volleyball'
        },
        configs: [
            {
                id: 'cfg-volleyball',
                name: 'Volleyball',
                baseType: 'Volleyball',
                columns: ['K', 'A', 'D']
            }
        ]
    }));
    await openGameDay(page, baseURL);

    await expectManagementControlsHidden(page);

    await page.getByRole('link', { name: 'Open scorekeeper' }).click();
    await expect(page).toHaveURL(/\/track\.html#teamId=team-1&gameId=game-1$/);
});

test('delegated projection failure does not fall back to a canonical team read', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario({ delegatedContextError: true }));
    await page.goto(buildUrl(baseURL, '/game-day.html#teamId=team-1&gameId=game-1'), {
        waitUntil: 'domcontentloaded'
    });

    await expect(page.getByText('Failed to load game data: Delegated context unavailable')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__DELEGATED_TEAM_CONTEXT_COUNT__ || 0)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.__CANONICAL_TEAM_READ_COUNT__ || 0)).toBe(0);
});

test('limited streaming access receives successive broadcast lease snapshots', async ({ page, baseURL }) => {
    const base = createScenario();
    await seedScenario(page, baseURL, createScenario({
        team: {
            ...base.team,
            teamPermissions: {
                streaming: {
                    mode: 'selected',
                    memberIds: ['streamer-1']
                }
            }
        },
        user: {
            uid: 'streamer-1',
            email: 'streamer@example.com'
        }
    }));
    await page.goto(buildUrl(baseURL, '/game-day.html#teamId=team-1&gameId=game-1'), {
        waitUntil: 'domcontentloaded'
    });

    await expect(page.getByText('Streaming access', { exact: true })).toBeVisible();
    const broadcastStatus = page.getByRole('main').locator('[data-game-day-broadcast-status]');
    await expect(broadcastStatus).toHaveText(
        'Broadcast setup is required before streaming can begin.'
    );
    expect(await page.evaluate(() => window.__GAME_DAY_SUBSCRIBE_COUNT__)).toBe(1);

    await page.evaluate(() => {
        window.__EMIT_GAME_DAY_GAME__({
            id: 'game-1',
            opponent: 'Rockets',
            status: 'scheduled',
            liveStatus: 'scheduled',
            broadcastSession: {
                status: 'ready_for_managed_stream'
            }
        });
    });
    await expect(broadcastStatus).toHaveText(
        'Broadcast setup is ready. Open it to Begin Streaming.'
    );

    await page.evaluate(() => {
        window.__EMIT_GAME_DAY_GAME__({
            id: 'game-1',
            opponent: 'Rockets',
            status: 'scheduled',
            liveStatus: 'scheduled',
            broadcastSession: {
                localStreamStatus: 'live',
                localStreamLeaseExpiresAt: new Date(Date.now() - 1_000).toISOString()
            }
        });
    });
    await expect(broadcastStatus).toHaveText(
        'The last live device signal expired. Open setup to resume streaming.'
    );

    await page.evaluate(() => {
        window.__EMIT_GAME_DAY_GAME__({
            id: 'game-1',
            opponent: 'Rockets',
            status: 'scheduled',
            liveStatus: 'scheduled',
            broadcastSession: {
                localStreamStatus: 'live',
                localStreamLeaseExpiresAt: new Date(Date.now() + 45_000).toISOString()
            }
        });
    });
    await expect(broadcastStatus).toHaveText(
        'Live device streaming is active.'
    );
});
