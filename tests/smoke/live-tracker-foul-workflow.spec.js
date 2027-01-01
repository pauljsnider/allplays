import { test, expect } from '@playwright/test';
import { AUTH_SESSION_CACHE_KEY, buildAuthSessionSnapshot } from '../../js/auth-session-cache.js';

const STORE_KEY = '__liveTrackerSmokeStore';
const LOCAL_STATE_KEY = 'liveTrackerState:team-1:game-1';
const PENDING_QUEUE_KEY = 'liveTrackerPendingQueue:team-1:game-1';

function buildUrl(baseURL, path) {
    const url = new URL(path, `${baseURL}/`);
    url.searchParams.set('cb', String(Date.now()));
    return url.toString();
}

function createScenario(overrides = {}) {
    return {
        team: {
            id: 'team-1',
            name: 'Comets',
            sport: 'Basketball',
            delegatedAccess: { scorekeeping: true }
        },
        game: {
            id: 'game-1',
            opponent: 'Rockets',
            statTrackerConfigId: 'cfg-basketball',
            homeScore: 0,
            awayScore: 0,
            liveHasData: false,
            liveStatus: 'scheduled',
            liveLineup: {
                onCourt: ['p1'],
                bench: ['p2']
            },
            opponentStats: {}
        },
        players: [
            { id: 'p1', name: 'Ava Cole', number: '3' },
            { id: 'p2', name: 'Mia Diaz', number: '5' }
        ],
        config: {
            id: 'cfg-basketball',
            baseType: 'Basketball',
            columns: ['PTS', 'REB', 'AST']
        },
        aggregatedStats: {},
        liveEvents: {},
        confirmResponses: [],
        confirmMessages: [],
        confirmResults: [],
        alerts: [],
        gameStatusUpdates: [],
        ...overrides
    };
}

const TRACKER_PATH = '/live-tracker.html#teamId=team-1&gameId=game-1';
const STAFF_UID = 'fixture-staff';
const PARENT_UID = 'fixture-parent';

function createGateScenario({ uid = STAFF_UID, started = true, grant = 'staff' } = {}) {
    const scenario = createScenario();
    scenario.players = [{ id: 'p1', name: 'Home Starter', number: '3' }];
    scenario.game.liveLineup.bench = [];
    scenario.game.opponentStats = { opp1: { name: 'Away Starter', number: '8', pts: 0, fouls: 0, reb: 0 } };
    scenario.scoringGate = { uid, grant, contextCalls: [], playerReads: [], writeCalls: [] };
    if (started) {
        Object.assign(scenario.game, {
            liveStatus: 'live', liveClockPeriod: 'Q1', liveClockMs: 2000, liveClockRunning: false
        });
        scenario.liveEvents = {
            start: { type: 'clock_start', period: 'Q1', gameClockMs: 0, createdAt: 1000 },
            pause: { type: 'clock_pause', period: 'Q1', gameClockMs: 2000, createdAt: 3000 }
        };
    }
    return scenario;
}

async function seedGateScenario(page, scenario) {
    await page.addInitScript(({ storeKey, scenario }) => {
        if (location.pathname !== '/live-tracker.html' || localStorage.getItem(storeKey) !== null) return;
        localStorage.setItem(storeKey, JSON.stringify(scenario));
    }, { storeKey: STORE_KEY, scenario });
}

async function observeScoringControls(page) {
    await page.addInitScript(() => {
        if (location.pathname !== '/live-tracker.html') return;
        const key = 'scoring-gate:rendered-panels';
        const seen = new Set();
        sessionStorage.setItem(key, '[]');
        const record = (records) => {
            // The data attributes identify each side even if the added card is
            // detached by the time the observer runs.
            const selector = 'button[data-stat]';
            for (const { target, addedNodes } of records) {
                for (const node of addedNodes) {
                    if (!(node instanceof Element)) continue;
                    const buttons = node.matches(selector) ? [node] : node.querySelectorAll(selector);
                    for (const button of buttons) {
                        if (button.hasAttribute('data-player') || target.closest?.('#live-players')) seen.add('home');
                        if (button.hasAttribute('data-opp') || target.closest?.('#opp-cards-mobile')) seen.add('away');
                    }
                }
            }
            sessionStorage.setItem(key, JSON.stringify([...seen].sort()));
        };
        const observer = new MutationObserver(record);
        observer.observe(document, { childList: true, subtree: true });
        window.addEventListener('pagehide', () => record(observer.takeRecords()), { once: true });
    });
}

function readObservedPanels(page) {
    return page.evaluate(() => JSON.parse(sessionStorage.getItem('scoring-gate:rendered-panels')));
}

async function observeQueuedWrites(page) {
    await page.addInitScript(queueKey => {
        if (location.pathname !== '/live-tracker.html') return;
        sessionStorage.setItem('scoring-gate:queued-write', 'false');
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (this === localStorage && key === queueKey && JSON.parse(value).length > 0) {
                sessionStorage.setItem('scoring-gate:queued-write', 'true');
            }
            return setItem.call(this, key, value);
        };
    }, PENDING_QUEUE_KEY);
}

// Shared by both mocked persistence modules; record attempts before any
// change, including methods that do not actually persist in the mocks.
const writeRecorder = `
        function recordWrite(method) {
            const store = loadStore();
            if (!store.scoringGate) return;
            store.scoringGate.writeCalls.push(method);
            saveStore(store);
        }
`;

