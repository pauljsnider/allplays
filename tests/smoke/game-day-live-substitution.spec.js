import { test, expect } from '@playwright/test';

import { buildUrl } from './helpers/boot-path.js';
import { installGameDayControls, holdGameDayNavigation } from './helpers/game-day-controls.js';

const STORE_KEY = '__gameDayLiveSubstitutionStore';

function createScenario(overrides = {}) {
    return {
        team: {
            id: 'team-1',
            name: 'Comets',
            sport: 'Soccer',
            ownerId: 'coach-1',
            adminEmails: ['coach@example.com']
        },
        game: {
            id: 'game-1',
            opponent: 'Rockets',
            date: '2026-04-14T19:00:00.000Z',
            status: 'live',
            liveStatus: 'live',
            gamePlan: {
                formationId: 'soccer-9v9',
                numPeriods: 2,
                isPublished: true,
                lineups: {
                    'H1-keeper': 'p1',
                    'H1-striker': 'p2'
                },
                publishedLineups: {
                    'H1-keeper': 'p1',
                    'H1-striker': 'p2'
                }
            }
        },
        players: [
            { id: 'p1', name: 'Avery Lee', number: '1' },
            { id: 'p2', name: 'Blake Stone', number: '9' },
            { id: 'p3', name: 'Casey Vale', number: '14' }
        ],
        configs: [],
        user: {
            uid: 'coach-1',
            email: 'coach@example.com'
        },
        coachesOnlyNote: {
            text: 'Force play toward the sideline.',
            updatedAt: '2026-04-14T18:00:00.000Z',
            updatedBy: 'coach-1'
        },
        coachesOnlyNoteReadCalls: 0,
        coachesOnlyNoteWriteCalls: [],
        teamContextCalls: [],
        updateCalls: [],
        ...overrides
    };
}