function scoringButtons(page, side) {
    const panel = side === 'home' ? '#live-players' : '#opp-cards-mobile';
    const player = side === 'home' ? '[data-player="p1"]' : '[data-opp="opp1"]';
    return ['pts', 'fouls', 'reb'].map((stat, i) =>
        page.locator(`${panel} button${player}[data-stat="${stat}"][data-delta="${i === 0 ? 2 : 1}"]`)
    );
}

async function installModuleMocks(page) {
    await page.addInitScript(({ storeKey }) => {
        function loadStore() {
            try {
                return JSON.parse(window.localStorage.getItem(storeKey) || '{}');
            } catch {
                return {};
            }
        }

        function saveStore(store) {
            window.localStorage.setItem(storeKey, JSON.stringify(store));
        }

        window.alert = (message) => {
            const store = loadStore();
            store.alerts = store.alerts || [];
            store.alerts.push(String(message));
            saveStore(store);
        };

        window.confirm = (message) => {
            const store = loadStore();
            store.confirmMessages = store.confirmMessages || [];
            store.confirmResults = store.confirmResults || [];
            store.confirmResponses = store.confirmResponses || [];
            store.confirmMessages.push(String(message));
            const next = store.confirmResponses.length > 0 ? !!store.confirmResponses.shift() : true;
            store.confirmResults.push(next);
            saveStore(store);
            return next;
        };

        let online = loadStore().smokeOnline !== false;
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            get() {
                return online;
            }
        });

        window.__setSmokeOnline = (nextOnline) => {
            online = Boolean(nextOnline);
            const store = loadStore();
            store.smokeOnline = online;
            saveStore(store);
            window.dispatchEvent(new Event(online ? 'online' : 'offline'));
        };
    }, { storeKey: STORE_KEY });

    const dbModule = `
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function saveStore(store) {
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
        }

        ${writeRecorder}

        function clone(value) {
            return JSON.parse(JSON.stringify(value));
        }

        function createSnapshot(entries) {
            const docs = entries.map(([id, data, path]) => ({
                id,
                ref: { path },
                data() {
                    return clone(data);
                }
            }));

            return {
                size: docs.length,
                docs,
                forEach(callback) {
                    docs.forEach((doc) => callback(doc));
                }
            };
        }

        function livePath(collectionName, docId = '') {
            const suffix = docId ? '/' + docId : '';
            return 'teams/team-1/games/game-1/' + collectionName + suffix;
        }

        function orderedEntries(obj = {}) {
            return Object.entries(obj).sort(([, a], [, b]) => {
                return Number(a?.createdAt || 0) - Number(b?.createdAt || 0);
            });
        }

        export async function getTeam(teamId) {
            const store = loadStore();
            if (teamId === store.team?.id) return clone(store.team);
            if (teamId === store.game?.opponentTeamId) {
                return {
                    id: store.game.opponentTeamId,
                    name: store.game.opponentTeamName || store.game.opponent || 'Opponent',
                    photoUrl: store.game.opponentTeamPhoto || ''
                };
            }
            return null;
        }

        export function getUserProfile() {
            window.__delayedProfile = new Promise((resolve) => { window.__finishProfile = resolve; });
            return window.__delayedProfile;
        }
        export async function getUserTeams() { return [{ id: 'team-1' }]; }
        export async function listMyParentMembershipRequests() { return []; }
        export async function normalizeParentScopeLinks() { return { parentTeamIds: [], parentPlayerKeys: [] }; }
        export async function updateUserProfile() {}
        function unused() { throw new Error('Unexpected database call'); }
        export { unused as validateAccessCode, unused as markAccessCodeAsUsed, unused as redeemParentInvite,
            unused as redeemHouseholdInvite, unused as redeemCoParentInvite, unused as redeemFriendInvite,
            unused as rollbackParentInviteRedemption };

        export async function getGameDayTeamContext(teamId, gameId, options) {
            window.__trackerStarts = (window.__trackerStarts || 0) + 1;
            const store = loadStore();
            const gate = store.scoringGate;
            if (!gate) return clone(store.team);
            const uid = window.__smokeAuthUid;
            gate.contextCalls.push({ uid, teamId, gameId, options });
            saveStore(store);
            if (teamId !== store.team.id || gameId !== store.game.id) return null;

            const { delegatedAccess, ...team } = store.team;
            if (uid === ${JSON.stringify(STAFF_UID)} && gate.grant === 'staff') {
                return { ...team, delegatedAccess };
            }
            if (uid !== ${JSON.stringify(PARENT_UID)}) return null;
            if (gate.grant === 'absent') return { ...team, isPublic: true };
            return { ...team, delegatedAccess: { scorekeeping: false } };
        }

        export async function getTeams() {
            return [];
        }

        export async function getGame() {
            return clone(loadStore().game);
        }

        export async function getPlayers(teamId) {
            const store = loadStore();
            if (store.scoringGate) {
                store.scoringGate.playerReads.push(teamId);
                saveStore(store);
                if (store.scoringGate.grant === 'rejected') {
                    throw Object.assign(new Error('Fixture player read denied'), { code: 'permission-denied' });
                }
            }
            return clone(store.players || []);
        }

        export async function getConfigs() {
            const store = loadStore();
            return store.config ? [clone(store.config)] : [];
        }

        export function collection(_db, path) {
            return { path };
        }

        export function query(ref) {
            return ref;
        }

        export async function getDocs(ref) {
            const store = loadStore();
            const path = String(ref.path || '');
            if (path.endsWith('/aggregatedStats')) {
                return createSnapshot(Object.entries(store.aggregatedStats || {}).map(([id, data]) => [id, data, livePath('aggregatedStats', id)]));
            }
            if (path.endsWith('/liveEvents')) {
                return createSnapshot(orderedEntries(store.liveEvents || {}).map(([id, data]) => [id, data, livePath('liveEvents', id)]));
            }
            if (path.endsWith('/events')) {
                return createSnapshot([]);
            }
            return createSnapshot([]);
        }

        export async function deleteDoc(ref) {
            recordWrite('deleteDoc');
            const store = loadStore();
            const parts = String(ref.path || '').split('/');
            const collectionName = parts[parts.length - 2];
            const docId = parts[parts.length - 1];
            if (collectionName === 'aggregatedStats') {
                delete (store.aggregatedStats || {})[docId];
            }
            if (collectionName === 'liveEvents') {
                delete (store.liveEvents || {})[docId];
            }
            saveStore(store);
        }

        export async function updateGame(_teamId, _gameId, patch) {
            recordWrite('updateGame');
            const store = loadStore();
            store.game = { ...(store.game || {}), ...clone(patch) };
            saveStore(store);
        }

        export async function broadcastLiveEvent(_teamId, _gameId, event) {
            recordWrite('broadcastLiveEvent');
            if (navigator.onLine === false) {
                throw new Error('Smoke mock offline');
            }
            const store = loadStore();
            const eventId = event?.eventId || 'live-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            store.liveEvents = store.liveEvents || {};
            store.liveEvents[eventId] = {
                ...clone(event),
                eventId,
                createdAt: Number(event?.createdAt || Date.now())
            };
            saveStore(store);
            return { id: eventId };
        }

        export function subscribeLiveChat() {
            return () => {};
        }

        export async function postLiveChatMessage() {
            recordWrite('postLiveChatMessage');
            return null;
        }

        export async function setGameLiveStatus(_teamId, _gameId, status) {
            recordWrite('setGameLiveStatus');
            const store = loadStore();
            store.game = { ...(store.game || {}), liveStatus: status };
            store.gameStatusUpdates = store.gameStatusUpdates || [];
            store.gameStatusUpdates.push(status);
            saveStore(store);
        }
    `;

    const firebaseModule = `
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function saveStore(store) {
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
        }

        ${writeRecorder}

        function clone(value) {
            return JSON.parse(JSON.stringify(value));
        }

        export const db = {};
        export const auth = {};
        export const functions = {};
        export function onAuthStateChanged(_auth, handler) {
            const uid = loadStore().scoringGate?.uid || 'coach-1';
            window.__smokeAuthUid = uid;
            void handler({ uid, email: 'coach@example.com' });
            return () => {};
        }
        function unused() { throw new Error('Unexpected Firebase call'); }
        export { unused as signInWithEmailAndPassword, unused as createUserWithEmailAndPassword, unused as signOut,
            unused as GoogleAuthProvider, unused as signInWithPopup, unused as signInWithRedirect,
            unused as getRedirectResult, unused as isSignInWithEmailLink, unused as signInWithEmailLink,
            unused as updatePassword, unused as httpsCallable };

        export function doc(_db, ...segments) {
            return { path: segments.filter((segment) => segment != null && segment !== '').join('/') };
        }

        export async function setDoc(ref, data, options = {}) {
            recordWrite('setDoc');
            const store = loadStore();
            if (String(ref.path || '').includes('/aggregatedStats/')) {
                const playerId = String(ref.path || '').split('/').pop();
                store.aggregatedStats = store.aggregatedStats || {};
                store.aggregatedStats[playerId] = options.merge
                    ? { ...(store.aggregatedStats[playerId] || {}), ...clone(data) }
                    : clone(data);
            }
            saveStore(store);
        }

        export async function runTransaction(_db, callback) {
            recordWrite('runTransaction');
            if (navigator.onLine === false) {
                const error = new Error('Smoke mock offline');
                error.code = 'unavailable';
                throw error;
            }
            const store = clone(loadStore());
            const operations = [];
            const result = await callback({
                get: async ref => {
                    const path = String(ref.path || '');
                    const parts = path.split('/');
                    const collectionName = parts[parts.length - 2];
                    const value = path.endsWith('/games/game-1')
                        ? store.game : store[collectionName]?.[parts[parts.length - 1]];
                    return { exists: () => value !== undefined, data: () => value === undefined ? undefined : clone(value) };
                },
                set: (ref, data, options = {}) => operations.push({ kind: 'set', ref, data: clone(data), options }),
                update: (ref, data) => operations.push({ kind: 'update', ref, data: clone(data) }),
                delete: ref => operations.push({ kind: 'delete', ref })
            }).catch(error => {
                window.__smokeTransactionErrors = [...(window.__smokeTransactionErrors || []), error.message];
                throw error;
            });
            // Publish only after callback success; an epoch rejection commits nothing.
            // Apply this transaction's writes to current state so an unrelated
            // concurrent stat/event write is not lost by replacing a stale snapshot.
            const committed = loadStore();
            for (const operation of operations) {
                const path = String(operation.ref.path || '');
                const parts = path.split('/');
                const collectionName = parts[parts.length - 2];
                const id = parts[parts.length - 1];
                if (['aggregatedStats', 'privatePlayerStats', 'liveEvents', 'events'].includes(collectionName)) {
                    committed[collectionName] ||= {};
                    if (operation.kind === 'delete') delete committed[collectionName][id];
                    else committed[collectionName][id] = operation.options?.merge || operation.options?.mergeFields
                        ? { ...committed[collectionName][id], ...operation.data } : operation.data;
                } else if (operation.kind === 'update' && path.endsWith('/games/game-1')) {
                    committed.game = { ...committed.game, ...operation.data };
                } else {
                    committed.batchOps = [...(committed.batchOps || []), { type: operation.kind, path, data: operation.data }];
                }
            }
            saveStore(committed);
            return result;
        }

        export async function addDoc() {
            recordWrite('addDoc');
            return { id: 'doc-' + Date.now() };
        }

        export function writeBatch() {
            recordWrite('writeBatch');
            const operations = [];
            return {
                set(ref, data) {
                    operations.push({ type: 'set', path: ref.path, data: clone(data) });
                },
                update(ref, data) {
                    operations.push({ type: 'update', path: ref.path, data: clone(data) });
                },
                delete(ref) {
                    operations.push({ type: 'delete', path: ref.path });
                },
                async commit() {
                    const store = loadStore();
                    store.batchOps = (store.batchOps || []).concat(clone(operations));
                    saveStore(store);
                }
            };
        }

        export function onSnapshot(_ref, callback) {
            const store = loadStore();
            callback({
                docs: [],
                size: 0,
                forEach() {},
                data() {
                    return clone(store.game || {});
                }
            });
            return () => {};
        }

        export function serverTimestamp() {
            return { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0, _methodName: 'serverTimestamp' };
        }
    `;

    const utilsModule = `
        export function getUrlParams() {
            const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
            const search = window.location.search.startsWith('?') ? window.location.search.slice(1) : '';
            const raw = hash || search;
            return Object.fromEntries(new URLSearchParams(raw));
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

    const authModule = `
        export function checkAuth(callback) {
            const store = JSON.parse(localStorage.getItem(${JSON.stringify(STORE_KEY)}) || '{}');
            const uid = store.scoringGate?.uid || 'coach-1';
            window.__smokeAuthUid = uid;
            callback({ uid, email: 'coach@example.com' });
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

    const firebaseAppModule = `
        export function getApp() { return {}; }
    `;

    await page.route(/\/js\/db\.js\?v=\d+$/, async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: dbModule });
    });

    await page.route(/\/js\/firebase\.js\?v=\d+$/, async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: firebaseModule });
    });

    await page.route(/\/js\/utils\.js(?:\?v=\d+)?$/, async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: utilsModule });
    });

    await page.route(/\/js\/auth\.js\?v=\d+$/, async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: authModule });
    });

    await page.route(/\/js\/firebase-ai\.js(?:\?v=\d+)?$/, async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: firebaseAiModule });
    });

    await page.route(/\/js\/vendor\/firebase-app\.js$/, async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: firebaseAppModule });
    });
}

async function seedScenario(page, baseURL, scenario) {
    await page.goto(buildUrl(baseURL, '/live-tracker.html'), {
        waitUntil: 'domcontentloaded'
    });
    await page.evaluate(({ storeKey, value }) => {
        localStorage.setItem(storeKey, JSON.stringify(value));
    }, { storeKey: STORE_KEY, value: scenario });
}

async function loadTracker(page, baseURL) {
    await page.goto(buildUrl(baseURL, TRACKER_PATH), {
        waitUntil: 'domcontentloaded'
    });
    await expect(page.locator('#start-stop')).toBeEnabled();
    await expect(page.locator('#score-line')).toContainText('0 — 0');
}

async function readStore(page) {
    return page.evaluate((storeKey) => JSON.parse(localStorage.getItem(storeKey) || '{}'), STORE_KEY);
}

async function setSmokeOnline(page, online) {
    await page.evaluate((nextOnline) => {
        window.__setSmokeOnline(nextOnline);
    }, online);
}

async function readPendingQueue(page) {
    return page.evaluate((queueKey) => JSON.parse(localStorage.getItem(queueKey) || '[]'), PENDING_QUEUE_KEY);
}

async function setConfirmResponses(page, responses) {
    await page.evaluate(({ storeKey, responses: nextResponses }) => {
        const store = JSON.parse(localStorage.getItem(storeKey) || '{}');
        store.confirmResponses = nextResponses;
        localStorage.setItem(storeKey, JSON.stringify(store));
    }, { storeKey: STORE_KEY, responses });
}