async function installModuleMocks(page) {
    await installGameDayControls(page, STORE_KEY);
    const dbModule = `
        import { buildGameDayRsvpBreakdown } from './game-day-rsvp-breakdown.js';
        const controls = window.gameDayTest;
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function saveStore(store) {
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
        }

        function clone(value) {
            return JSON.parse(JSON.stringify(value));
        }

        export async function discoverPublicTeams() { return controls.call('search', [], { teams: [] }); }
        export async function getTeam() {
            return clone(loadStore().team);
        }

        export async function getDelegatedTeamContext() { return clone(loadStore().team); }
        export async function getGameDayTeamContext(teamId, gameId = null) {
            const store = loadStore();
            store.teamContextCalls = store.teamContextCalls || [];
            store.teamContextCalls.push({ teamId, gameId });
            saveStore(store);
            return controls.call('context', [teamId, gameId], clone(store.team));
        }

        function gameFor(store, gameId) {
            return store.gamesById ? store.gamesById[gameId] ?? null : store.game;
        }

        export async function getGame(teamId, gameId) {
            return controls.call('detail', [teamId, gameId], clone(gameFor(loadStore(), gameId)));
        }

        export async function getPlayers(teamId) {
            return controls.call('players', [teamId], clone(loadStore().players || []));
        }

        export async function getGames(teamId) {
            const store = loadStore();
            const rows = store.gamesById ? Object.values(store.gamesById).filter(game => Object.hasOwn(game, 'date')) : [store.game];
            return controls.call('inventory', [teamId], clone(rows));
        }

        export async function getConfigs(teamId) {
            return controls.call('configs', [teamId], clone(loadStore().configs || []));
        }

        export async function getMyRsvp(teamId, gameId, uid) {
            return controls.call('startup-rsvp', [teamId, gameId, uid], null);
        }

        export async function getRsvpBreakdownByPlayer(teamId, gameId) {
            const store = loadStore();
            store.rsvpReadCount = (store.rsvpReadCount || 0) + 1;
            saveStore(store);
            return controls.call('read', [teamId, gameId], buildGameDayRsvpBreakdown({
                players: store.players, rsvps: Object.values(store.rsvps?.[teamId]?.[gameId] || {})
            }));
        }

        export async function getAggregatedStatsForGames() {
            return [];
        }

        export async function updateGame(teamId, gameId, patch) {
            if (patch.status === 'completed') await controls.call('complete', [teamId, gameId, clone(patch)]);
            const store = loadStore();
            const clonedPatch = clone(patch);
            if (store.gamesById) store.gamesById[gameId] = { ...store.gamesById[gameId], ...clonedPatch };
            else store.game = { ...(store.game || {}), ...clonedPatch };
            store.updateCalls = store.updateCalls || [];
            store.updateCalls.push({ teamId, gameId, patch: clonedPatch });
            saveStore(store);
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

        export function subscribeGame(teamId, gameId, callback) {
            controls.call('subscribe', [teamId, gameId]);
            return controls.retain('game', callback, clone(gameFor(loadStore(), gameId)));
        }

        export function subscribeLiveEvents(_teamId, _gameId, callback) {
            return window.gameDayTest.retain('events', callback, []);
        }

        export async function getLiveEvents() {
            return controls.call('history', [], []);
        }

        export function subscribeAggregatedStats(_teamId, _gameId, callback) {
            if (loadStore().failStats) throw new Error("<fixture>");
            return window.gameDayTest.retain('stats', callback, []);
        }

        export async function setGameLiveStatus() {
            return null;
        }

        export async function submitRsvpForPlayer(teamId, gameId, uid, { active, ...payload }) {
            await controls.call('write', [teamId, gameId, uid, payload]);
            const store = loadStore();
            const teamGames = ((store.rsvps ||= {})[teamId] ||= {});
            const records = (teamGames[gameId] ||= {});
            const id = uid + '__' + payload.playerId;
            records[id] = {
                id, userId: uid, playerId: payload.playerId, displayName: payload.displayName,
                response: payload.response, respondedAt: new Date().toISOString()
            };
            saveStore(store);
            await controls.call('ack', [id]);
            if (!active()) return;
            const afterAck = loadStore();
            (afterAck.rsvpNotes ||= {})[id] = { response: payload.response, note: null };
            saveStore(afterAck);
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
            return Object.fromEntries([...new URLSearchParams(window.location.search), ...new URLSearchParams(window.location.hash.slice(1))]);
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

    const teamAdminBannerModule = `
        export function renderTeamAdminBanner(container) {
            if (container) container.innerHTML = '<div data-test-id="mock-team-banner"></div>';
        }

        export { getTeamAccessInfo } from './team-access.js';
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
                    await window.gameDayTest.call("generate", []);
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

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function saveStore(store) {
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
        }

        export function doc(_db, ...segments) {
            return { path: segments.join('/') };
        }

        export const collection = () => "teams", orderBy = () => ({}), limit = () => ({});
        export const collectionGroup = (_db, group) => group;
        export const where = (field, _op, value) => ({ field, value });
        export const query = (_group, constraint) => constraint;
        const metadata = { fromCache: false, hasPendingWrites: false };
        function snapshot(path, data, meta = metadata) {
            return { id: path.split('/').at(-1), ref: { path }, metadata: meta,
                exists: () => data != null, data: () => structuredClone(data) };
        }

        export async function getDocs({ field, value }) {
            const { sharedByPath = {}, sharedMetadata, sharedDenied } = loadStore();
            const docs = Object.entries(sharedByPath).filter(([, row]) => row[field] === value)
                .map(([path, data]) => snapshot(path, data));
            const result = await window.gameDayTest.call('shared', [field, value], { docs, metadata: sharedMetadata?.[field] || metadata });
            if (sharedDenied === field) throw new Error('Shared branch denied');
            return result;
        }

        export async function getDoc(reference) {
            const store = loadStore();
            const physicalGame = reference.path.match(/^teams[/]([^/]+)[/]games[/]([^/]+)$/);
            if (physicalGame && store.gamesById) {
                const result = snapshot(reference.path, store.gamesById[physicalGame[2]], store.exactMetadata);
                return window.gameDayTest.call('exact', [reference.path], result);
            }
            window.gameDayTest.call('note', [reference.path]);
            store.coachesOnlyNoteReadCalls = (store.coachesOnlyNoteReadCalls || 0) + 1;
            saveStore(store);
            if (store.coachesOnlyNoteLoadError) throw new Error('Private note read failed');
            const note = store.notesByPath ? store.notesByPath[reference.path] : store.coachesOnlyNote;
            return {
                exists() { return !!note; },
                data() { return note ? JSON.parse(JSON.stringify(note)) : undefined; },
                ref: reference
            };
        }

        export async function setDoc(reference, payload) {
            const store = loadStore();
            if (store.coachesOnlyNoteSaveError) throw new Error('Private note save failed');
            const saved = {
                ...payload,
                updatedAt: new Date().toISOString()
            };
            if (store.notesByPath) store.notesByPath[reference.path] = saved;
            else store.coachesOnlyNote = saved;
            store.coachesOnlyNoteWriteCalls = store.coachesOnlyNoteWriteCalls || [];
            store.coachesOnlyNoteWriteCalls.push({ path: reference.path, payload: saved });
            saveStore(store);
        }

        export function serverTimestamp() {
            return { type: 'server-timestamp' };
        }
    `;

    await page.route(/^https:\/\/cdn\.tailwindcss\.com(?:\/.*)?$/, (route) => route.fulfill({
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
        body: firebaseModule.replace('export async function getDoc(', 'export async function getDocFromServer(')
    }));

    await page.route(/\/js\/team-admin-banner\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: teamAdminBannerModule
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

async function seedScenario(page, baseURL, scenario = createScenario()) {
    await page.goto(buildUrl(baseURL, '/game-day.html'), {
        waitUntil: 'domcontentloaded'
    });
    await page.evaluate(({ storeKey, value }) => {
        localStorage.removeItem(storeKey);
        localStorage.setItem(storeKey, JSON.stringify(value));
    }, { storeKey: STORE_KEY, value: scenario });
}

async function openGameDay(page, baseURL, gameId = 'game-1') {
    await page.goto(buildUrl(baseURL, `/game-day.html?teamId=team-1&gameId=${encodeURIComponent(gameId)}`), {
        waitUntil: 'domcontentloaded'
    });
    await expect(page.locator('#game-day-view')).toBeVisible();
    await expect(page.locator('#sub-out-select')).toBeVisible();
}

async function getStore(page) {
    return page.evaluate((storeKey) => {
        return JSON.parse(localStorage.getItem(storeKey) || '{}');
    }, STORE_KEY);
}

test.beforeEach(async ({ page }) => {
    await installModuleMocks(page);
});

test('applies a live Game Day substitution through the browser controls', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL);
    await openGameDay(page, baseURL);

    await expect(page.locator('#sub-out-select')).toContainText('Avery Lee');
    await expect(page.locator('#sub-out-select')).toContainText('Blake Stone');
    await expect(page.locator('#sub-in-select')).toContainText('Casey Vale');
    await expect(page.locator('#sub-in-select')).not.toContainText('Blake Stone');

    await expect(page.locator('#field-diagram-container .field-player', { hasText: 'Blake' })).toHaveCount(1);
    await expect(page.locator('#bench-on-field')).toContainText('Casey Vale');

    await page.locator('#sub-out-select').selectOption('p2');
    await page.locator('#sub-in-select').selectOption('p3');
    await page.getByRole('button', { name: 'Apply Sub' }).click();

    await expect.poll(async () => {
        const store = await getStore(page);
        return store.updateCalls?.length || 0;
    }, { timeout: 2500 }).toBeGreaterThanOrEqual(2);

    const store = await getStore(page);
    const rotationCall = store.updateCalls.find((call) => call.patch?.rotationActual);
    expect(rotationCall).toBeDefined();
    expect(rotationCall).toMatchObject({
        teamId: 'team-1',
        gameId: 'game-1',
        patch: {
            rotationPlan: {
                H1: {
                    keeper: 'p1',
                    striker: 'p3'
                }
            }
        }
    });

    const substitutionRows = Object.values(rotationCall.patch.rotationActual.H1).flat();
    expect(substitutionRows).toHaveLength(1);
    expect(substitutionRows[0]).toMatchObject({
        position: 'striker',
        out: 'Blake Stone',
        outId: 'p2',
        outPlayerId: 'p2',
        in: 'Casey Vale',
        inId: 'p3',
        inPlayerId: 'p3'
    });
    expect(substitutionRows[0].appliedAt).toEqual(expect.any(String));

    const coachingCall = store.updateCalls.find((call) => call.patch?.coachingNotes);
    expect(coachingCall).toBeDefined();
    expect(coachingCall.patch.coachingNotes.at(-1)).toMatchObject({
        text: 'Sub: Blake Stone → Casey Vale',
        type: 'substitution',
        period: 'H1'
    });

    await expect(page.locator('#field-diagram-container .field-player', { hasText: 'Casey' })).toHaveCount(1);
    await expect(page.locator('#bench-on-field')).toContainText('Blake Stone');
    await expect(page.locator('#bench-on-field')).not.toContainText('Casey Vale');
    await expect(page.locator('#sub-out-select')).toContainText('Casey Vale');
    await expect(page.locator('#sub-in-select')).toContainText('Blake Stone');
    await expect(page.locator('#coaching-log-list')).toContainText('Sub: Blake Stone → Casey Vale');
});

test('loads, saves, and reloads a manager-only game note', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await seedScenario(page, baseURL);
    await openGameDay(page, baseURL);

    expect(pageErrors).toEqual([]);
    const panel = page.locator('#coaches-only-note-panel');
    const input = page.locator('#coaches-only-note-input');
    await expect(panel).toBeVisible();
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('Force play toward the sideline.');

    await input.fill('Press after every backward pass.');
    await page.getByRole('button', { name: 'Save private note' }).click();
    await expect(page.locator('#coaches-only-note-status')).toHaveText('Private note saved.');

    let store = await getStore(page);
    expect(store.coachesOnlyNoteWriteCalls).toEqual([
        expect.objectContaining({
            path: 'teams/team-1/games/game-1/coachNotes/main',
            payload: expect.objectContaining({
                text: 'Press after every backward pass.',
                updatedBy: 'coach-1'
            })
        })
    ]);

    await page.reload({ waitUntil: 'domcontentloaded' });
    expect(pageErrors).toEqual([]);
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('Press after every backward pass.');
    store = await getStore(page);
    expect(store.coachesOnlyNoteReadCalls).toBeGreaterThanOrEqual(2);
});

test('boots an encoded shared game and stores its team-private note beneath the physical shared game', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const sharedGamePath = 'organizations/org-1/sharedGames/shared-game-1';
    const sharedGameId = `shared_${encodeURIComponent(sharedGamePath)}`;
    await seedScenario(page, baseURL, createScenario({
        game: {
            ...createScenario().game,
            id: sharedGameId,
            sharedGamePath,
            _sharedGamePath: sharedGamePath
        }
    }));
    await openGameDay(page, baseURL, sharedGameId);

    expect(pageErrors).toEqual([]);
    const input = page.locator('#coaches-only-note-input');
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('Force play toward the sideline.');
    await input.fill('Shared-game private plan.');
    await page.getByRole('button', { name: 'Save private note' }).click();
    await expect(page.locator('#coaches-only-note-status')).toHaveText('Private note saved.');

    const store = await getStore(page);
    expect(store.teamContextCalls).toEqual([
        { teamId: 'team-1', gameId: null }
    ]);
    expect(store.coachesOnlyNoteWriteCalls).toEqual([
        expect.objectContaining({
            path: `${sharedGamePath}/coachNotes/team-1`,
            payload: expect.objectContaining({
                text: 'Shared-game private plan.',
                updatedBy: 'coach-1'
            })
        })
    ]);
    expect(pageErrors).toEqual([]);
});

test('fails closed on a private-note read error and hydrates only after Retry succeeds', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await seedScenario(page, baseURL, createScenario({ coachesOnlyNoteLoadError: true }));
    await openGameDay(page, baseURL);

    expect(pageErrors).toEqual([]);
    const input = page.locator('#coaches-only-note-input');
    await expect(input).toBeDisabled();
    await expect(page.locator('#coaches-only-note-status')).toContainText('Editing is disabled');

    await page.evaluate((storeKey) => {
        const store = JSON.parse(localStorage.getItem(storeKey) || '{}');
        store.coachesOnlyNoteLoadError = false;
        store.coachesOnlyNote = {
            text: 'Recovered private note',
            updatedAt: new Date().toISOString(),
            updatedBy: 'coach-1'
        };
        localStorage.setItem(storeKey, JSON.stringify(store));
    }, STORE_KEY);
    await page.getByRole('button', { name: 'Retry' }).click();

    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('Recovered private note');
    expect(pageErrors).toEqual([]);
});

test('preserves the private-note draft when saving fails', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await seedScenario(page, baseURL, createScenario({ coachesOnlyNoteSaveError: true }));
    await openGameDay(page, baseURL);

    expect(pageErrors).toEqual([]);
    const input = page.locator('#coaches-only-note-input');
    await expect(input).toBeEnabled();
    await input.fill('Keep this private draft');
    await page.getByRole('button', { name: 'Save private note' }).click();

    await expect(page.locator('#coaches-only-note-status')).toContainText('Your draft is still here');
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('Keep this private draft');
    const store = await getStore(page);
    expect(store.coachesOnlyNoteWriteCalls).toEqual([]);
    expect(pageErrors).toEqual([]);
});

const control = (page, method, ...args) => page.evaluate(([method, args]) =>
    window.gameDayTest[method](...args), [method, args]);
const calls = (page, kind) => page.evaluate(kind => window.gameDayTest.calls.filter(call => call.kind === kind), kind);
const waitForHold = (page, name) => page.waitForFunction(name =>
    window.gameDayTest.holds.get(name)?.resolve !== undefined, name);
const rsvpButton = (page, playerId, label) => page.locator(`#rsvp-panel button[onclick*="'${playerId}'"]`)
    .and(page.getByRole('button', { name: label, exact: true }));
async function startRsvpScenario(page, baseURL, holds = []) {
    const scenario = createScenario();
    scenario.players = [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }];
    scenario.team.availabilityPreferences = { cutoffMinutesBeforeStart: 30 };
    await seedScenario(page, baseURL, scenario);
    await page.evaluate(([key, holds]) => sessionStorage.setItem(key + ':controls',
        JSON.stringify({ holds, timerDelays: [1800] })), [STORE_KEY, holds]);
    await openGameDay(page, baseURL, 'missing-game');
    await page.locator('#mode-btn-pregame').click();
}