test.beforeEach(async ({ page, baseURL }) => {
    const origin = new URL(baseURL).origin;
    await page.route(url => url.origin !== origin, route => route.abort());
    await installModuleMocks(page);
});

test('a warm session and delayed role change initialize the live tracker once', async ({ page, baseURL }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(({ key, snapshot, storeKey, scenario }) => {
        window.tailwind ??= {};
        sessionStorage.setItem(key, JSON.stringify(snapshot));
        localStorage.setItem(storeKey, JSON.stringify(scenario));
    }, {
        key: AUTH_SESSION_CACHE_KEY,
        snapshot: buildAuthSessionSnapshot({
            uid: 'coach-1', profile: { roles: ['coach'], coachOf: ['team-1'] }, coachOf: ['team-1']
        }),
        storeKey: STORE_KEY,
        scenario: createScenario()
    });
    // Exercise the real checkAuth callback and the production tracker entry point.
    await page.unroute(/\/js\/auth\.js\?v=\d+$/);
    await page.route(/\/js\/auth-profile-rest\.js\?v=\d+$/, (route) => route.fulfill({
        contentType: 'application/javascript',
        body: 'export function loadAuthProfileViaRest() { return window.__delayedProfile; }'
    }));
    await page.goto(buildUrl(baseURL, TRACKER_PATH), {
        waitUntil: 'domcontentloaded'
    });
    expect(errors).toEqual([]);
    await page.waitForFunction(() => typeof window.__finishProfile === 'function');
    await expect(page.locator('#start-stop')).toBeDisabled();
    const prematureStarts = await page.evaluate(() => window.__trackerStarts || 0);
    await page.evaluate(() => window.__finishProfile({
        roles: ['coach', 'parent'], coachOf: ['team-1'], parentOf: [{ teamId: 'team-2', playerId: 'p2' }]
    }));
    await expect(page.locator('#score-line')).toHaveText('0 — 0');
    expect(prematureStarts).toBe(0);
    await expect(page.locator('#start-stop')).toBeEnabled();
    await page.locator('#start-stop').click();
    await page.locator('#live-players button[data-stat="pts"][data-delta="2"]').click();
    await expect(page.locator('#score-line')).toHaveText('2 — 0');
    expect(await page.evaluate(() => window.__trackerStarts)).toBe(1);
    expect(errors).toEqual([]);
});

test.describe('basketball scoring gates on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('keeps both tabs disabled before tip-off and scoring enabled at a quarter break', async ({ page, baseURL }) => {
        await seedGateScenario(page, createGateScenario({ started: false }));
        await loadTracker(page, baseURL);
        const opponentsTab = page.locator('#opponents-tab');
        const home = scoringButtons(page, 'home');
        const away = scoringButtons(page, 'away');

        for (const buttons of [home, away]) {
            if (buttons === away) await opponentsTab.click();
            for (const button of buttons) {
                await expect(button).toBeVisible();
                await expect(button).toBeDisabled();
                await button.dispatchEvent('click');
            }
        }
        await page.locator('#live-tab').click();
        await expect(page.locator('#scoring-locked-hint')).toBeVisible();
        await expect(page.locator('#score-line')).toHaveText('0 — 0');
        await expect(page.locator('#log-mobile')).not.toContainText(/PTS|FOULS|REB/);
        const { game, liveEvents } = await readStore(page);
        expect(game).toMatchObject({ homeScore: 0, awayScore: 0 });
        expect(Object.values(liveEvents).filter(event => event.type === 'stat')).toEqual([]);

        await page.locator('#start-stop').click();
        await expect(page.locator('#scoring-locked-hint')).toBeHidden();
        await page.locator('#start-stop').click();
        await page.locator('[data-period="Q2"]').click();
        await expect(page.locator('#start-stop')).toHaveText('Start');

        for (const buttons of [home, away]) {
            if (buttons === away) await opponentsTab.click();
            for (const button of buttons) await expect(button).toBeEnabled();
            await buttons[0].click();
        }
        await expect(page.locator('#score-line')).toHaveText('2 — 2');
    });

    test('staff can score, foul and rebound on both tabs of a paused game', async ({ page, baseURL }) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await seedGateScenario(page, createGateScenario());
        await observeScoringControls(page);
        await loadTracker(page, baseURL);
        await expect(page.locator('#clock-mobile')).toHaveText('00:02');
        await expect(page.locator('#start-stop')).toHaveText('Start');
        expect((await readStore(page)).scoringGate.contextCalls).toEqual([expectedContextCall(STAFF_UID)]);

        const expectedEvents = [];
        for (const side of ['home', 'away']) {
            const isOpponent = side === 'away';
            if (isOpponent) await page.locator('#opponents-tab').click();
            for (const button of scoringButtons(page, side)) {
                await expect(button).toBeVisible();
                await expect(button).toBeEnabled();
                await button.click();
            }
            await expect(page.locator('#score-line')).toHaveText(isOpponent ? '2 — 2' : '2 — 0');
            for (const [statKey, value] of [['pts', 2], ['fouls', 1], ['reb', 1]]) {
                const prefix = isOpponent ? 'Opp Away Starter' : '#3';
                const description = `${prefix} ${statKey.toUpperCase()} +${value}`;
                await expect(page.locator('#log-mobile')).toContainText(description);
                expectedEvents.push({ playerId: isOpponent ? 'opp1' : 'p1', statKey, value, isOpponent, description });
            }
        }
        await expect(page.locator('#start-stop')).toHaveText('Start');
        await expect(page.locator('#clock-mobile')).toHaveText('00:02');
        expect(await readObservedPanels(page)).toEqual(['away', 'home']);

        const totals = { pts: 2, fouls: 1, reb: 1 };
        await expect.poll(async () => {
            const { game, aggregatedStats, liveEvents } = await readStore(page);
            return {
                homeScore: game.homeScore, awayScore: game.awayScore,
                home: aggregatedStats.p1?.stats,
                away: game.opponentStats.opp1,
                events: Object.values(liveEvents).filter(event => event.type === 'stat')
                    .map(({ playerId, statKey, value, isOpponent, description }) =>
                        ({ playerId, statKey, value, isOpponent, description }))
            };
        }).toMatchObject({ homeScore: 2, awayScore: 2, home: totals, away: totals, events: expectedEvents });
        expect(errors).toEqual([]);
    });
});