for (const width of [390, 1280]) {
    test.describe(`RSVP ordering at ${width}px`, () => {
        test.use({ viewport: { width, height: 800 }, hasTouch: width === 390 });

        test('keeps only current feedback and renders persisted edits on reload', async ({ page, baseURL }) => {
            const errors = [];
            page.on('console', msg => {
                if (msg.type() === 'error' && /loadRsvps error|setCoachPlayerRsvp error/.test(msg.text())) errors.push(msg.text());
            });
            await startRsvpScenario(page, baseURL, [['read', 'boot']]);
            await waitForHold(page, 'boot');
            const panel = page.locator('#rsvp-panel');
            const status = page.locator('#coach-rsvp-status');
            await expect(panel).toHaveText('Loading…');
            await expect(status).toHaveAttribute('role', 'status');
            await expect(status).toHaveAttribute('aria-live', 'polite');
            await expect(status).toHaveAttribute('aria-atomic', 'true');
            await status.evaluate(node => { window.savedRsvpNode = node; });
            await page.evaluate(() => window.setCoachPlayerRsvp('p1', 'going'));
            await expect(status).toHaveText('Saved');
            const oldTimer = await page.evaluate(() => [...window.gameDayTest.timers.keys()][0]);
            await control(page, 'release', 'boot');
            await expect(panel).toContainText('Going (1)');

            await control(page, 'hold', 'write', 'older-write');
            const going = rsvpButton(page, 'p1', 'Going');
            if (width === 390) await going.tap();
            else await going.press('Enter');
            await waitForHold(page, 'older-write');
            await expect(status).toHaveText('Saving availability...');
            expect(await status.evaluate(node => node === document.activeElement)).toBe(false);
            await control(page, 'hold', 'read', 'older-read');
            await rsvpButton(page, 'p2', 'Going').click();
            await waitForHold(page, 'older-read');
            await control(page, 'fire', oldTimer, true);
            await expect(status).toHaveText('Saving availability...');
            await page.evaluate(() => {
                const c = window.gameDayTest;
                c.emit('profile', 0, { ...c.profile, displayName: 'Fixture Coach' });
            });
            expect(await calls(page, 'read')).toHaveLength(3);

            await control(page, 'hold', 'read', 'latest-read');
            await rsvpButton(page, 'p1', 'Maybe').click();
            await waitForHold(page, 'latest-read');
            await control(page, 'release', 'older-write', 'Denied synthetic write');
            await control(page, 'release', 'older-read', 'Obsolete network error');
            await expect(status).toHaveText('Saving availability...');
            await control(page, 'release', 'latest-read');
            await expect(status).toHaveText('Saved');
            await control(page, 'fire', oldTimer, true);
            await expect(status).toHaveText('Saved');
            expect(await status.evaluate(node => node === window.savedRsvpNode)).toBe(true);
            expect(errors).toEqual([]);
            expect(await calls(page, 'read')).toHaveLength(4);

            await page.locator('#mode-btn-gameday').click();
            await page.locator('#gd-stats-btn').click();
            await expect(page.locator('#stats-player-table')).toContainText('P2');
            await expect(page.locator('#stats-player-table')).not.toContainText('P1');
            await page.locator('#mode-btn-pregame').click();
            await control(page, 'hold', 'ack', 'out-ack');
            await rsvpButton(page, 'p2', 'Out').click();
            await waitForHold(page, 'out-ack');
            await expect(status).toHaveText('Saving availability...');
            expect((await getStore(page)).rsvps['team-1']['game-1']['coach-1__p2'].response).toBe('not_going');
            await control(page, 'release', 'out-ack');
            await expect(status).toHaveText('Saved');

            expect((await calls(page, 'write')).map(call => call.args)).toEqual([
                ['going', 'p1', null], ['going', 'p1', null], ['going', 'p2', null],
                ['maybe', 'p1', 'Fixture Coach'], ['not_going', 'p2', 'Fixture Coach']
            ].map(([response, playerId, displayName]) => ['team-1', 'game-1', 'coach-1', {
                response, playerId, displayName, skipAvailabilityCutoff: true
            }]));
            const committed = (await getStore(page)).rsvps['team-1'];
            expect(Object.keys(committed)).toEqual(['game-1']);
            expect(Object.keys(committed['game-1']).sort()).toEqual(['coach-1__p1', 'coach-1__p2']);
            await page.reload();
            await page.locator('#mode-btn-pregame').click();
            await expect(rsvpButton(page, 'p1', 'Maybe')).toHaveClass(/bg-amber-500/);
            await expect(rsvpButton(page, 'p2', 'Out')).toHaveClass(/bg-red-500/);
            await expect(panel).toContainText('Maybe (1)');
            await expect(panel).toContainText('Not Going (1)');
            await page.locator('#mode-btn-wrapup').click();
            await expect(panel).toBeVisible();
            await expect(status).toHaveText('');
        });
    });
}

for (const olderPhase of ['read', 'ack']) {
    test(`reconciles an earlier committed RSVP held at ${olderPhase} after the latest write fails`, async ({ page, baseURL }) => {
        await startRsvpScenario(page, baseURL);
        const panel = page.locator('#rsvp-panel');
        const status = page.locator('#coach-rsvp-status');
        await expect(panel).toContainText('No Response (2)');

        await control(page, 'hold', olderPhase, 'older-operation');
        await rsvpButton(page, 'p1', 'Going').click();
        await waitForHold(page, 'older-operation');
        expect((await getStore(page)).rsvps['team-1']['game-1']['coach-1__p1'].response).toBe('going');

        await control(page, 'hold', 'write', 'denied');
        await rsvpButton(page, 'p2', 'Maybe').click();
        await waitForHold(page, 'denied');
        await control(page, 'hold', 'read', 'reconcile');
        await control(page, 'release', 'denied', 'permission-denied');
        await expect(status).toHaveText('Save failed');

        await control(page, 'release', 'older-operation');
        await expect(panel).toContainText('No Response (2)');
        await waitForHold(page, 'reconcile');
        await control(page, 'release', 'reconcile');
        await expect(rsvpButton(page, 'p1', 'Going')).toHaveClass(/bg-green-600/);
        await expect(panel).toContainText('No Response (1)');
        await expect(status).toHaveText('Save failed');
        expect(await calls(page, 'write')).toHaveLength(2);
        expect(await calls(page, 'read')).toHaveLength(olderPhase === 'read' ? 3 : 2);

        await page.locator('#mode-btn-gameday').click();
        await page.locator('#gd-stats-btn').click();
        await expect(page.locator('#stats-player-table')).toContainText('P1');
        await expect(page.locator('#stats-player-table')).not.toContainText('P2');
    });
}