function expectedContextCall(uid) {
    return { uid, teamId: 'team-1', gameId: 'game-1', options: { includeInactive: true } };
}

for (const { label, grant, width } of [
    { label: 'explicit false grant on phone', grant: 'denied', width: 390 },
    { label: 'explicit false grant on desktop', grant: 'denied', width: 1280 },
    { label: 'public team with no grant', grant: 'absent', width: 390 },
    { label: 'rejected player read', grant: 'rejected', width: 390 }
]) {
    test(`parent cannot score a paused basketball game: ${label}`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 844 });
        const scenario = createGateScenario({ uid: PARENT_UID, grant });
        await seedGateScenario(page, scenario);
        await observeScoringControls(page);
        await observeQueuedWrites(page);

        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route(/\/(team|edit-schedule|dashboard)\.html(?:\?|$)/, route =>
            route.fulfill({ contentType: 'text/html', body: '<h1>Tracker exit</h1>' })
        );
        const exits = [];
        page.on('framenavigated', frame => {
            if (frame === page.mainFrame() && new URL(frame.url()).pathname !== '/live-tracker.html') {
                exits.push(frame.url());
            }
        });

        const rejected = grant === 'rejected';
        const destination = new URL(`/${rejected ? 'edit-schedule' : 'team'}.html#teamId=team-1`, baseURL).href;
        await page.goto(buildUrl(baseURL, TRACKER_PATH), { waitUntil: 'commit' });
        await expect(page.getByRole('heading', { name: 'Tracker exit' })).toBeVisible();
        await expect(page).toHaveURL(destination);
        expect(exits).toEqual([destination]);

        const store = await readStore(page);
        expect(store.alerts).toEqual([
            rejected ? 'Error loading game data.' : 'You do not have scorekeeping access for this game.'
        ]);
        expect(store.scoringGate.contextCalls).toEqual([expectedContextCall(PARENT_UID)]);
        expect(store.scoringGate.playerReads).toEqual(['team-1']);
        expect(await readObservedPanels(page)).toEqual([]);
        expect(store.scoringGate.writeCalls).toEqual([]);
        expect(store.batchOps ?? []).toEqual([]);
        expect(store.gameStatusUpdates).toEqual([]);
        expect(await page.evaluate(() => sessionStorage.getItem('scoring-gate:queued-write'))).toBe('false');
        expect(await readPendingQueue(page)).toEqual([]);
        expect(store.game).toEqual(scenario.game);
        expect(store.aggregatedStats).toEqual(scenario.aggregatedStats);
        expect(store.liveEvents).toEqual(scenario.liveEvents);
        expect(errors).toEqual([]);
    });
}

test('restores an older started basketball game paused at zero even without local state', async ({ page, baseURL }) => {
    const scenario = createScenario();
    scenario.game.liveStatus = 'live';
    scenario.game.liveClockPeriod = 'Q1';
    scenario.game.liveClockMs = 0;
    scenario.game.liveClockRunning = false;
    scenario.liveEvents = {
        start: { type: 'clock_start', period: 'Q1', gameClockMs: 0, createdAt: 1000 },
        pause: { type: 'clock_pause', period: 'Q1', gameClockMs: 0, createdAt: 1001 }
    };
    await seedScenario(page, baseURL, scenario);
    await loadTracker(page, baseURL);

    await expect(page.locator('#start-stop')).toHaveText('Start');
    await expect(page.locator('#scoring-locked-hint')).toBeHidden();
    const homeFoul = page.locator('#live-players button[data-stat="fouls"]');
    await homeFoul.click();
    await expect(page.locator('#log-mobile')).toContainText('FOULS +1');
});

test('does not treat the live status or pre-tip period selection as a started clock', async ({ page, baseURL }) => {
    const scenario = createScenario();
    scenario.game.liveStatus = 'live';
    scenario.game.liveClockPeriod = 'Q2';
    scenario.game.liveClockMs = 0;
    scenario.game.liveClockRunning = false;
    scenario.liveEvents = {
        period: { type: 'period_change', period: 'Q2', gameClockMs: 0, createdAt: 1000 }
    };
    await seedScenario(page, baseURL, scenario);
    await loadTracker(page, baseURL);

    await expect(page.locator('#scoring-locked-hint')).toBeVisible();
    await expect(page.locator('#live-players button[data-stat="fouls"]')).toBeDisabled();
});

test('adds a home foul through the live tracker and removes it from the log without changing score', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario({
        aggregatedStats: {
            p1: {
                playerName: 'Ava Cole',
                playerNumber: '3',
                stats: { pts: 0, reb: 0, ast: 0, fouls: 3 },
                timeMs: 0
            }
        }
    }));

    await loadTracker(page, baseURL);
    await page.locator('#start-stop').click();

    const playerFoulButton = page.locator('#live-players button[data-player="p1"][data-stat="fouls"]');
    await expect(page.locator('#live-players')).toContainText('FLS 3');

    await playerFoulButton.click();
    await expect(page.locator('#live-players')).toContainText(/FLS 4.*⚠️/);

    await playerFoulButton.click();
    await expect(page.locator('#live-players')).toContainText(/FLS 5.*FOULED OUT!/);
    await expect(page.locator('#score-line')).toContainText('0 — 0');

    const foulLog = page.locator('#log-mobile > div').filter({ hasText: '#3 FOULS +1' }).first();
    await foulLog.getByTitle('Remove event').click();

    await expect(page.locator('#live-players')).toContainText(/FLS 4.*⚠️/);
    await expect(page.locator('#live-players')).not.toContainText('FOULED OUT!');
    await expect(page.locator('#score-line')).toContainText('0 — 0');

    await expect.poll(async () => {
        const store = await readStore(page);
        return store.aggregatedStats?.p1?.stats?.fouls;
    }).toBe(4);

    await expect.poll(async () => {
        return page.evaluate((stateKey) => {
            const persisted = JSON.parse(localStorage.getItem(stateKey) || 'null');
            return persisted?.state?.stats?.p1?.fouls;
        }, LOCAL_STATE_KEY);
    }).toBe(4);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#live-players')).toContainText(/FLS 4.*⚠️/);
    await expect(page.locator('#live-players')).not.toContainText('FOULED OUT!');
    await expect(page.locator('#log-mobile > div').filter({ hasText: '#3 FOULS +1' })).toHaveCount(1);
});

test('persists offline live scoring events and drains restored queue after reconnect', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario());
    await setSmokeOnline(page, false);
    await loadTracker(page, baseURL);

    await page.locator('#start-stop').click();
    await page.locator('#live-players button[data-player="p1"][data-stat="pts"][data-delta="2"]').click();

    await expect(page.locator('#live-sync-banner')).toBeVisible();
    await expect(page.locator('#live-sync-status-label')).toContainText('Offline tracking');
    await expect(page.locator('#live-sync-pending-pill')).toContainText(/pending/);

    await expect.poll(async () => {
        const queue = await readPendingQueue(page);
        return queue.some((event) => event.playerId === 'p1' && event.statKey === 'pts' && Number(event.value) === 2 && event.liveStatsEpoch === '');
    }).toBe(true);

    const seededEvent = {
        eventId: 'live-seeded-pending-1',
        liveStatsEpoch: '',
        type: 'stat',
        playerId: 'p1',
        statKey: 'pts',
        value: 2,
        isOpponent: false,
        period: 'Q1',
        gameClockMs: 0,
        homeScore: 2,
        awayScore: 0,
        description: '#3 PTS +2',
        createdAt: Date.now()
    };

    await seedScenario(page, baseURL, createScenario());
    await setSmokeOnline(page, false);
    await page.evaluate(({ queueKey, stateKey, event }) => {
        localStorage.removeItem(stateKey);
        localStorage.setItem(queueKey, JSON.stringify([event]));
    }, { queueKey: PENDING_QUEUE_KEY, stateKey: LOCAL_STATE_KEY, event: seededEvent });

    await loadTracker(page, baseURL);

    await expect(page.locator('#live-sync-banner')).toBeVisible();
    await expect(page.locator('#live-sync-status-label')).toContainText('Offline tracking');
    await expect(page.locator('#live-sync-pending-pill')).toContainText('1 pending');

    await setSmokeOnline(page, true);

    await expect.poll(async () => {
        return await readPendingQueue(page);
    }).toEqual([]);

    await expect.poll(async () => {
        const store = await readStore(page);
        return Object.values(store.liveEvents || {}).some((event) => event.eventId === seededEvent.eventId && event.liveStatsVersion === 1 && event.liveStatsEpoch === '');
    }).toBe(true);
});

test('keeps queued live scoring uncommitted when the game resets before reconnect', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario());
    await setSmokeOnline(page, false);
    await loadTracker(page, baseURL);
    await page.locator('#start-stop').click();
    await page.locator('#live-players button[data-player="p1"][data-stat="pts"][data-delta="2"]').click();
    await expect.poll(async () => (await readPendingQueue(page)).some(event => event.playerId === 'p1' && event.liveStatsEpoch === '')).toBe(true);

    await page.evaluate((storeKey) => {
        const store = JSON.parse(localStorage.getItem(storeKey));
        store.game.liveResetEventId = 'new-authoritative-reset';
        localStorage.setItem(storeKey, JSON.stringify(store));
    }, STORE_KEY);
    await setSmokeOnline(page, true);
    await expect.poll(() => page.evaluate(() => (window.__smokeTransactionErrors || []).some(error => error.includes('Tracking reset changed')))).toBe(true);

    expect((await readPendingQueue(page)).some(event => event.playerId === 'p1' && event.liveStatsEpoch === '')).toBe(true);
    expect(Object.values((await readStore(page)).liveEvents || {}).some(event => event.playerId === 'p1')).toBe(false);
    await expect(page.locator('#live-sync-pending-pill')).toContainText('pending');
});