test('shows current write and read failures without retry or rollback', async ({ page, baseURL }) => {
    await startRsvpScenario(page, baseURL);
    const panel = page.locator('#rsvp-panel');
    const status = page.locator('#coach-rsvp-status');
    await control(page, 'hold', 'write', 'denied');
    await rsvpButton(page, 'p1', 'Going').click();
    await waitForHold(page, 'denied');
    await control(page, 'release', 'denied', 'permission-denied');
    await expect(status).toHaveText('Save failed');
    await expect(panel).toContainText('No Response (2)');
    expect(await calls(page, 'read')).toHaveLength(1);

    await control(page, 'hold', 'ack', 'partial');
    await rsvpButton(page, 'p2', 'Maybe').click();
    await waitForHold(page, 'partial');
    await control(page, 'release', 'partial', 'Companion note denied');
    await expect(status).toHaveText('Save failed');
    await expect(panel).toContainText('No Response (2)');
    expect(await calls(page, 'write')).toHaveLength(2);
    expect(await calls(page, 'read')).toHaveLength(1);
    expect(Object.keys((await getStore(page)).rsvps['team-1']['game-1'])).toEqual(['coach-1__p2']);

    expect((await getStore(page)).rsvpNotes).toBeUndefined();
    await page.reload();
    await page.locator('#mode-btn-pregame').click();
    await expect(rsvpButton(page, 'p2', 'Maybe')).toHaveClass(/bg-amber-500/);
    await expect(panel).toContainText('No Response (1)');
    await control(page, 'hold', 'read', 'offline');
    await rsvpButton(page, 'p2', 'Out').click();
    await waitForHold(page, 'offline');
    await control(page, 'release', 'offline', 'Simulated connection loss');
    await expect(panel).toHaveText('Failed to load RSVPs');
    await expect(status).toHaveText('Save failed');
    await page.reload();
    await page.locator('#mode-btn-pregame').click();
    await expect(rsvpButton(page, 'p2', 'Out')).toHaveClass(/bg-red-500/);
    await expect(panel).toContainText('No Response (1)');
    await expect(status).toHaveText('');
});

test('fixture retains callbacks, isolates auth delivery and can hold a fresh document', async ({ page, baseURL }) => {
    await page.route('**/fixture-start', route => route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' }));
    await page.goto(new URL('/fixture-start', baseURL).href);
    await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORE_KEY, createScenario()]);
    const outcome = await page.evaluate(async () => {
        const c = window.gameDayTest;
        const events = [];
        const dispose = c.observeRaw(user => events.push(['raw', user?.uid]));
        c.observeProfile(user => events.push(['profile', user?.displayName]));
        c.auth.currentUser = { uid: 'fixture-raw' };
        c.emit('profile', c.listeners.get('profile').length - 1, { displayName: 'Fixture Profile' });
        dispose();
        c.emit('raw', 0, c.auth.currentUser);
        c.hold('probe', 'first');
        c.hold('probe', 'second');
        const first = c.call('probe', [], 1);
        const second = c.call('probe', [], 2).catch(err => err.message);
        c.release('second', 'second error');
        c.release('first');
        c.timerDelays.add(123);
        const id = setInterval(() => events.push(['interval']), 123);
        clearInterval(id);
        c.fire(id);
        c.fire(id, true);
        return { events: events.slice(2), results: await Promise.all([first, second]),
            disposals: c.listeners.get('raw')[0].disposals, holds: c.holds.size };
    });
    expect(outcome).toEqual({ events: [['profile', 'Fixture Profile'], ['raw', 'fixture-raw'], ['interval']],
        results: [1, 'second error'], disposals: 1, holds: 0 });

    const gate = await holdGameDayNavigation(page, /game-day\.html\?teamId=/);
    const navigation = openGameDay(page, baseURL);
    try {
        expect(await gate.arrived).toContain('gameId=game-1');
        expect(new URL(page.url()).pathname).toBe('/fixture-start');
    } finally {
        gate.release();
    }
    await navigation;
    expect(await page.evaluate(() => [window.gameDayTest.auth.currentUser.uid,
        window.gameDayTest.holds.size, window.gameDayTest.timers.size])).toEqual(['coach-1', 0, 0]);
});

test('keeps full and limited Game Day entry independent of RSVP refresh', async ({ page, baseURL }) => {
    test.setTimeout(60000);
    await seedScenario(page, baseURL);
    await page.route(/\/(team\.html|app\/)$/, route =>
        route.fulfill({ contentType: 'text/html', body: '<main>Fixture destination</main>' }));
    const cases = [
        ['granted-assistant', { delegatedAccess: { full: true } }, {}, 'full'],
        ['team-admin', { adminEmails: ['admin@example.test'] }, { email: 'admin@example.test' }, 'full'],
        ['site-admin', {}, { isAdmin: true }, 'full'],
        ['assistant', {}, {}, 'team'], ['player', {}, {}, 'team'], ['other-coach', {}, {}, 'team'],
        ['newcomer', {}, {}, 'team'],
        ['parent', {}, { parentOf: [{ teamId: 'team-1', playerId: 'p1' }] }, 'team'],
        ['second-parent', {}, { parentPlayerKeys: ['team-1::p1'] }, 'team'],
        ['visitor', {}, null, 'app'],
        ['video', { teamPermissions: { videography: { memberIds: ['video'] } } }, {}, 'video'],
        ['coach-1', {}, {}, 'diamond']
    ];
    for (const [role, teamPatch, userPatch, result] of cases) {
        const scenario = createScenario();
        Object.assign(scenario.team, teamPatch);
        scenario.user = userPatch && { uid: role, ...userPatch };
        if (result === 'diamond') scenario.game.trackingEngine = 'diamond-v2';
        await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORE_KEY, scenario]);
        await page.goto(buildUrl(baseURL, '/game-day.html?teamId=team-1&gameId=game-1'));
        if (result === 'full') {
            await page.locator('#mode-btn-pregame').click();
            await expect(page.locator('#rsvp-panel').getByRole('button')).toHaveCount(9);
            expect(await calls(page, 'read')).toHaveLength(1);
            continue;
        }
        if (result === 'team' || result === 'app') {
            await expect(page).toHaveURL(result === 'team' ? /team\.html#teamId=team-1/ : /\/app\/#\/auth/);
            await expect(page.getByText('Fixture destination')).toBeVisible();
        } else if (result === 'video') {
            await expect(page.getByText('Videographer access', { exact: true })).toBeVisible();
        } else {
            await expect(page.getByRole('link', { name: 'Open scorekeeper' }))
                .toHaveAttribute('href', '/app/#/schedule/team-1/game-1/diamond-v2');
        }
        await expect(page.locator('#rsvp-panel button')).toHaveCount(0);
        expect((await getStore(page)).rsvpReadCount ?? 0).toBe(0);
    }
});