test('persists an opponent foul across refresh and removes it cleanly after resume', async ({ page, baseURL }) => {
    await seedScenario(page, baseURL, createScenario());
    await loadTracker(page, baseURL);
    await page.locator('#start-stop').click();
    await page.locator('#opponents-tab').click();

    const opponentName = 'Rival Guard';
    const firstOpponentCard = page.locator('#opp-cards-mobile > div').first();
    const nameInput = firstOpponentCard.locator('input[data-opp-edit="opp1"]');
    await nameInput.fill(opponentName);
    await nameInput.blur();
    await firstOpponentCard.locator('button[data-opp="opp1"][data-stat="fouls"]').click();

    await expect(firstOpponentCard).toContainText('FLS 1');
    await expect.poll(async () => {
        const store = await readStore(page);
        return store.game?.opponentStats?.opp1?.fouls;
    }).toBe(1);

    await expect.poll(async () => {
        const store = await readStore(page);
        return Object.values(store.liveEvents || {}).some((event) => event.playerId === 'opp1' && event.statKey === 'fouls' && Number(event.value) === 1);
    }).toBe(true);

    await page.evaluate((key) => localStorage.removeItem(key), LOCAL_STATE_KEY);
    await setConfirmResponses(page, [true]);
    await loadTracker(page, baseURL);

    await page.locator('#opponents-tab').click();
    const resumedOpponentCard = page.locator('#opp-cards-mobile > div').filter({ has: page.locator('input[data-opp-edit="opp1"]') }).first();
    await expect(resumedOpponentCard.locator('input[data-opp-edit="opp1"]')).toHaveValue(opponentName);
    await expect(resumedOpponentCard).toContainText('FLS 1');
    await expect(page.locator('#log-mobile')).toContainText(`Opp ${opponentName} FOULS +1`);

    const resumedOpponentLog = page.locator('#log-mobile > div').filter({ hasText: `Opp ${opponentName} FOULS +1` }).first();
    await resumedOpponentLog.getByTitle('Remove event').click();

    await expect(resumedOpponentCard).toContainText('FLS 0');
    await expect(page.locator('#log-mobile')).not.toContainText(`Opp ${opponentName} FOULS +1`);
    await expect(page.locator('#score-line')).toContainText('0 — 0');

    await expect.poll(async () => {
        const store = await readStore(page);
        return store.game?.opponentStats?.opp1?.fouls;
    }).toBe(0);

    await expect.poll(async () => {
        const store = await readStore(page);
        return Object.values(store.liveEvents || {})
            .filter((event) => event.playerId === 'opp1' && event.statKey === 'fouls')
            .map((event) => ({
                value: Number(event.value),
                description: String(event.description || '')
            }));
    }).toEqual([
        {
            value: 1,
            description: `Opp ${opponentName} FOULS +1`
        },
        {
            value: -1,
            description: `REMOVE Opp ${opponentName} FOULS +1`
        }
    ]);

    await page.evaluate((key) => localStorage.removeItem(key), LOCAL_STATE_KEY);
    await setConfirmResponses(page, [true]);
    await loadTracker(page, baseURL);
    await page.locator('#opponents-tab').click();

    const refreshedOpponentCard = page.locator('#opp-cards-mobile > div').filter({ has: page.locator('input[data-opp-edit="opp1"]') }).first();
    await expect(refreshedOpponentCard.locator('input[data-opp-edit="opp1"]')).toHaveValue(opponentName);
    await expect(refreshedOpponentCard).toContainText('FLS 0');
    await expect(page.locator('#log-mobile')).not.toContainText(`Opp ${opponentName} FOULS +1`);
});

test('queues named substitutions in either direction and removes a single swap', async ({ page, baseURL }) => {
    const defaults = createScenario();
    await seedScenario(page, baseURL, createScenario({
        game: { ...defaults.game, liveLineup: { onCourt: ['p1', 'p3'], bench: ['p2', 'p4'] } },
        players: [
            ...defaults.players,
            { id: 'p3', name: 'Pat Reed', number: '3' },
            { id: 'p4', name: 'Sam Brooks', number: '' }
        ]
    }));

    await loadTracker(page, baseURL);
    await page.locator('#sub-open').click();
    await page.getByRole('button', { name: 'Queue Multiple' }).click();

    const confirm = page.locator('#confirm-sub-mobile');
    const court = (id) => page.locator(`#sub-out-mobile [data-sub-out="${id}"]`);
    const bench = (id) => page.locator(`#sub-in-mobile [data-sub-in="${id}"]`);
    const queue = page.locator('#queue-list-mobile');

    await expect(confirm).toBeDisabled();
    await bench('p2').click();
    await expect(page.locator('#sub-hint-mobile')).toContainText('who comes out');
    await court('p1').click();
    await expect(queue).toContainText('OUT #3 Ava Cole → IN #5 Mia Diaz');
    await expect(court('p1')).toHaveCount(0);
    await expect(bench('p2')).toHaveCount(0);
    await expect(confirm).toHaveText('Make Swap (1)');
    await expect(confirm).toBeEnabled();

    await court('p3').click();
    await bench('p4').click();
    await expect(queue).toContainText(/OUT #3 Pat Reed → IN .*Sam Brooks/);
    await expect(confirm).toHaveText('Make Swap (2)');

    await queue.getByRole('button', { name: /remove swap.*Ava Cole/i }).click();
    await expect(queue).not.toContainText('Ava Cole');
    await expect(queue).toContainText('Sam Brooks');
    await expect(court('p1')).toBeVisible();
    await expect(bench('p2')).toBeVisible();
    await expect(court('p3')).toHaveCount(0);
    await expect(bench('p4')).toHaveCount(0);
    await expect(confirm).toHaveText('Make Swap (1)');

    await page.getByRole('button', { name: 'Clear All' }).click();
    await expect(confirm).toBeDisabled();
    await expect(court('p3')).toBeVisible();
    await expect(bench('p4')).toBeVisible();
});