for (const width of [390, 1280]) {
    for (const historyFirst of [true, false]) {
        test(`preserves Wrap-Up draft at ${width}px with ${historyFirst ? 'early' : 'late'} history`, async ({ page, baseURL }) => {
            await page.setViewportSize({ width, height: 900 });
            const scenario = createScenario();
            Object.assign(scenario.game, {
                status: 'scheduled', liveStatus: 'scheduled', homeScore: 0, awayScore: 0,
                gameDayChatMode: 'ask', gameDayChatHistory: []
            });
            await seedScenario(page, baseURL, scenario);
            const editor = buildUrl(baseURL, '/game-day.html?teamId=team-1&gameId=game-1');
            await page.goto(editor);
            await expect(page.locator('#pre-game-view')).toBeVisible();
            await page.evaluate(() => window.gameDayTest.hold('history', 'wrapup'));
            await page.getByRole('button', { name: 'Wrap-Up', exact: true }).click();
            await page.waitForFunction(() => !!window.gameDayTest.holds.get('wrapup')?.resolve);

            const home = page.locator('#wrapup-home-score');
            const away = page.locator('#wrapup-away-score');
            const notes = page.locator('#post-game-notes');
            await expect(home).toHaveValue('0');
            await expect(away).toHaveValue('0');
            await expect(notes).toHaveValue('');
            const releaseHistory = () => page.evaluate(() => window.gameDayTest.release('wrapup'));
            if (historyFirst) await releaseHistory();

            await home.fill('2');
            await away.fill('1');
            await notes.fill('  Final drill  ');
            await notes.evaluate(el => el.setSelectionRange(4, 7));
            if (!historyFirst) await releaseHistory();
            await expect(home).toHaveValue('2');
            await expect(away).toHaveValue('1');
            await expect(notes).toHaveValue('  Final drill  ');
            await expect(notes).toBeFocused();
            expect(await notes.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([4, 7]);

            await page.route('**/game.html', route => route.fulfill({ body: 'Report destination fixture' }));
            await page.locator('#wrapup-done-btn').click();
            await expect(page).toHaveURL(/game\.html#teamId=team-1&gameId=game-1$/);
            const saved = await getStore(page);
            expect(saved.updateCalls).toEqual([{
                teamId: 'team-1', gameId: 'game-1',
                patch: {
                    homeScore: 2, awayScore: 1, postGameNotes: 'Final drill',
                    scoreOrientation: 'team-opponent', status: 'completed', liveStatus: 'completed'
                }
            }]);
            expect(saved.game).toMatchObject(saved.updateCalls[0].patch);
            await page.goto(editor);
            await expect(notes).toHaveValue('Final drill');
            await expect(home).toHaveValue('2');
            await expect(away).toHaveValue('1');
        });
    }
}

test('refreshes clean Wrap-Up fields, retains a refused draft, and does not reopen after dismissal', async ({ page, baseURL }) => {
    const scenario = createScenario();
    Object.assign(scenario.game, {
        status: 'completed', liveStatus: 'completed', isHome: false,
        scoreOrientation: 'venue', homeScore: 4, awayScore: 7, postGameNotes: 'old',
        gameDayChatMode: 'ask', gameDayChatHistory: []
    });
    await seedScenario(page, baseURL, scenario);
    await page.goto(buildUrl(baseURL, '/game-day.html?teamId=team-1&gameId=game-1'));
    const panel = page.locator('#wrapup-panel');
    const home = page.locator('#wrapup-home-score');
    const away = page.locator('#wrapup-away-score');
    const notes = page.locator('#post-game-notes');
    await expect(panel).toBeVisible();
    await expect(home).toHaveValue('7');
    await expect(away).toHaveValue('4');
    await expect(notes).toHaveValue('old');
    await home.fill('2');
    const emitGame = patch => control(page, 'emit', 'game', 0, { ...scenario.game, ...patch });
    await emitGame({ homeScore: 3, awayScore: 8, postGameNotes: 'new', rotationActual: { H1: { keeper: 'p3' } } });
    await expect(home).toBeFocused();
    await expect(home).toHaveValue('2');
    await expect(away).toHaveValue('3');
    await expect(notes).toHaveValue('new');

    await control(page, 'hold', 'complete', 'refused');
    await page.locator('#wrapup-done-btn').click();
    await waitForHold(page, 'refused');
    const dialog = page.waitForEvent('dialog').then(async alert => {
        const message = alert.message();
        await alert.accept();
        return message;
    });
    await control(page, 'release', 'refused', 'Refused');
    expect(await dialog).toBe('Error saving: Refused');
    await expect(panel).toBeVisible();
    await expect(home).toHaveValue('2');
    await expect(away).toHaveValue('3');
    expect((await getStore(page)).updateCalls).toEqual([]);

    await panel.getByRole('button', { name: '×' }).click();
    await emitGame({ homeScore: 2, awayScore: 9, postGameNotes: 'latest', rotationActual: { H2: { keeper: 'p3' } } });
    await expect(panel).toBeHidden();
    await page.getByRole('button', { name: 'Wrap-Up', exact: true }).click();
    await expect(home).toHaveValue('9');
    await expect(away).toHaveValue('2');
    await expect(notes).toHaveValue('latest');

    await notes.fill('Unsaved on this visit');
    await page.route('**/fixture-away-from-wrapup', route => route.fulfill({ body: 'Another page' }));
    await page.goto(buildUrl(baseURL, '/fixture-away-from-wrapup'));
    await page.goBack();
    await expect(panel).toBeVisible();
    await expect(notes).toHaveValue('old');
});

const recoveryUrl = '/game-day.html?teamId=team-1&gameId=linked';
const linkedPath = 'teams/team-1/games/linked';
const linkedNote = linkedPath + '/coachNotes/main';
const sharePath = 'leagues/fixture/sharedGames/projected';
const sharedNote = sharePath + '/teamCoachNotes/team-1';

function recoveryScenario({ nullDate = false, alone = false, mirror = false } = {}) {
    const fixture = createScenario();
    Object.assign(fixture.team, {
        isDelegatedTeamContext: true, delegatedAccess: { full: true, classicStatsManager: true },
        streamAccessMode: 'confirmed_members'
    });
    fixture.gamesById = {
        linked: { id: 'linked', opponent: 'Linked opponent', status: 'scheduled',
            gamePlan: { formationId: 'soccer-9v9', numPeriods: 2, lineups: {} },
            ...(nullDate ? { date: null } : { id: 'stored-game', teamId: 'stored-team',
                sharedGamePath: sharePath, _sharedGamePath: sharePath }),
            ...(mirror ? { sharedGameId: 'projected' } : {}) },
        ...(!alone ? { dated: { id: 'dated', date: '2040-01-01T00:00:00Z', opponent: 'Dated opponent',
            status: 'scheduled', gamePlan: { formationId: 'soccer-9v9', numPeriods: 2, lineups: {} } } } : {})
    };
    fixture.notesByPath = { [linkedNote]: { text: 'Linked note' }, [sharedNote]: { text: 'Unrelated shared note' } };
    return fixture;
}

async function startRecovery(page, baseURL, scenario, { holds = [], url = recoveryUrl } = {}) {
    await page.route('**/recovery-fixture', route => route.fulfill({ contentType: 'text/html', body: '<title>Game Day fixture</title>' }), { times: 1 });
    await page.goto(new URL('/recovery-fixture', baseURL).href);
    await page.evaluate(([key, scenario, holds]) => {
        localStorage.setItem(key, JSON.stringify(scenario));
        sessionStorage.setItem(key + ':controls', JSON.stringify({ holds, timerDelays: [10000] }));
    }, [STORE_KEY, scenario, holds]);
    await page.goto(new URL(url, baseURL).href, { waitUntil: 'domcontentloaded' });
}

const entryCalls = (page, kind) => page.evaluate(kind =>
    window.gameDayTest.calls.filter(call => call.kind === kind).map(call => call.args), kind);

for (const width of [390, 1280]) {
    test.describe(`undated direct Game Day entry at ${width}px`, () => {
        test.use({ viewport: { width, height: 820 }, hasTouch: width === 390 });

        for (const nullDate of [false, true]) {
            const alone = (width === 390) === nullDate;
            test(`opens, drafts and reloads the linked ${nullDate ? 'null' : 'omitted'} date ${alone ? 'alone' : 'beside a dated game'}`, async ({ page, baseURL }) => {
                const errors = [];
                page.on('pageerror', error => errors.push(error.message));
                const fixture = recoveryScenario({ nullDate, alone });
                await startRecovery(page, baseURL, fixture);
                const picker = page.locator('#formation-picker');
                const input = page.locator('#coaches-only-note-input');
                await expect(page.locator('#subbanner-title')).toHaveText('vs. Linked opponent');
                await expect(page.locator('#subbanner-date')).toBeEmpty();
                await expect(page.locator('#gi-opponent')).toHaveText('vs. Linked opponent');
                await expect(page.locator('#gi-date')).toBeEmpty();
                await expect(page).toHaveURL(new URL(recoveryUrl, baseURL).href);
                await expect(input).toHaveValue('Linked note');
                expect(await entryCalls(page, 'note')).toEqual([[linkedNote]]);
                expect(await entryCalls(page, 'exact')).toEqual(nullDate ? [] : [[linkedPath]]);
                expect(await entryCalls(page, 'detail')).toEqual(nullDate ? [['team-1', 'linked']] : []);
                expect(await entryCalls(page, 'startup-rsvp')).toEqual([['team-1', 'linked', 'coach-1']]);
                expect(await entryCalls(page, 'read')).toEqual([['team-1', 'linked']]);
                expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', 'linked']]);
                if (!nullDate) {
                    await page.evaluate(key => window.gameDayTest.emit('game', 0, JSON.parse(localStorage.getItem(key)).gamesById.linked), STORE_KEY);
                    await input.fill('Updated linked note');
                    await page.getByRole('button', { name: 'Save private note' }).click();
                    await expect(page.locator('#coaches-only-note-status')).toHaveText('Private note saved.');
                    expect((await getStore(page)).coachesOnlyNoteWriteCalls.map(call => call.path)).toEqual([linkedNote]);
                }
                await picker.selectOption('basketball-5v5');
                const save = page.getByRole('button', { name: 'Save Draft', exact: true });
                await save.focus();
                await page.keyboard.press('Enter');
                await expect(page.getByRole('button', { name: 'Saved!' })).toBeVisible();
                const persisted = await getStore(page);
                expect(persisted.updateCalls.map(call => call.gameId)).toEqual(['linked']);
                expect(persisted.gamesById.linked.gamePlan.formationId).toBe('basketball-5v5');
                expect(Object.hasOwn(persisted.gamesById.linked, 'date')).toBe(nullDate);
                if (nullDate) expect(persisted.gamesById.linked.date).toBeNull();
                expect(persisted.gamesById.dated).toEqual(fixture.gamesById.dated);
                await page.reload({ waitUntil: 'domcontentloaded' });
                await expect(page.locator('#subbanner-title')).toHaveText('vs. Linked opponent');
                await expect(picker).toHaveValue('basketball-5v5');
                await expect(input).toHaveValue(nullDate ? 'Linked note' : 'Updated linked note');
                expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', 'linked']]);
                expect(errors).toEqual([]);
            });
        }
    });
}

for (const branch of ['homeTeamId', 'awayTeamId']) {
    for (const evidence of ['complete', 'denied', 'pending', 'cached']) {
        test(`recovery uses ${evidence} shared evidence for the ${branch} mirror`, async ({ page, baseURL }) => {
            const fixture = recoveryScenario({ mirror: true });
            fixture.sharedByPath = { [sharePath]: { [branch]: 'team-1', status: 'scheduled' } };
            if (evidence === 'denied') fixture.sharedDenied = branch;
            if (['pending', 'cached'].includes(evidence)) {
                fixture.sharedMetadata = { [branch]: { fromCache: evidence === 'cached', hasPendingWrites: evidence === 'pending' } };
            }
            // This fixture represents an initially partial Classic list.
            await startRecovery(page, baseURL, fixture, { url: '/game-day.html?teamId=team-1&gameId=dated#gameId=linked' });
            if (evidence === 'complete') {
                await expect(page.locator('#subbanner-title')).toHaveText('vs. Dated opponent');
                await expect(page).toHaveURL(new URL('/game-day.html?teamId=team-1&gameId=dated', baseURL).href);
                expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', 'dated']]);
                expect(await entryCalls(page, 'startup-rsvp')).toEqual([['team-1', 'dated', 'coach-1']]);
            } else {
                await expect(page.getByText('Failed to load game data: Could not load selected game.')).toBeVisible();
                await expect(page).toHaveURL(/gameId=dated#gameId=linked$/);
                expect(await entryCalls(page, 'subscribe')).toEqual([]);
                expect(await entryCalls(page, 'detail')).toEqual([]);
            }
            expect(await entryCalls(page, 'shared')).toEqual([['homeTeamId', 'team-1'], ['awayTeamId', 'team-1']]);
            const writes = (await getStore(page)).updateCalls;
            if (evidence === 'complete') expect(writes.every(write => write.gameId === 'dated' && !write.patch.gamePlan)).toBe(true);
            else expect(writes).toEqual([]);
        });
    }
}

for (const stage of ['inventory', 'exact', 'shared', 'detail', 'startup-rsvp']) {
    for (const reject of [false, true]) {
        test(`permanently retires a held ${stage} ${reject ? 'failure' : 'success'} after an observed away-and-back switch`, async ({ page, baseURL }) => {
            const fixture = recoveryScenario({ mirror: stage === 'shared' });
            if (stage === 'detail') fixture.gamesById.linked.status = 'cancelled';
            await startRecovery(page, baseURL, fixture, { holds: [[stage, 'older']] });
            await expect.poll(() => page.evaluate(() => window.gameDayTest.calls.some(call => call.hold === 'older'))).toBe(true);
            await expect(page.getByText('Loading Game Day…')).toBeVisible();
            const before = await page.evaluate(() => window.gameDayTest.calls.length);
            await page.evaluate(({ raw, reject }) => {
                const controls = window.gameDayTest;
                if (raw) {
                    let remaining = 2;
                    navigation.addEventListener('navigate', e => { if (remaining-- > 0) e.preventDefault(); });
                    const original = controls.auth.currentUser;
                    controls.auth.currentUser = { uid: 'different' };
                    controls.emit('raw', 0, controls.auth.currentUser);
                    controls.auth.currentUser = original;
                    controls.emit('raw', 0, original);
                } else {
                    location.hash = 'gameId=dated';
                    history.replaceState({}, '', location.pathname + location.search);
                }
                controls.release('older', reject ? 'late failure' : undefined);
            }, { raw: ['exact', 'startup-rsvp'].includes(stage), reject });
            expect(await page.evaluate(() => ({ calls: window.gameDayTest.calls.length, timers: window.gameDayTest.timers.size,
                disposed: window.gameDayTest.listeners.get('raw')[0].disposals }))).toEqual({ calls: before, timers: 0, disposed: 0 });
            await expect(page).toHaveURL(new URL(recoveryUrl, baseURL).href);
            await expect(page.locator('#workspace')).toBeEmpty();
            await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
            expect(await page.evaluate(() => ['raw', 'profile'].map(k => window.gameDayTest.listeners.get(k)[0].disposals))).toEqual([1, 1]);
            expect((await getStore(page)).updateCalls).toEqual([]);
            await page.reload({ waitUntil: 'domcontentloaded' });
            const winner = stage === 'detail' ? 'dated' : 'linked';
            await expect(page.locator('#subbanner-title')).toHaveText(winner === 'linked' ? 'vs. Linked opponent' : 'vs. Dated opponent');
            expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', winner]]);
        });
    }
}

test('distinguishes a deleted linked game from an incomplete read and a genuinely empty team', async ({ page, baseURL }) => {
    const fixture = recoveryScenario({ alone: true });
    delete fixture.gamesById.linked;
    await startRecovery(page, baseURL, fixture);
    await expect(page.getByText('Could not load selected game.', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(new URL(recoveryUrl, baseURL).href);
    const back = page.getByRole('link', { name: '← Back to Dashboard' });
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    expect(await entryCalls(page, 'subscribe')).toEqual([]);
    await page.goto(buildUrl(baseURL, '/game-day.html?teamId=team-1'));
    await expect(page.getByText(/No games found for this team/)).toBeVisible();
    expect(await entryCalls(page, 'exact')).toEqual([]);

    await startRecovery(page, baseURL, { ...recoveryScenario(), exactMetadata: { fromCache: true, hasPendingWrites: false } });
    await expect(page.getByText('Failed to load game data: Could not load selected game.')).toBeVisible();
    await expect(page).toHaveURL(new URL(recoveryUrl, baseURL).href);
    expect(await entryCalls(page, 'subscribe')).toEqual([]);
});

test('does not add reads for a dated hit or broaden exact recovery to a non-manager', async ({ page, baseURL }) => {
    const fixture = recoveryScenario();
    await startRecovery(page, baseURL, fixture, { url: '/game-day.html?teamId=team-1&gameId=dated' });
    await expect(page.locator('#subbanner-title')).toHaveText('vs. Dated opponent');
    expect(await entryCalls(page, 'exact')).toEqual([]);
    expect(await entryCalls(page, 'shared')).toEqual([]);

    fixture.team.delegatedAccess = { full: true, classicStatsManager: false };
    await startRecovery(page, baseURL, fixture);
    await expect(page.locator('#subbanner-title')).toHaveText('vs. Dated opponent');
    expect(await entryCalls(page, 'exact')).toEqual([]);
    expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', 'dated']]);
});

test('hands a recovered Diamond game to its own tracker without enabling Classic writes', async ({ page, baseURL }) => {
    const fixture = recoveryScenario();
    fixture.gamesById.linked.trackingEngine = 'diamond-v2';
    await startRecovery(page, baseURL, fixture, { url: '/game-day.html#teamId=team-1&gameId=linked' });
    await expect(page.getByRole('heading', { name: 'vs Linked opponent' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open scorekeeper' })).toHaveAttribute('href', /team-1.*linked|linked.*team-1/);
    await expect(page.getByRole('button', { name: 'Save Draft' })).toBeHidden();
    await expect(page).toHaveURL(new URL(recoveryUrl, baseURL).href);
    expect(await entryCalls(page, 'note')).toEqual([]);
    expect((await getStore(page)).updateCalls).toEqual([]);
});

for (const defer of ['raw', 'profile']) {
    test('joins auth once with delayed ' + defer + ' and retires before draft blur', async ({ page, baseURL }) => {
        await page.setViewportSize({ width: defer === 'raw' ? 390 : 1280, height: 920 });
        await seedScenario(page, baseURL);
        await page.evaluate(([key, defer]) => sessionStorage.setItem(key + ':controls',
            JSON.stringify({ defer, timerDelays: [450, 10000] })), [STORE_KEY, defer]);
        await page.goto(new URL('/game-day.html?teamId=team-1&gameId=missing', baseURL).href);
        await expect(page.locator('#loading-overlay')).toBeVisible();
        await expect(page.locator('#workspace')).toHaveJSProperty('inert', true);
        expect(await entryCalls(page, 'context')).toEqual([]);
        await page.evaluate(kind => {
            const c = window.gameDayTest;
            c.emit(kind, 0, c.profile);
        }, defer);
        await page.locator('#mode-btn-pregame').click();
        const draft = page.locator('#scouting-notes');
        await draft.fill('unsaved');
        await page.evaluate(() => {
            const c = window.gameDayTest;
            c.emit('raw', 0, c.profile);
            c.emit('profile', 0, { ...c.profile });
        });
        await expect(draft).toBeFocused();
        await expect(draft).toHaveValue('unsaved');
        expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', 'game-1']]);
        expect(await page.evaluate(() => {
            const c = window.gameDayTest;
            const routes = [];
            navigation.addEventListener('navigate', event => {
                routes.push(event.navigationType);
                event.preventDefault();
            });
            for (const user of [null, null, c.profile, c.profile]) {
                c.auth.currentUser = user;
                c.emit('raw', 0, user);
                c.emit('profile', 0, c.profile);
            }
            c.emit('game', 0, {});
            c.emit('events', 0, []);
            c.emit('stats', 0, {});
            for (const id of c.timers.keys()) c.fire(id, true);
            window.saveScore();
            window.finishGame();
            window.setCoachPlayerRsvp('p1', 'going');
            for (let i = 0; i < 2; ++i) dispatchEvent(new Event('pagehide'));
            return { routes, stops: ['raw','profile','game','events','stats'].map(k => c.listeners.get(k)[0].disposals) };
        })).toEqual({ routes: ['push', 'reload'], stops: [1,1,1,1,1] });
        await expect(page.locator('#workspace')).toBeEmpty();
        expect(await entryCalls(page, 'write')).toEqual([]);
        expect((await getStore(page)).updateCalls).toEqual([]);
    });
}

test('retirement during availability acknowledgement keeps the submitted record but stops follow-ups', async ({ page, baseURL }) => {
    await startRsvpScenario(page, baseURL, [['ack','pending']]);
    await page.locator('#rsvp-panel').getByRole('button', { name: 'Maybe' }).first().click();
    await expect.poll(() => entryCalls(page, 'ack')).toHaveLength(1);
    await page.evaluate(() => {
        dispatchEvent(new Event('pagehide'));
        window.gameDayTest.release('pending');
    });
    const store = await getStore(page);
    expect(store.rsvps['team-1']['game-1']['coach-1__p1'].response).toBe('maybe');
    expect(store.rsvpNotes?.['coach-1__p1']).toBeUndefined();
    expect(await entryCalls(page, 'read')).toHaveLength(1);
    await expect(page.locator('#workspace')).toBeEmpty();
});

test('chat fallback uses only the account and selected game; remote state takes precedence', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL);
    await page.evaluate(() => {
        const cache = text => JSON.stringify({ chatMode: 'ask', chatHistory: [{ role: 'assistant', text }] });
        localStorage.setItem('gameDayChat-team-1-game-1', cache('unowned'));
        for (const [uid, team, game, value] of [
            ['coach-1','team-1','game-1','selected'],
            ['coach-2','team-1','game-1','other'],
            ['coach-1','team-1','missing','requested'],
            ['coach-1','team-2','game-1','elsewhere']
        ]) localStorage.setItem('gameDayChatByAccount:' + JSON.stringify([uid, team, game]), cache(value));
    });
    await openGameDay(page, baseURL, 'missing');
    const list = page.locator('#chat-bubble-list');
    await expect(list).toHaveText('selected');
    await page.evaluate(key => {
        const store = JSON.parse(localStorage.getItem(key));
        store.game.gameDayChatHistory = [{ role: 'assistant', text: 'remote' }];
        localStorage.setItem(key, JSON.stringify(store));
    }, STORE_KEY);
    await page.reload();
    await expect(list).toHaveText('remote');
    expect(await page.evaluate(() => localStorage.getItem('gameDayChat-team-1-game-1'))).toContain('unowned');
});

test('failed setup drains the game listener and leaves auth routing active', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario({ failStats: true }));
    await page.goto(new URL('/game-day.html?teamId=team-1&gameId=missing', baseURL).href);
    await expect(page.getByRole('alert')).toContainText('Failed to load game data: <fixture>');
    await expect(page.locator('#workspace')).toBeEmpty();
    expect(new URL(page.url()).searchParams.get('gameId')).toBe('missing');
    await page.getByRole('link', {name:'← Back to Dashboard'}).focus();
    expect(await page.evaluate(() => {
        const c = window.gameDayTest;
        const before = ['game','raw','profile'].map(k => c.listeners.get(k)[0].disposals);
        navigation.addEventListener('navigate', e => e.preventDefault());
        c.auth.currentUser = null;
        c.emit('raw', 0, null);
        return [before, Object.keys(localStorage).filter(k => k.startsWith('gameDayChatByAccount:'))];
    })).toEqual([[1,0,0], []]);
    await expect(page.locator('#entry-error')).toBeEmpty();
});

for (const reject of [false, true]) {
    test('drops pending manager continuations after pagehide: ' + (reject ? 'failure' : 'success'), async ({page, baseURL}) => {
        await seedScenario(page, baseURL);
        await openGameDay(page, baseURL);
        const effects = await page.evaluate(async reject => {
            const c = window.gameDayTest;
            const actions = ['generateCoachFocus', 'sendChatMessage', 'aiOptimizeLineup', 'analyzeGame', 'generateSummary'];
            c.timerDelays.add(450);
            actions.forEach(name => c.hold('generate', name));
            c.hold('complete', 'finish');
            const work = actions.map(name => window[name]('fixture'));
            work.push(window.finishGame());
            const cache = JSON.stringify(localStorage);
            const button = document.querySelector('#chat-send-btn');
            const status = document.querySelector('#wrapup-ai-status');
            dispatchEvent(new Event('pagehide'));
            status.textContent = 'retired';
            for (const name of [...actions, 'finish']) c.release(name, reject ? 'late' : undefined);
            for (const id of c.timers.keys()) c.fire(id, true);
            await Promise.all(work);
            return { status: status.textContent, busy: button.disabled,
                local: Object.keys(localStorage).filter(k => k.startsWith('gameDayChatByAccount:'))
                    .every(k => localStorage[k] === JSON.parse(cache)[k]) };
        }, reject);
        expect(effects).toEqual({status:'retired', busy:true, local:true});
        expect((await getStore(page)).updateCalls.map(call => call.patch.status)).toEqual(reject ? [] : ['completed']);
        await expect(page).toHaveURL(/game-day.html/);
    });
}

test('Diamond handoff never grants Classic actions and clears on sign-out', async ({page, baseURL}) => {
    const fixture = createScenario();
    fixture.game.trackingEngine = 'diamond-v2';
    await seedScenario(page, baseURL, fixture);
    await page.goto(new URL('/game-day.html?teamId=team-1&gameId=game-1', baseURL).href);
    await expect(page.locator('#limited-workspace main')).toBeVisible();
    await page.evaluate(async () => {
        await window.saveScore();
        await window.setCoachPlayerRsvp('p1','going');
        const c = window.gameDayTest;
        navigation.addEventListener('navigate', e => e.preventDefault());
        c.auth.currentUser = null;
        c.emit('raw', 0, null);
    });
    await expect(page.locator('#limited-workspace')).toBeEmpty();
    expect(await entryCalls(page,'write')).toEqual([]);
    expect((await getStore(page)).updateCalls).toEqual([]);
});

for (const mode of ['full', 'limited', 'failed', 'late']) {
    test('real header search belongs to the ready Game Day entry: ' + mode, async ({ page, baseURL }) => {
        await page.setViewportSize({ width: mode === 'limited' ? 390 : 1280, height: 900 });
        await page.route(/\/js\/utils\.js(?:\?.*)?$/, route => route.continue());
        const search = /\/js\/global-search\.js(?:\?.*)?$/;
        if (mode === 'late') {
            await page.route(search, async route => {
                const response = await route.fetch();
                await route.fulfill({ response, body: 'await new Promise(resolve => window.releaseSearch = resolve);\n' + await response.text() });
            });
        }
        const fixture = createScenario({ failStats: mode === 'failed' });
        if (mode === 'limited') fixture.game.trackingEngine = 'diamond-v2';
        await startRecovery(page, baseURL, fixture, {
            holds: [['inventory', 'boot'], ['search', 'pendingSearch']], url: '/game-day.html?teamId=team-1&gameId=game-1'
        });
        const dialog = page.locator('[data-global-search-root]');
        const input = dialog.locator('input');
        const unavailable = async () => {
            await page.keyboard.press('Control+k');
            await expect(dialog).toHaveCount(0);
            await expect(page.locator('body')).not.toHaveClass(/overflow-hidden/);
            await expect(page.locator('#header-container button, #header-container a')).toHaveCount(0);
        };
        await expect.poll(() => entryCalls(page, 'inventory')).toHaveLength(1);
        await expect(page.getByText('Loading Game Day…')).toBeVisible();
        const checkTab = async () => {
            await page.keyboard.press('Tab');
            expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
            await expect(page.locator('#footer-container')).toBeHidden();
            await expect(page.locator('#footer-container')).toHaveJSProperty('inert', true);
        };
        await unavailable();
        await checkTab();
        await page.evaluate(() => window.gameDayTest.release('boot'));
        if (mode === 'failed') {
            const back = page.getByRole('link', { name: '← Back to Dashboard' });
            await back.focus();
            await unavailable();
            await expect(back).toBeFocused();
            await checkTab();
            return;
        }
        await expect(page.locator('#header-container header')).toBeVisible();
        await expect(page.locator('footer a')).toHaveCount(6);
        const browse = page.locator('footer a').first();
        await expect(browse).toBeVisible();
        await browse.focus();
        await expect(browse).toBeFocused();
        if (mode === 'late') {
            await page.waitForFunction(() => !!window.releaseSearch);
        } else {
            await expect(page.locator('[data-global-search-icon]')).toHaveCount(1);
            await page.keyboard.press('Control+k');
            await expect(input).toBeFocused();
            await input.fill('draft');
            await expect.poll(() => entryCalls(page, 'search')).toHaveLength(1);
            await page.evaluate(() => {
                const c = window.gameDayTest;
                c.emit('raw', 0, c.profile);
                c.emit('profile', 0, { ...c.profile });
            });
            await expect(input).toBeFocused();
            await expect(input).toHaveValue('draft');
            if (mode === 'limited') await page.keyboard.press('Escape');
        }
        await page.evaluate(async mode => {
            if (mode === 'limited') {
                navigation.addEventListener('navigate', e => e.preventDefault());
                const c = window.gameDayTest;
                c.auth.currentUser = null;
                c.emit('raw', 0, null);
            } else {
                window.dispatchEvent(new PageTransitionEvent('pagehide'));
            }
            if (mode !== 'late') {
                window.gameDayTest.release('pendingSearch', mode === 'limited' ? 'late failure' : undefined);
            } else {
                window.releaseSearch();
                await import(performance.getEntriesByType('resource').find(r => r.name.includes('/global-search.js')).name);
            }
        }, mode);
        await unavailable();
        await checkTab();
        await expect(page.locator('[data-global-search-root] :focus, #header-container :focus')).toHaveCount(0);
    });
}

for (const attempt of ['Contact', 'cancelled Edit']) {
    test('Game Day keeps drafts after ' + attempt, async ({ page, baseURL }) => {
        await page.route(/\/js\/utils\.js(?:\?.*)?$/, route => route.continue());
        const fixture = createScenario();
        Object.assign(fixture.game, { status: 'scheduled', liveStatus: 'scheduled', gameDayChatMode: 'ask' });
        await startRecovery(page, baseURL, fixture, { url: '/game-day.html?teamId=team-1&gameId=game-1' });
        const draft = page.locator('#chat-input');
        await draft.fill('Unsent question');
        const url = page.url();
        await page.evaluate(() => {
            window.attempts = [];
            navigation.addEventListener('navigate', e => window.attempts.push(e.destination.url));
        });
        if (attempt === 'Contact') {
            await page.getByRole('link', { name: 'Contact', exact: true }).click();
            await page.waitForFunction(() => window.attempts.some(url => url.startsWith('mailto:')));
        } else {
            const cancelled = page.waitForEvent('requestfailed', request => request.url().includes('/edit-schedule.html'));
            await page.route('**/edit-schedule.html', route => route.abort('aborted'));
            await page.locator('#gi-edit-link').click({ noWaitAfter: true });
            await cancelled;
        }
        await expect(page).toHaveURL(url);
        await expect(draft).toHaveValue('Unsent question');
        await expect(page.locator('#header-container header')).toBeVisible();
        await page.locator('#chat-mode-lineup').click();
        await expect(page.locator('#chat-mode-hint')).toHaveText('Get AI lineup suggestions');
        expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', 'game-1']]);
    });
}

test('Game Day retires immediately on a committed route change even when restored in the same task', async ({ page, baseURL }) => {
    await startRecovery(page, baseURL, createScenario(), { url: '/game-day.html?teamId=team-1&gameId=game-1' });
    await expect(page.locator('#workspace')).toBeVisible();
    await page.evaluate(() => {
        const url = location.href;
        history.pushState({}, '', '?teamId=team-1&gameId=other');
        history.replaceState({}, '', url);
    });
    await expect(page.locator('#workspace')).toBeEmpty();
    await expect(page.locator('#footer-container')).toBeHidden();
    expect(await entryCalls(page, 'subscribe')).toEqual([['team-1', 'game-1']]);
});
