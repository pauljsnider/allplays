import { createRequire } from 'node:module';
import { getEditConfigAccessDecision } from '../../js/edit-config-access.js';
import { getStatConfigPresetOptions, getStatConfigPresetById } from '../../js/stat-config-presets.js';
import { normalizeStatTrackerConfig } from '../../js/stat-leaderboards.js';
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, disableNetwork, doc, getDoc, getDocFromServer, getDocs, getDocsFromServer, limit, orderBy, query, runTransaction, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { createServer } from 'node:http';
import { appSettings, configPath, createUrl, emulatorPort, freshConfigs, loopback, nativeCreate, projectId } from './stat-config-loopback.js';
import contextCore from '../../functions/delegated-team-context-core.cjs';

// Never point this harness at a real project or silently omit the rules engine.
const address = process.env.FIRESTORE_EMULATOR_HOST;
const port = emulatorPort(address);
const editorUrl = '/edit-config.html#teamId=team-1';
const staticOrigin = 'http://127.0.0.1:4177';
const gamePath = 'teams/team-1/games/game-1';
const trackerUrl = '/track-live.html#teamId=team-1&gameId=game-1';
let env;

async function privileged(callback) {
    let result;
    await env.withSecurityRulesDisabled(async context => { result = await callback(context.firestore()); });
    return result;
}
async function read(path) {
    return privileged(async (db) => (await getDoc(doc(db, path))).data() || null);
}
const callable = contextCore.createDelegatedTeamContextHandler({
    loadTeam: id => read(`teams/${id}`),
    loadUser: id => read(`users/${id}`),
    loadGame: (team, game) => read(`teams/${team}/games/${game}`),
    loadRsvp: (team, game, uid) => read(`teams/${team}/games/${game}/rsvps/${uid}`),
    makeError: (code, message) => Object.assign(new Error(message), { code })
});

test.beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId, firestore: {
        host: '127.0.0.1', port, rules: readFileSync('firestore.rules', 'utf8')
    } });
});
test.afterAll(async () => { await env?.cleanup(); });

async function seed(count = 41, { reset = false, legacy = false } = {}) {
    await env.clearFirestore();
    await privileged(async db => {
        const writes = [
            setDoc(doc(db, 'teams/team-1'), { name: 'Contract Comets', sport: 'Basketball',
                ownerId: 'owner', adminEmails: ['staff@example.com'], isPublic: true, active: true,
                teamPermissions: { scorekeeping: { mode: 'selected', memberIds: ['delegate'] } } }),
            setDoc(doc(db, gamePath), { opponent: 'Rockets', type: 'game', status: 'scheduled',
                liveStatus: 'live', visibility: 'private', shareable: false, trackingEngine: 'legacy',
                date: new Date('2026-10-01T12:00:00Z'), statTrackerConfigId: 'config-1',
                homeScore: 3, awayScore: 5, liveViewerCount: 2, liveClockMs: 60000, liveClockRunning: false,
                opponentStats: { opp1: { name: 'Opponent', number: '1', pts: 5 } } }),
            setDoc(doc(db, 'teams/team-1/statTrackerConfigs/config-1'), {
                name: 'Basketball', baseType: 'Basketball', columns: ['PTS'] }),
            setDoc(doc(db, `${gamePath}/liveChat/message-1`), { text: 'Existing chat survives startup',
                senderId: 'owner', senderName: 'Coach', createdAt: new Date('2026-10-01T12:00:00Z') })
        ];
        for (const uid of ['owner', 'staff', 'delegate', 'outsider']) {
            writes.push(setDoc(doc(db, `users/${uid}`), { isAdmin: false, email: `${uid}@example.com` }));
        }
        for (let i = 1; i <= 15; i++) {
            writes.push(setDoc(doc(db, `teams/team-1/players/p${i}`), { name: `Player ${i}`, number: String(i), active: true }));
            writes.push(setDoc(doc(db, `${gamePath}/aggregatedStats/p${i}`), {
                playerName: `Player ${i}`, playerNumber: String(i), stats: { pts: i === 1 ? 3 : 0 } }));
        }
        for (let i = 0; i < count; i++) {
            const event = { type: 'stat', description: `History ${String(i).padStart(3, '0')}`,
                playerId: 'p1', statKey: 'pts', value: 1, period: 'Q1', gameClock: '1:00',
                createdAt: new Date('2026-10-01T12:00:00Z') };
            if (reset && i === 20) event.type = 'reset';
            if (reset && i === 40) Object.assign(event, { type: 'undo', description: 'Undo: History 039' });
            writes.push(setDoc(doc(db, `${gamePath}/liveEvents/event-${String(i).padStart(3, '0')}`), event));
        }
        if (legacy) for (let i = 0; i < 8; i++) {
            writes.push(setDoc(doc(db, `${gamePath}/events/legacy-${i}`), { type: 'goal', value: 1 }));
        }
        await Promise.all(writes);
    });
}

async function boot(page, uid = 'owner', { revokeAfterPage = false, acceptConfirm = false, firstEntry = false, url = trackerUrl, profile = {}, classicUsers = {}, confirmClassic = () => acceptConfirm } = {}) {
    const user = uid ? { uid, email: `${uid}@example.com`, emailVerified: true, displayName: uid, ...classicUsers[uid], ...profile } : null;
    const editor = url === editorUrl;
    const report = url.startsWith('/game.html');
    const day = url.startsWith('/game-day.html');
    const classic = (url.startsWith('/track-live.html') && Object.keys(classicUsers).length > 0) || url.startsWith('/track.html') || url.startsWith('/track-basketball.html');
    const users = { ...classicUsers, ...(user && { [uid]: user }) };
    if (!editor) await page.addInitScript(() => {
        const add = EventTarget.prototype.addEventListener;
        EventTarget.prototype.addEventListener = function (type, callback, options) {
            if (this.id === 'startBtn' && type === 'click') {
                return add.call(this, type, function (event) {
                    window.__startCompletion = Promise.resolve(callback.call(this, event));
                    return window.__startCompletion;
                }, options);
            }
            return add.call(this, type, callback, options);
        };
    });
    const alerts = [];
    const errors = [];
    page.on('dialog', async dialog => {
        if (dialog.type() === 'beforeunload' || (dialog.type() === 'confirm' && confirmClassic(dialog.message()))) return dialog.accept();
        alerts.push(dialog.message());
        await dialog.dismiss();
    });
    page.on('pageerror', error => { errors.push(error.message); console.error('Browser fatal:', error.message); });
    page.on('console', message => {
        if (message.type() !== 'error') return;
        if (editor) errors.push('Browser console error');
        else console.error('Browser console:', message.text());
    });
    await page.exposeFunction('__contractCallable', async (name, data, sdkUid) => {
        const principal = classic ? users[sdkUid] : user;
        try {
            if (day && name === 'getPublicTeamGamesProjection') {
                return { data: { games: [{ id: 'game-1', startsAt: '2026-10-01T12:00:00Z', liveStatus: 'live' }] } };
            }
            if (classic && name === 'getPublicTeamProfile') {
                const team = await read(`teams/${data.teamId}`);
                return { data: { item: team?.isPublic ? { id: data.teamId, name: team.name, active: true } : null } };
            }
            if (classic && name === 'getPublicGameProjection') {
                const [team, game] = await Promise.all([read(`teams/${data.teamId}`), read(`teams/${data.teamId}/games/${data.gameId}`)]);
                // Emulate only the public projection of ordinary synthetic games;
                // no private fields can leak through this local callable fixture.
                if (!team?.isPublic || !game || game.visibility === 'private') {
                    return { error: { code: 'functions/not-found', message: 'Public game not found.' } };
                }
                return { data: { item: { id: data.gameId, status: game.status, opponent: game.opponent,
                    teamScore: game.homeScore, opponentScore: game.awayScore, isHome: true } } };
            }
            if (editor && name === 'getPublicTeamProfile') return { data: { item: { id: 'team-1', name: 'Contract Comets', active: true } } };
            if (name !== 'getDelegatedTeamContext') throw Object.assign(new Error('Unsupported callable'), { code: 'permission-denied' });
            return { data: await callable(data, { auth: principal ? { uid: principal.uid, token: { email: principal.email, email_verified: principal.emailVerified } } : null }) };
        } catch (error) { return { error: { code: `functions/${error.code}`, message: error.message } }; }
    });
    if (!editor) await page.exposeFunction('__afterLivePage', async () => {
        if (revokeAfterPage) await privileged(db => updateDoc(doc(db, 'teams/team-1'), {
            ownerId: 'another-owner', adminEmails: [], 'teamPermissions.scorekeeping.memberIds': []
        }));
    });
    // The actual page, db.js and vendored SDK run unchanged. Only environment,
    // identity, callable transport and unrelated chrome are adapted for local QA.
    await page.context().routeWebSocket('**/*', socket => socket.close());
    await page.context().route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === 'http://' + address) return route.continue();
        if (url.origin !== staticOrigin) {
            if (url.origin === 'https://www.googletagmanager.com') return route.fulfill({ contentType: 'text/javascript', body: '' });
            if (url.hostname === 'cdn.tailwindcss.com') return route.fulfill({ contentType: 'text/javascript', body: 'window.tailwind = {};' });
            return route.abort();
        }
        if (url.pathname === '/js/vendor/firebase-firestore.js' && !url.search && !classic && !day && !report && !editor) {
            return route.fulfill({ contentType: 'text/javascript', body: `
                import * as sdk from '/js/vendor/firebase-firestore.js?real';
                export * from '/js/vendor/firebase-firestore.js?real';
                export async function getDocsFromServer(q) {
                    const snapshot = await sdk.getDocsFromServer(q);
                    if (q._query.path.canonicalString().endsWith('/liveEvents')) {
                        window.__livePages.push(snapshot.docs.map(d => d.id));
                        if (window.__livePages.length === 1) await window.__afterLivePage();
                        if (window.__livePages.length === window.holdPage) {
                            await new Promise((resolve, reject) => {
                                window.releasePage = fail => fail ? reject(Error('Interrupted page')) : resolve();
                            });
                        }
                    }
                    return snapshot;
                }
            ` });
        }
        if (classic && url.pathname === '/js/vendor/firebase-firestore.js' && !url.search) {
            return route.fulfill({ contentType: 'text/javascript', body: `
                import * as sdk from '/js/vendor/firebase-firestore.js?real';
                export * from '/js/vendor/firebase-firestore.js?real';
                export const getDocFromServer = ref => window.__classicPrincipal.capture(ref.path, () => sdk.getDocFromServer(ref));
                export const getDocsFromServer = ref => window.__classicPrincipal.capture(ref.path, () => sdk.getDocsFromServer(ref));
                export const getCountFromServer = ref => window.__classicPrincipal.capture('count:' + ref.path, () => sdk.getCountFromServer(ref));
            ` });
        }
        if (classic && url.pathname === '/js/firebase.js') return route.fulfill({ contentType: 'text/javascript', body: `
            import { initializeApp } from '/js/vendor/firebase-app.js';
            import * as sdk from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-storage.js';
            const users = ${JSON.stringify(users)};
            const harness = window.__classicPrincipal ??= {
                auth: { currentUser: ${JSON.stringify(user)} },
                clients: new Map(), raw: [], enriched: [], bindings: [],
                reads: [], hold: null, settled: null
            };
            function client(user) {
                const key = user?.uid ?? 'signed-out';
                if (!harness.clients.has(key)) {
                    const app = initializeApp({ projectId: '${projectId}', apiKey: 'demo-only', appId: 'demo-only' }, key);
                    const firestore = sdk.getFirestore(app);
                    sdk.connectFirestoreEmulator(firestore, '127.0.0.1', ${port}, user ? {
                        mockUserToken: { sub: key, email: user.email, email_verified: user.emailVerified }
                    } : {});
                    harness.clients.set(key, firestore);
                }
                return harness.clients.get(key);
            }
            export const auth = harness.auth;
            export let db = client(auth.currentUser);
            harness.bindings.push(next => { db = next; });
            export const onAuthStateChanged = (_, fn) => { harness.raw.push(fn); fn(auth.currentUser); };
            window.__classicSwitch = key => {
                auth.currentUser = users[key] ?? null;
                const next = client(auth.currentUser);
                for (const update of harness.bindings) update(next);
                for (const fn of harness.raw) fn(auth.currentUser);
                for (const fn of harness.enriched) fn(auth.currentUser);
            };
            window.__classicRepeat = () => harness.enriched.forEach(fn => fn({ ...auth.currentUser }));
            const identify = ref => ref.path ?? ref._query?.path.canonicalString();
            async function capture(path, read) {
                const call = { path, uid: auth.currentUser?.uid };
                harness.reads.push(call);
                const gate = harness.hold?.path === path ? harness.hold : null;
                if (gate) harness.hold = null;
                const result = await read();
                if (gate) {
                    await new Promise((resolve, reject) => { harness.settled = { resolve, reject, call }; });
                    harness.settled = null;
                }
                return result;
            }
            harness.capture = capture;
            export const getDoc = ref => capture(identify(ref), () => sdk.getDoc(ref));
            export const getDocs = ref => capture(identify(ref), () => sdk.getDocs(ref));
            export const runTransaction = (database, callback, ...options) => sdk.runTransaction(database, tx => callback({
                get: ref => capture('transaction:' + ref.path, () => tx.get(ref)),
                set: (...args) => tx.set(...args),
                update: (...args) => tx.update(...args),
                delete: (...args) => tx.delete(...args)
            }), ...options);
            export const storage = null;
            export const functions = {};
            export const httpsCallable = (_, name) => async data => {
                const uid = auth.currentUser?.uid;
                const result = await capture(name, () => window.__contractCallable(name, data, uid));
                if (result.error) throw Object.assign(new Error(result.error.message), result.error);
                return result;
            };
        ` });
        if (classic && url.pathname === '/js/auth.js') return route.fulfill({ contentType: 'text/javascript', body: `
            import { auth } from '/js/firebase.js';
            export function checkAuth(fn) { window.__classicPrincipal.enriched.push(fn); fn(auth.currentUser); }
        ` });
        if (classic && ['/game.html', '/edit-schedule.html', '/team.html', '/dashboard.html'].includes(url.pathname)) {
            return route.fulfill({ body: 'Local tracker destination' });
        }
        if (classic && url.pathname === '/js/firebase-ai.js') return route.fulfill({ contentType: 'text/javascript', body: 'export const getAI = null, getGenerativeModel = null, GoogleAIBackend = null;' });
        if (url.pathname === '/js/firebase.js') return route.fulfill({ contentType: 'text/javascript', body: `
            import { initializeApp } from '/js/vendor/firebase-app.js';
            import { getFirestore, connectFirestoreEmulator, getDocs as sdkGetDocs } from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-storage.js';
            const app = initializeApp({ projectId: '${projectId}', apiKey: 'demo-only', appId: 'demo-only' });
            export const db = getFirestore(app);
            connectFirestoreEmulator(db, '127.0.0.1', ${port}, ${user ? JSON.stringify({ mockUserToken: { sub: uid, email: user.email, email_verified: user.emailVerified } }) : '{}'});
            export const auth = { currentUser: ${JSON.stringify(user)} };
            export const onAuthStateChanged = (instance, callback) => {
                const observers = window.rawObservers ??= new Set();
                observers.add(callback);
                callback(instance.currentUser);
                return () => observers.delete(callback);
            };
            ${day ? `
            import * as sdk from '/js/vendor/firebase-firestore.js';
            window.network = online => online ? sdk.enableNetwork(db) : sdk.disableNetwork(db);
            window.switchRaw = user => {
                auth.currentUser = user;
                for (const observe of window.rawObservers) observe(user);
            };
            window.callbacks = 0;
            export function runTransaction(db, callback, options) {
                return sdk.runTransaction(db, tx => {
                    window.callbacks++;
                    return callback(tx);
                }, options);
            }
            export async function addDoc(ref, value) {
                if (window.pauseEvent && ref.path.endsWith('/liveEvents')) {
                    window.pauseEvent = false;
                    await sdk.disableNetwork(db);
                }
                return sdk.addDoc(ref, value);
            }` : ''}
            ${report ? `
            import { onSnapshot as sdkOnSnapshot } from '/js/vendor/firebase-firestore.js';
            window.reportObserverCounts = { attached: 0, detached: 0 };
            window.pendingReportActionCounts = [];
            export function onSnapshot(ref, ...args) {
                const isReportGame = ref.path.includes('/games/');
                if (isReportGame) window.reportObserverCounts.attached++;
                if (isReportGame && args[0]?.includeMetadataChanges) {
                    const handleSnapshot = args[1];
                    args[1] = snapshot => {
                        handleSnapshot(snapshot);
                        if (snapshot.metadata.hasPendingWrites) {
                            window.pendingReportActionCounts.push(
                                document.querySelectorAll('#report-live-actions a').length);
                        }
                    };
                }
                const stop = sdkOnSnapshot(ref, ...args);
                return () => {
                    if (isReportGame) window.reportObserverCounts.detached++;
                    stop();
                };
            }` : ''}
            export const storage = null;
            export const functions = {};
            export const httpsCallable = (_, name) => async data => {
                const result = await window.__contractCallable(name, data);
                if (result.error) throw Object.assign(new Error(result.error.message), result.error);
                return result;
            };
            ${editor ? `
            import * as sdk from '/js/vendor/firebase-firestore.js';
            window.network = online => online ? sdk.enableNetwork(db) : sdk.disableNetwork(db);
            window.saves = 0;
            export function addDoc(...args) { window.saves++; return sdk.addDoc(...args); }
            export function updateDoc(...args) { window.saves++; return sdk.updateDoc(...args); }
            export async function getDocs(q) {
                if (window.failRead && --window.failRead === 0) throw Error('Interrupted list');
                return sdkGetDocs(q);
            }` : `window.__livePages = [];
            export async function getDocs(q) {
                const snapshot = await sdkGetDocs(q);
                if (snapshot.docs[0]?.ref.path.includes('/liveEvents/')) {
                    window.__livePages.push(snapshot.docs.map(d => d.id));
                    if (window.__livePages.length === 1) await window.__afterLivePage();
                }
                return snapshot;
            }`}
        ` });
        if (url.pathname === '/js/auth.js') return route.fulfill({ contentType: 'text/javascript', body: `export function checkAuth(callback) { window.hydrate = callback; callback(${JSON.stringify(user)}); }` });
        if (url.pathname === '/js/firebase-images.js') return route.fulfill({ contentType: 'text/javascript', body: 'export const imageStorage = null; export async function ensureImageAuth() {} export async function requireImageAuth() {}' });
        if (url.pathname === '/js/telemetry.js') return route.fulfill({ contentType: 'text/javascript', body: '' });
        if (!classic && url.pathname === '/js/utils.js') return route.fulfill({ contentType: 'text/javascript', body: `
            export function renderHeader() {} export function renderFooter() {}
            export function getUrlParams() { return Object.fromEntries([...new URLSearchParams(location.search), ...new URLSearchParams(location.hash.slice(1))]); }
            export function escapeHtml(value) { const e = document.createElement('span'); e.textContent = String(value ?? ''); return e.innerHTML; }
            export function formatTime() {} export function formatDate() { return 'October 1'; }
            export function formatShortDate() { return 'Oct 1'; }
            export async function shareOrCopy() { return { status: 'copied' }; }
            export function resolveZip() { throw new Error('ZIP export is outside this contract'); }
        ` });
        if (editor && ['/dashboard.html', '/index.html', '/parent-dashboard.html', '/team.html'].includes(url.pathname)) return route.fulfill({ body: 'Local exit' });
        if (url.pathname === '/app/') return route.fulfill({ body: 'Local authentication destination' });
        return route.continue();
    });
    if (firstEntry) {
        // Playwright's goto normally leaves about:blank behind the tracker.
        const target = new URL(url, staticOrigin).href;
        await Promise.all([page.waitForURL(target), page.evaluate(href => location.replace(href), target)]);
    } else {
        await page.goto(url);
    }
    return { alerts, errors };
}

async function assertReady(page, diagnostics) {
    await expect(page.locator('#statsTableBody tr')).toHaveCount(15);
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('5');
    await expect(page.locator('#chat-messages')).toContainText('Existing chat survives startup');
    await expect(page.locator('#chat-viewer-count')).toContainText('2');
    expect(diagnostics.alerts).toEqual([]);
    expect(diagnostics.errors).toEqual([]);
}

for (const count of [0, 20, 21, 40, 41]) {
    test(`Classic boots with ${count} tied events and preserves all history`, async ({ page }) => {
        await seed(count);
        const diagnostics = await boot(page);
        await assertReady(page, diagnostics);
        await expect(page.locator('#gameLog .undo-log-btn')).toHaveCount(count);
        const pages = await page.evaluate(() => window.__livePages);
        const length = Math.floor(count / 20) + 1;
        expect(pages).toHaveLength(length * 2);
        for (const scan of [pages.slice(0, length), pages.slice(length)]) {
            const ids = scan.flat();
            expect(ids).toHaveLength(count);
            expect(new Set(ids).size).toBe(count);
            expect(ids).toEqual(Array.from({ length: count }, (_, i) => 'event-' + String(i).padStart(3, '0')));
        }
        expect(await page.evaluate(() => window.__livePages.every(rows => rows.length <= 20))).toBe(true);
    });
}

for (const uid of ['owner', 'staff', 'delegate']) {
    test(`${uid} can resume, score, persist and reload through real rules`, async ({ page }) => {
        await seed(41, { reset: true });
        const diagnostics = await boot(page, uid);
        await assertReady(page, diagnostics);
        await expect(page.locator('#gameLog .undo-log-btn')).toHaveCount(18);
        await expect(page.locator('#gameLog')).toContainText('History 021');
        await expect(page.locator('#gameLog')).not.toContainText('History 039');
        await expect(page.locator('#gameLog')).not.toContainText('History 019');
        await page.locator(`[onclick="incrementStat('p1', 'pts', 1, false)"]`).click();
        await expect.poll(async () => (await read(gamePath)).homeScore).toBe(4);
        await expect.poll(async () => (await read(`${gamePath}/aggregatedStats/p1`)).stats.pts).toBe(4);
        await page.reload();
        await expect(page.locator('#statsTableBody tr')).toHaveCount(15);
        await expect(page.locator('#home-score')).toHaveText('4');
        await expect(page.locator('#chat-messages')).toContainText('Existing chat survives startup');
        await expect(page.locator('#gameLog .undo-log-btn')).toHaveCount(19);
        await page.locator('#gameLog .undo-log-btn').first().click();
        await expect.poll(async () => (await read(gamePath)).homeScore).toBe(3);
        await expect.poll(async () => (await read(`${gamePath}/aggregatedStats/p1`)).stats.pts).toBe(3);
        await page.reload();
        await expect(page.locator('#home-score')).toHaveText('3');
        await expect(page.locator('#gameLog')).not.toContainText('#1 Player 1 +1 PTS');
        expect(diagnostics.alerts).toEqual([]);
        expect(diagnostics.errors).toEqual([]);
    });
}

test('real rules reject unbounded/oversized queries even for owner, and private reads/writes for outsiders', async () => {
    await seed();
    const owner = env.authenticatedContext('owner', { email: 'owner@example.com', email_verified: true }).firestore();
    const events = collection(owner, `${gamePath}/liveEvents`);
    await assertFails(getDocs(query(events, orderBy('createdAt', 'asc'))));
    await assertFails(getDocs(query(events, orderBy('createdAt', 'asc'), limit(21))));
    for (const db of [env.unauthenticatedContext().firestore(), env.authenticatedContext('outsider', { email: 'outsider@example.com', email_verified: true }).firestore()]) {
        await assertFails(getDocs(query(collection(db, `${gamePath}/liveEvents`), limit(20))));
        await assertFails(updateDoc(doc(db, gamePath), { homeScore: 999 }));
    }
});

test('signed-out Classic redirects to auth', async ({ page }) => {
    await seed();
    await boot(page, null);
    await expect(page).toHaveURL(/\/app\/#\/auth$/);
});

test('outsider cannot initialize private game scoring', async ({ page }) => {
    await seed();
    const diagnostics = await boot(page, 'outsider');
    await expect.poll(() => diagnostics.alerts.length).toBeGreaterThan(0);
    await expect(page.locator('#statsTableBody tr')).toHaveCount(0);
    expect((await read(gamePath)).homeScore).toBe(3);
});

test('revocation between pages fails closed without partial history or score changes', async ({ page }) => {
    await seed();
    const diagnostics = await boot(page, 'delegate', { revokeAfterPage: true });
    await expect.poll(() => diagnostics.alerts).toContain('Error loading game data.');
    await expect(page.locator('#gameLog .undo-log-btn')).toHaveCount(0);
    await expect(page.locator('#statsTableBody tr')).toHaveCount(0);
    expect((await read(gamePath)).homeScore).toBe(3);
});

test('legacy report events are not invented as live history', async ({ page }) => {
    await seed(0, { legacy: true });
    await assertReady(page, await boot(page));
    await expect(page.locator('#gameLog')).toContainText('Game log will appear here');
    expect(await read(`${gamePath}/events/legacy-7`)).toEqual({ type: 'goal', value: 1 });
});

// Existing zero-score records require confirmation before resuming.
for (const uid of ['owner', 'staff']) {
test(`${uid} Resume preserves existing zero-score tracked data and starts timer`, async ({ page }) => {
    await seed(0);
    await privileged(async db => {
        await updateDoc(doc(db, gamePath), { homeScore: 0, awayScore: 0, liveClockMs: 0 });
        await updateDoc(doc(db, `${gamePath}/aggregatedStats/p1`), { 'stats.pts': 0 });
    });
    const diagnostics = await boot(page, uid, { acceptConfirm: true });
    await expect(page.locator('#statsTableBody tr')).toHaveCount(15);
    await page.locator('#startBtn').click();
    await expect(page.locator('#startBtn')).toBeDisabled();
    await expect.poll(async () => (await read(gamePath)).liveClockRunning).toBe(true);
    expect((await read(`${gamePath}/aggregatedStats/p1`)).stats.pts).toBe(0);
    expect(diagnostics.errors).toEqual([]);
});
}

for (const uid of ['owner', 'staff', 'delegate']) {
    // Runs the exact page-owned read expression against the real browser SDK and
    // rules. AI extraction/upload/replacement writes are intentionally separate.
    test(`${uid} stat-sheet existing-live-history preflight uses an allowed query`, async ({ page }) => {
        await seed(41);
        await assertReady(page, await boot(page, uid));
        const source = readFileSync('track-statsheet.html', 'utf8');
        const expression = source.match(/const liveEventsSnap = (await getDocs\([^;]+\));/)[1];
        const count = await page.evaluate(async expression => {
            const sdk = await import('/js/firebase.js?v=4433200');
            const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
            return new AsyncFunction('db', 'getDocs', 'collection', 'query', 'limit', 'currentTeamId', 'currentGameId',
                `return (${expression}).size;`)(sdk.db, sdk.getDocs, sdk.collection, sdk.query, sdk.limit, 'team-1', 'game-1');
        }, expression);
        expect(count).toBe(1);
    });
}


async function persistedGameSnapshot() {
    return privileged(async db => ({
        game: (await getDoc(doc(db, gamePath))).data(),
        collections: await Promise.all(['aggregatedStats', 'events', 'liveEvents'].map(async name => {
            const snapshot = await getDocs(collection(db, `${gamePath}/${name}`));
            return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
        }))
    }));
}

for (const uid of ['owner', 'staff', 'delegate']) {
    test(`${uid} Cancel at existing-data preflight leaves all state unchanged`, async ({ page }) => {
        await seed(0, { legacy: true });
        await privileged(async db => {
            await updateDoc(doc(db, gamePath), { homeScore: 0, awayScore: 0, liveClockMs: 0 });
            await updateDoc(doc(db, `${gamePath}/aggregatedStats/p1`), { 'stats.pts': 0, 'stats.fouls': 2 });
        });
        const diagnostics = await boot(page, uid); // Dismiss the confirmation = Cancel.
        await expect(page.locator('#statsTableBody tr')).toHaveCount(15);
        const before = await persistedGameSnapshot();
        const logBefore = await page.locator('#gameLog').innerHTML();
        const rosterBefore = await page.locator('#statsTableBody').innerHTML();
        await page.locator('#startBtn').click();
        await page.evaluate(async () => await window.__startCompletion);
        expect.soft(await persistedGameSnapshot()).toEqual(before);
        await expect.soft(page.locator('#startBtn')).toBeEnabled();
        expect.soft(await page.locator('#gameLog').innerHTML()).toBe(logBefore);
        expect.soft(await page.locator('#statsTableBody').innerHTML()).toBe(rosterBefore);
        await expect(page.locator('#home-score')).toHaveText('0');
        expect(diagnostics.alerts).toEqual(['This game already has tracked data. Continue where you left off?\n\nCancel leaves existing data unchanged.']);
        expect(diagnostics.errors).toEqual([]);
    });
}


for (const uid of ['owner', 'staff']) {
    test(`${uid} genuinely empty game starts without a confirmation and persists clock`, async ({ page }) => {
        await seed(0);
        await privileged(async db => {
            for (const name of ['events', 'aggregatedStats', 'liveEvents']) {
                const snapshot = await getDocs(collection(db, `${gamePath}/${name}`));
                await Promise.all(snapshot.docs.map(item => deleteDoc(item.ref)));
            }
            await updateDoc(doc(db, gamePath), { homeScore: 0, awayScore: 0, liveClockMs: 0,
                liveClockRunning: false, opponentStats: {}, liveHasData: false, liveStatus: 'scheduled' });
        });
        const before = await persistedGameSnapshot();
        expect(before.collections).toEqual([[], [], []]);
        const diagnostics = await boot(page, uid);
        await expect(page.locator('#statsTableBody tr')).toHaveCount(15);
        await page.locator('#startBtn').click();
        await page.evaluate(async () => await window.__startCompletion);
        await expect(page.locator('#startBtn')).toBeDisabled();
        await expect.poll(async () => (await read(gamePath)).liveClockRunning).toBe(true);
        await expect.poll(async () => (await read(gamePath)).liveStatus).toBe('live');
        expect(diagnostics.alerts).toEqual([]);
        expect(diagnostics.errors).toEqual([]);
    });
}

const input = JSON.parse(readFileSync('tests/fixtures/player-stat-visibility.json', 'utf8')).create.config;
const control = { name: 'Original', columns: ['REB'], baseType: 'Basketball' };
const readConfigs = () => privileged(freshConfigs);

async function seedEditor() {
    await env.clearFirestore();
    await privileged(async db => {
        await setDoc(doc(db, 'teams/team-1'), { ownerId: 'owner', name: 'Contract Comets', active: true });
        await setDoc(doc(db, 'users/owner'), { isAdmin: false });
        await setDoc(doc(db, configPath, 'original'), control);
    });
    expect(await readConfigs()).toEqual({ original: control });
}

async function verifyCreate(id, start, readBack = readConfigs) {
    expect(id).toMatch(/^[A-Za-z0-9]{20}$/);
    const records = await readBack();
    const createdAt = records[id].createdAt;
    expect(createdAt).toBeInstanceOf(Timestamp);
    expect(createdAt.toMillis()).toBeGreaterThanOrEqual(start);
    expect(createdAt.toMillis()).toBeLessThanOrEqual(Date.now());
    expect(records).toEqual({ original: control, [id]: {
        name: 'Contract Points', baseType: 'Custom', columns: ['PTS'], createdAt,
        statDefinitions: [{ id: 'pts', label: 'PTS', acronym: 'PTS', scope: 'player', visibility: 'public',
            type: 'base', formula: null, group: 'General', format: 'number', precision: 0, rankingOrder: 'desc', topStat: false }]
    } });
}

test.describe('settings editor', () => {
    test.use({ serviceWorkers: 'block', timezoneId: 'Pacific/Auckland' });
    test.beforeEach(seedEditor);

    test('signed out exits without initializing the editor', async ({ page }) => {
        const diagnostics = await boot(page, null, { url: editorUrl });
        await expect(page).toHaveURL(staticOrigin + '/app/#/auth');
        await expect(page.locator('body')).toHaveText('Local authentication destination');
        expect(diagnostics).toEqual({ alerts: [], errors: [] });
        expect(await readConfigs()).toEqual({ original: control });
    });

    test('a failed module load cannot establish readiness', async ({ page }) => {
        await page.route('**/js/db.js?*', route => route.abort());
        const { errors } = await boot(page, 'owner', { url: editorUrl });
        await expect.poll(() => errors).toContain('Browser console error');
        await expect(page.locator('#team-name-display')).toBeEmpty();
        await expect(page.locator('#config-list h3')).toHaveCount(0);
        expect(await readConfigs()).toEqual({ original: control });
    });

    for (const width of [390, 1280]) test(`owner creates once at width ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        const diagnostics = await boot(page, 'owner', { url: editorUrl });
        await expect(page.locator('#team-name-display')).toHaveText('Contract Comets');
        await expect(page.locator('#config-list h3')).toHaveText(control.name);
        await expect(page.locator('#import-config-select option[value="team-1::original"]')).toContainText(control.name);
        await page.fill('#configName', input.name);
        await page.selectOption('#baseType', input.baseType);
        await page.fill('#columns', input.columns.join(','));
        await page.fill('#advancedStatDefinitions', 'PTS|precision=0');
        const start = Date.now();
        await page.click('#save-config-btn');
        const edit = page.locator('#config-list > div').filter({ has: page.getByRole('heading', { name: input.name, exact: true }) }).locator('.edit-btn');
        await expect(edit).toBeVisible();
        await expect(page.locator('#configName')).toHaveValue('');
        const id = await edit.getAttribute('data-id');
        const imported = page.locator(`#import-config-select option[value="team-1::${id}"]`);
        await expect(imported).toContainText(input.name);
        await verifyCreate(id, start);
        await page.reload();
        await expect(edit).toHaveAttribute('data-id', id);
        await expect(imported).toContainText(input.name);
        await expect(page).toHaveURL(staticOrigin + editorUrl);
        expect(diagnostics).toEqual({ alerts: [], errors: [] });
    });
    const teamPath = 'teams/team-1';
    const target = configPath + '/target';
    const base = { name: 'Seed', baseType: 'Basketball', columns: ['PTS', 'Score'], scoringColumn: 'Score',
        statDefinitions: [
            { id: 'rate_1', label: 'Rate', acronym: 'R', visibility: 'private', formula: 'Score/2', precision: 0 },
            { id: 'effort', label: 'Rate', acronym: 'E', visibility: 'private' },
            { id: 'total', label: 'Total', scope: 'team' }
        ] };
    const changeTeam = patch => privileged(db => updateDoc(doc(db, teamPath), patch));
    const saves = page => page.evaluate(() => window.saves);
    const editSeed = page => page.locator('.edit-btn[data-id="target"]');
    const empty = { alerts: [], errors: [] };

    const asymmetric = {
        name: 'Training', baseType: 'Basketball', columns: ['PTS', 'Rate_2', 'Load_1'],
        statDefinitions: [
            { id: 'pts', label: 'PTS', topStat: true },
            { id: 'Rate_2', label: 'New Rate', acronym: 'NR', visibility: 'private', formula: 'PTS/3',
                group: 'Attack', precision: 0, format: 'percentage', rankingOrder: 'asc' },
            { id: 'Load_1', label: 'Training Load', acronym: 'TL', visibility: 'private' },
            { id: 'total', label: 'Total', scope: 'team' }
        ]
    };
    const owner = { uid: 'owner' };
    function browserApp(page) {
        const bind = method => (...args) => page.evaluate(async ({ method, args }) => {
            const loaded = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/js/db.js');
            if (!loaded || new URL(loaded.name).origin !== location.origin) throw Error('Missing local SDK binding');
            const db = await import(loaded.name);
            return db[method](...args);
        }, { method, args });
        const getDocs = async path => {
            const { metadata, rows } = await page.evaluate(async path => {
                const loaded = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/js/firebase.js');
                if (!loaded || new URL(loaded.name).origin !== location.origin) throw Error('Missing local SDK binding');
                const sdk = await import(loaded.name);
                const snapshot = await sdk.getDocs(sdk.query(sdk.collection(sdk.db, path)));
                const { fromCache, hasPendingWrites } = snapshot.metadata;
                return { metadata: { fromCache, hasPendingWrites }, rows: snapshot.docs.map(d => [d.id, d.data()]) };
            }, path);
            return { metadata, docs: rows.map(([id, data]) => ({ id, data: () => data })) };
        };
        return appSettings({ createConfig: bind('createConfig'), updateConfig: bind('updateConfig'), getConfigs: bind('getConfigs'), getDocs });
    }

    for (const classicFirst of [true, false]) test('two-client repeat save: ' + (classicFirst ? 'Classic first' : 'app first'), async ({ page }) => {
        const source = 'teams/other/statTrackerConfigs/source';
        await privileged(async db => {
            await setDoc(doc(db, 'teams/other'), { ownerId: 'owner', name: 'Other', active: true });
            await setDoc(doc(db, source), asymmetric);
        });
        const diagnostics = await boot(page, 'owner', { url: editorUrl });
        await expect(page.locator('#import-config-select')).toContainText('Training');
        const app = browserApp(page);
        const normalized = normalizeStatTrackerConfig(asymmetric);
        let id;
        if (classicFirst) {
            await page.selectOption('#import-config-select', 'other::source');
            await page.click('#load-import-config-btn');
            await page.click('#save-config-btn');
            await expect(page.locator('#configName')).toHaveValue('');
            id = Object.keys(await readConfigs()).find(key => key !== 'original');
        } else {
            id = await app.create('team-1', owner, app.payload(app.draft(asymmetric)));
        }
        const first = await readConfigs();
        const createdAt = first[id].createdAt;
        expect(createdAt).toBeInstanceOf(Timestamp);
        expect(first).toEqual({ original: control, [id]: { ...normalized, createdAt, ...(classicFirst && { scoringColumn: 'PTS' }) } });
        await page.reload();
        const edit = page.locator('.edit-btn[data-id="' + id + '"]');
        await expect(edit).toBeVisible();
        const columns = asymmetric.columns.slice().reverse();
        const name = 'Reordered';
        if (classicFirst) {
            const draft = app.draft((await app.read()).find(config => config.id === id));
            draft.columns.reverse();
            draft.name = name;
            await app.update('team-1', id, owner, app.payload(draft));
        } else {
            await edit.click();
            await page.fill('#columns', columns.join(', '));
            await page.fill('#configName', name);
            await page.click('#save-config-btn');
            await expect(page.locator('#configName')).toHaveValue('');
        }
        const expected = normalizeStatTrackerConfig({ ...asymmetric, name, columns });
        const stored = { ...expected, createdAt, updatedAt: expect.any(Timestamp), scoringColumn: 'PTS' };
        expect(await readConfigs()).toEqual({ original: control, [id]: stored });
        await page.reload();
        await edit.click();
        await expect(page.locator('#configName')).toHaveValue(name);
        const reopened = (await app.read()).find(config => config.id === id);
        expect(normalizeStatTrackerConfig(app.payload(app.draft(reopened)))).toEqual(expected);
        await page.click('#save-config-btn');
        await expect(page.locator('#configName')).toHaveValue('');
        expect(await readConfigs()).toEqual({ original: control, [id]: stored });
        expect(await read(source)).toEqual(asymmetric);
        expect(diagnostics).toEqual(empty);
    });

    test('app presets and older settings reopen in Classic and app', async ({ page }) => {
        test.setTimeout(90000);
        const diagnostics = await boot(page, 'owner', { url: editorUrl });
        await expect(page.locator('#import-config-select')).toContainText('Original');
        const app = browserApp(page);
        const expected = { original: control };
        for (const { id } of getStatConfigPresetOptions()) {
            const draft = app.preset(id);
            const config = getStatConfigPresetById(id);
            if (!config.columns.length) {
                config.columns.push('PTS');
                draft.columns.push(...app.draft(config).columns);
            }
            const key = await app.create('team-1', owner, app.payload(draft));
            expected[key] = { ...normalizeStatTrackerConfig(config), createdAt: expect.any(Timestamp) };
            expect(await readConfigs()).toEqual(expected);
        }
        await page.reload();
        for (const [key, config] of Object.entries(expected)) {
            await page.locator('.edit-btn[data-id="' + key + '"]').click();
            await page.press('#configName', 'Enter');
            await expect(page.locator('#configName')).toHaveValue('');
            const next = normalizeStatTrackerConfig(config);
            expected[key] = { ...next, updatedAt: expect.any(Timestamp), ...(config.baseType === 'Basketball' && key !== 'original' && { scoringColumn: 'PTS' }) };
            expect(await readConfigs()).toEqual(expected);
            const draft = app.draft((await app.read()).find(row => row.id === key));
            const payload = app.payload(draft);
            expect(normalizeStatTrackerConfig(payload)).toEqual({ name: next.name, baseType: next.baseType,
                columns: next.columns, statDefinitions: next.statDefinitions });
            await app.update('team-1', key, owner, payload);
            expect(await readConfigs()).toEqual(expected);
        }
        expect(diagnostics).toEqual(empty);
    });

    test('acknowledgement reads use the full server inventory and document keys', async ({ page }) => {
        const diagnostics = await boot(page, 'owner', { url: editorUrl });
        await expect(page.locator('#import-config-select')).toContainText('Original');
        const app = browserApp(page);
        const id = await app.create('team-1', owner, app.payload(app.draft(asymmetric)));
        const sparse = { id, configId: id, columns: ['PTS'] };
        await privileged(db => setDoc(doc(db, configPath, 'sparse'), sparse));
        const docs = await readConfigs();
        const rows = await app.read(id);
        expect(rows.map(row => row.id).sort()).toEqual(Object.keys(docs).sort());
        expect(rows.find(row => row.id === 'sparse').name).toBe('Custom config');
        expect(rows.find(row => row.id === id).statDefinitions).toEqual(docs[id].statDefinitions);
        await privileged(db => deleteDoc(doc(db, configPath, id)));
        await expect(app.read(id)).rejects.toThrow('Unable to refresh');
        expect(await readConfigs()).toEqual({ original: control, sparse });
        expect(diagnostics).toEqual(empty);
    });

    test('app transport keeps one snapshot through delayed fallback and paged readback', async () => {
        const bridge = loopback(address);
        const data = normalizeStatTrackerConfig(asymmetric);
        const pagePeers = Array.from({ length: 100 }, (_, index) => 'peer-' + index);
        await privileged(async db => {
            await setDoc(doc(db, configPath, 'A B'), base);
            await Promise.all(pagePeers.map(id => setDoc(doc(db, configPath, id), { id: 'other', columns: ['PTS'] })));
        });
        const before = await readConfigs();
        expect(Object.keys(before)).toHaveLength(102);
        for (const update of [false, true]) {
            const reached = Promise.withResolvers();
            const resume = Promise.withResolvers();
            let attempts = 0;
            const stopped = async () => {
                attempts++;
                reached.resolve();
                await resume.promise;
                throw Error('SDK stopped before dispatch');
            };
            const app = appSettings({ bridge, createConfig: stopped, updateConfig: stopped });
            const input = app.payload(app.draft(asymmetric));
            const pending = update ? app.update('team-1', 'A B', owner, input) : app.create('team-1', owner, input);
            await Promise.race([reached.promise, pending]);
            input.columns[0] = 'Late';
            input.statDefinitions[1].precision = 5;
            resume.resolve();
            const createdId = await pending;
            const id = update ? 'A B' : createdId;
            expect(attempts).toBe(1);
            before[id] = update ? { ...base, ...data, updatedAt: expect.any(Timestamp) } : { ...data, createdAt: expect.any(Timestamp) };
            expect(await readConfigs()).toEqual(before);
            const all = await app.read(id);
            expect(all.map(item => item.id).sort()).toEqual(Object.keys(before).sort());
            expect(normalizeStatTrackerConfig(app.payload(app.draft(all.find(item => item.id === id))))).toEqual(data);
        }
        expect(bridge.calls.map(call => call.method)).toEqual(['POST', 'GET', 'GET', 'PATCH', 'GET', 'GET']);
    });

    async function nativeSettings(user, team, write) {
        const bridge = loopback(address, user);
        const stop = async () => { throw Error('SDK stopped before dispatch'); };
        const app = appSettings({ bridge, team, createConfig: stop, updateConfig: stop });
        const path = configPath + '/A B';
        const seeded = { ...base, scoringColumn: 'PTS' };
        const before = { original: control, target: base, 'A B': seeded };
        await privileged(db => setDoc(doc(db, path), seeded));
        const fromServer = () => freshConfigs((user ? env.authenticatedContext(user.uid, {
            email: user.email, email_verified: user.emailVerified
        }) : env.unauthenticatedContext()).firestore());
        expect(await fromServer()).toEqual(before);
        const payload = app.payload(app.draft(asymmetric));
        const expected = normalizeStatTrackerConfig(asymmetric);
        let created;
        for (const update of [false, true]) {
            const result = update ? app.update('team-1', 'A B', user, payload) : app.create('team-1', user, payload);
            if (write) {
                const id = await result;
                if (!update) {
                    expect(id).toMatch(/^[A-Za-z0-9]{20}$/);
                    created = id;
                    before[id] = { ...expected, createdAt: expect.any(Timestamp) };
                } else before['A B'] = { ...expected, scoringColumn: 'PTS', updatedAt: expect.any(Timestamp) };
                const reopened = (await app.read(update ? 'A B' : created)).find(item => item.id === (update ? 'A B' : created));
                expect(normalizeStatTrackerConfig(app.payload(app.draft(reopened)))).toEqual(expected);
            } else if (user?.uid.startsWith('unverified')) {
                await expect(result).rejects.toMatchObject({ status: 403 });
            } else {
                await expect(result).rejects.toThrow(/permission/);
                if (user) await expect(app.direct(update, payload)).rejects.toMatchObject({ status: 403 });
            }
            expect(await fromServer()).toEqual(before);
        }
        if (user) {
            const mutations = bridge.calls.filter(call => call.method !== 'GET');
            expect(mutations.map(call => call.method)).toEqual(['POST', 'PATCH']);
            expect(mutations.map(call => call.status)).toEqual(write ? [200, 200] : [403, 403]);
            if (write) expect(mutations[1].masks.sort()).toEqual(['baseType', 'columns', 'name', 'statDefinitions', 'updatedAt']);
        }
        await privileged(async db => {
            await deleteDoc(doc(db, path));
            if (created) await deleteDoc(doc(db, configPath, created));
        });
    }

    for (const [uid, entry, write] of [
        ['owner', true, true], ['staff', true, true], ['platform', true, true],
        ['legacy', false, true], ['padded', false, true], ['unverifiedAdmin', true, false],
        ...['unverifiedOwner', 'mismatch', 'different', 'assistant', 'otherCoach', 'scorekeeper',
            'stream', 'volunteer', 'linked', 'unlinked', 'player', 'newcomer', null].map(uid => [uid, false, false])
    ]) test('settings entry and independent writes: ' + (uid || 'visitor'), async ({ page }) => {
        const email = uid + '@example.com';
        const emailVerified = !uid?.startsWith('unverified');
        const profile = { isAdmin: uid === 'platform', emailVerified,
            parentOf: [{ teamId: uid === 'linked' ? 'team-1' : 'elsewhere', playerId: 'p' }].filter(() => ['linked', 'unlinked'].includes(uid)),
            parentTeamIds: uid === 'linked' ? ['team-1'] : [] };
        const team = { ownerId: 'owner', adminEmails: ['staff@example.com', 'unverifiedadmin@example.com', ' padded@example.com '],
            teamPermissions: { streaming: { mode: 'selected', memberIds: ['stream'] }, scorekeeping: { mode: 'selected', memberIds: ['scorekeeper'] } },
            assistantCoachIds: ['assistant'] };
        if (['legacy', 'unverifiedOwner', 'mismatch', 'different'].includes(uid)) Object.assign(team, {
            ownerId: uid === 'different' ? 'owner' : '', ownerEmail: email,
            ownerEmailLower: uid === 'mismatch' ? 'elsewhere@example.com' : email.toLowerCase()
        });
        await changeTeam(team);
        await privileged(async db => {
            await setDoc(doc(db, target), base);
            if (uid) await setDoc(doc(db, 'users', uid), profile);
            if (uid === 'otherCoach') await setDoc(doc(db, 'teams/other'), { ownerId: uid, name: 'Other' });
            if (uid === 'player') await setDoc(doc(db, teamPath + '/players/player'), { userId: uid });
        });
        const user = uid && { uid, email, ...profile };
        expect(getEditConfigAccessDecision(user, team, 'team-1').allowed).toBe(entry);
        await nativeSettings(user, team, write);
        const identity = uid ? env.authenticatedContext(uid, { email, email_verified: emailVerified }) : env.unauthenticatedContext();
        const db = identity.firestore();
        const sdk = appSettings({ team,
            createConfig: (_, payload) => setDoc(doc(db, configPath, 'app'), payload).then(() => 'app'),
            updateConfig: (_, id, payload) => updateDoc(doc(db, configPath, id), payload)
        });
        await privileged(db => setDoc(doc(db, configPath, 'edit'), base));
        const persisted = { original: control, target: base, edit: base };
        for (const update of [false, true]) {
            const result = update ? sdk.update('team-1', 'edit', user, input) : sdk.create('team-1', user, input);
            if (write) {
                await result;
                if (update) persisted.edit = { ...base, ...normalizeStatTrackerConfig(input), updatedAt: expect.any(Timestamp) };
                else persisted.app = { ...normalizeStatTrackerConfig(input), createdAt: expect.any(Timestamp) };
            } else if (uid?.startsWith('unverified')) await assertFails(result);
            else await expect(result).rejects.toThrow(/permission/);
            expect(await freshConfigs(db)).toEqual(persisted);
        }
        await privileged(async db => {
            await deleteDoc(doc(db, configPath, 'edit'));
            if (write) await deleteDoc(doc(db, configPath, 'app'));
        });
        const diagnostics = await boot(page, uid, { url: editorUrl, profile });
        if (!entry || !write) {
            if (uid) {
                const exit = ['legacy', 'padded'].includes(uid) ? 'dashboard' : uid === 'linked' ? 'parent-dashboard' : 'index';
                await expect(page).toHaveURL(staticOrigin + '/' + exit + '.html');
                await expect(page.locator('body')).toHaveText('Local exit');
                expect(diagnostics).toEqual({ alerts: ['Team not found or access denied.'], errors: [] });
            } else await expect(page).toHaveURL(staticOrigin + '/app/#/auth');
            const db = (uid ? env.authenticatedContext(uid, { email, email_verified: emailVerified }) : env.unauthenticatedContext()).firestore();
            const before = { original: control, target: base };
            expect(await freshConfigs(db)).toEqual(before);
            const create = setDoc(doc(db, configPath, 'new'), input);
            if (write) await create; else await assertFails(create);
            const update = updateDoc(doc(db, target), { name: 'Updated' });
            if (write) await update; else await assertFails(update);
            expect(await readConfigs()).toEqual(write ? { ...before, new: input, target: { ...base, name: 'Updated' } } : before);
            return;
        }

        await expect(page).toHaveURL(staticOrigin + editorUrl);
        await expect(page.locator('#team-name-display')).toHaveText('Contract Comets');
        await expect(page.locator('#import-config-select')).toContainText(uid === 'owner' ? 'Seed' : 'No reusable schemas available');
        await editSeed(page).click();
        const textarea = page.locator('#advancedStatDefinitions');
        const original = await textarea.inputValue();
        await textarea.fill(original + '\nBad|scope=invalid');
        await page.click('#save-config-btn');
        await expect(page.locator('#save-config-btn')).toBeFocused();
        expect(diagnostics.alerts.splice(0)).toEqual(['Check the stat configuration before saving.']);
        expect(await saves(page)).toBe(0);
        await textarea.fill(original);
        await page.fill('#columns', 'Score, PTS');
        const start = Date.now();
        await page.click('#save-config-btn');
        await expect(page.locator('#configName')).toHaveValue('');
        const expected = normalizeStatTrackerConfig({ ...base, columns: ['Score', 'PTS'] });
        const { updatedAt } = (await readConfigs()).target;
        expect(updatedAt).toBeInstanceOf(Timestamp);
        expect(updatedAt.toMillis()).toBeGreaterThanOrEqual(start);
        const updated = { original: control, target: { ...expected, updatedAt } };
        expect(await readConfigs()).toEqual(updated);
        await page.fill('#configName', input.name);
        await page.selectOption('#baseType', input.baseType);
        await page.fill('#columns', 'PTS');
        await textarea.fill('|||');
        await page.click('#save-config-btn');
        expect(diagnostics.alerts.splice(0)).toEqual(['Check the stat configuration before saving.']);
        expect(await saves(page)).toBe(1);
        await textarea.fill('PTS');
        await page.click('#save-config-btn');
        await expect(page.locator('#configName')).toHaveValue('');
        const created = await readConfigs();
        const id = Object.keys(created).find(key => !updated[key]);
        await verifyCreate(id, start, () => ({ original: created.original, [id]: created[id] }));
        expect(created).toEqual({ ...updated, [id]: created[id] });
        expect(await saves(page)).toBe(2);
        expect(diagnostics).toEqual(empty);
    });

    test('keyboard setup, preset round trips and legacy resave', async ({ page }) => {
        const diagnostics = await boot(page, 'owner', { url: editorUrl });
        await expect(page.locator('#import-config-select')).toContainText('Original');
        await page.focus('#preset-select');
        await page.keyboard.press('Tab');
        await expect(page.locator('#apply-preset-btn')).toBeFocused();
        await page.press('#configName', 'Enter');
        await expect(page.locator('#configName')).toBeFocused();
        expect(await saves(page)).toBe(0);
        const expected = { original: control };
        for (const { id } of getStatConfigPresetOptions()) {
            await page.selectOption('#preset-select', id);
            await page.press('#apply-preset-btn', 'Enter');
            const preset = getStatConfigPresetById(id);
            if (!preset.columns.length) {
                await page.fill('#columns', 'PTS');
                preset.columns.push('PTS');
            }
            if (id === 'basketball') preset.scoringColumn = 'PTS';
            await page.press('#configName', 'Enter');
            await expect(page.locator('#configName')).toHaveValue('');
            const docs = await readConfigs();
            const key = Object.keys(docs).find(k => !expected[k]);
            expect(key).toMatch(/^[A-Za-z0-9]{20}$/);
            expected[key] = { ...normalizeStatTrackerConfig(preset), createdAt: docs[key].createdAt };
            expect(expected[key].createdAt).toBeInstanceOf(Timestamp);
            expect(docs).toEqual(expected);
        }
        for (const [id, data] of Object.entries(expected)) {
            await page.locator('.edit-btn[data-id="' + id + '"]').click();
            await page.press('#configName', 'Enter');
            await expect(page.locator('#configName')).toHaveValue('');
            expected[id] = { ...normalizeStatTrackerConfig(data), updatedAt: expect.any(Timestamp) };
            expect(await readConfigs()).toEqual(expected);
        }
        expect(await saves(page)).toBe(2 * Object.keys(expected).length - 1);
        expect(diagnostics).toEqual(empty);
    });

    test('imports, reconnects, and updates only the acknowledged document', async ({ page }) => {
        const source = 'teams/other/statTrackerConfigs/source';
        await privileged(async db => {
            await setDoc(doc(db, 'teams/other'), { ownerId: 'owner', name: 'Other', active: true });
            await setDoc(doc(db, source), base);
        });
        const diagnostics = await boot(page, 'owner', { url: editorUrl });
        await page.selectOption('#import-config-select', 'other::source');
        await page.click('#load-import-config-btn');
        await page.evaluate(() => window.network(false));
        await page.click('#save-config-btn');
        await expect(page.locator('#save-config-btn')).toBeDisabled();
        const name = 'Long '.repeat(30).trim();
        await page.fill('#configName', name);
        await page.press('#configName', 'Enter');
        await page.evaluate(() => document.querySelector('form').requestSubmit());
        expect(await saves(page)).toBe(1);
        expect(await readConfigs()).toEqual({ original: control });
        await page.evaluate(() => window.network(true));
        await expect(page.locator('#save-config-btn')).toHaveText('Save Changes');
        await expect(page.locator('#configName')).toHaveValue(name);
        const initial = await readConfigs();
        const id = Object.keys(initial).find(key => key !== 'original');
        const createdAt = initial[id].createdAt;
        expect(createdAt).toBeInstanceOf(Timestamp);
        const data = { ...normalizeStatTrackerConfig(base), createdAt };
        expect(initial).toEqual({ original: control, [id]: data });
        await page.press('#configName', 'Enter');
        await expect(page.locator('#configName')).toHaveValue('');
        expect(await saves(page)).toBe(2);
        await page.reload();
        const edit = page.locator('.edit-btn[data-id="' + id + '"]');
        await edit.click();
        await expect(page.locator('#configName')).toHaveValue(name);
        await page.click('#cancel-edit-btn');
        await edit.click();
        await page.click('#save-config-btn');
        await expect(page.locator('#configName')).toHaveValue('');
        expect(await readConfigs()).toEqual({ original: control, [id]: { ...data, name, updatedAt: expect.any(Timestamp) } });
        expect(await read(source)).toEqual(base);
        expect(diagnostics).toEqual(empty);
    });

    for (const update of [false, true]) test('role recovery and committed refresh: ' + (update ? 'update' : 'create'), async ({ page }) => {
        if (update) await privileged(db => setDoc(doc(db, target), base));
        const before = await readConfigs();
        const diagnostics = await boot(page, 'owner', { url: editorUrl });
        await expect(page.locator('#import-config-select')).toContainText('Original');
        if (update) await editSeed(page).click();
        else await page.fill('#columns', 'PTS');
        await page.fill('#configName', 'Retry');
        await changeTeam({ ownerId: 'changed' });
        await page.click('#save-config-btn');
        await expect(page.locator('#save-config-btn')).toBeEnabled();
        expect(diagnostics.alerts.splice(0)).toEqual([update ? 'Error updating config.' : 'Error creating config.']);
        await expect(page.locator('#configName')).toHaveValue('Retry');
        expect(await readConfigs()).toEqual(before);
        await changeTeam({ ownerId: 'owner' });
        await page.evaluate(() => { window.failRead = 1; });
        await page.click('#save-config-btn');
        await expect(page.locator('#config-list')).toContainText('Unable to load configurations.');
        await expect(page.locator('#configName')).toHaveValue('');
        expect(diagnostics.alerts.splice(0)).toEqual(['Config saved. Reload to refresh the list.']);
        expect(await saves(page)).toBe(2);
        const after = await readConfigs();
        const id = update ? 'target' : Object.keys(after).find(key => key !== 'original');
        const expected = normalizeStatTrackerConfig({ ...(update ? base : { columns: ['PTS'], baseType: 'Basketball', scoringColumn: 'PTS' }), name: 'Retry' });
        expect(after).toEqual({ original: control, [id]: { ...expected, [update ? 'updatedAt' : 'createdAt']: expect.any(Timestamp) } });
        await page.evaluate(() => { window.failRead = 2; });
        await page.fill('#columns', 'PTS');
        await page.fill('#configName', 'Another');
        await page.click('#save-config-btn');
        // The picker can still show the previous error, and saves counts dispatch, not commit.
        await expect.poll(async () => {
            const configs = await readConfigs();
            return Object.entries(configs).some(([key, config]) => !Object.hasOwn(after, key) && config.name === 'Another');
        }).toBe(true);
        await expect(page.locator('#config-list').getByRole('heading', { name: 'Another', exact: true })).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.failRead)).toBe(0);
        await expect(page.locator('#import-config-select')).toContainText('Unable to load reusable schemas');
        expect(await saves(page)).toBe(3);
        const final = await readConfigs();
        expect(Object.keys(final)).toHaveLength(3);
        const another = Object.keys(final).find(key => !after[key]);
        expect(final).toEqual({ ...after, [another]: { ...normalizeStatTrackerConfig({
            name: 'Another', baseType: 'Basketball', columns: ['PTS'], scoringColumn: 'PTS'
        }), createdAt: expect.any(Timestamp) } });
        expect(diagnostics).toEqual(empty);
    });

});

test('native settings: permission change before SDK settlement, then clean recovery', async () => {
    for (const revoked of [true, false]) {
        await seedEditor();
        const bridge = loopback(address);
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        let attempts = 0;
        const create = nativeCreate(bridge, async () => {
            attempts++;
            entered.resolve();
            await release.promise;
            throw new Error('SDK stopped before dispatch');
        });
        const start = Date.now();
        const pending = create('team-1', { uid: 'owner' }, input);
        try {
            await Promise.race([entered.promise, pending]);
            expect(bridge.calls).toHaveLength(0);
            if (revoked) await privileged(db => updateDoc(doc(db, 'teams/team-1'), { ownerId: 'other' }));
        } finally {
            release.resolve();
            await pending.catch(() => {});
        }
        expect(attempts).toBe(1);
        expect(bridge.calls).toHaveLength(1);
        const [{ status, fields }] = bridge.calls;
        if (revoked) {
            expect(status).toBe(403);
            await expect(pending).rejects.toMatchObject({ status: 403 });
            expect(await readConfigs()).toEqual({ original: control });
        } else {
            expect(status).toBe(200);
            expect(fields.columns.arrayValue.values).toEqual([{ stringValue: 'PTS' }]);
            expect(fields.statDefinitions.arrayValue.values[0].mapValue.fields).toMatchObject({
                precision: { integerValue: '0' }, formula: { nullValue: 'NULL_VALUE' }, topStat: { booleanValue: false }
            });
            expect(Date.parse(fields.createdAt.timestampValue)).toBeGreaterThanOrEqual(start);
            const id = await pending;
            const offlineRead = () => privileged(async db => {
                await disableNetwork(db);
                return freshConfigs(db);
            });
            await expect(verifyCreate(id, start, offlineRead)).rejects.toMatchObject({ code: 'unavailable' });
            await verifyCreate(id, start);
            expect(bridge.calls).toHaveLength(1);
        }
    }
});

test('settings transport rejects invalid destinations, redirects and unavailable hosts', async () => {
    for (const bad of [undefined, '', 'localhost:8080', '127.0.0.1:0', '127.0.0.1:65536', '127.0.0.1:8080/']) {
        expect(() => loopback(bad)).toThrow(/FIRESTORE_EMULATOR_HOST/);
    }
    let hits = 0;
    const server = createServer((_, res) => {
        hits++;
        res.writeHead(307, { Location: '/unexpected' }).end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const bridge = loopback('127.0.0.1:' + server.address().port);
    const init = { method: 'POST', headers: { Authorization: 'Bearer ' + bridge.token }, body: '{}' };
    try {
        for (const url of [createUrl + '/extra', createUrl.replace(projectId, 'other'), createUrl.replace('team-1', 'other')]) {
            await expect(bridge.fetch(url, init)).rejects.toThrow('destination');
        }
        await expect(bridge.fetch(createUrl.replace('(default)', 'other'), init)).rejects.toThrow('destination');
        await expect(bridge.fetch(createUrl, { ...init, method: 'PATCH' })).rejects.toThrow('destination');
        await expect(bridge.fetch(createUrl, { ...init, headers: {} })).rejects.toThrow('identity');
        expect(hits).toBe(0);
        await expect(bridge.fetch(createUrl, init)).rejects.toThrow();
        expect(hits).toBe(1);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
    await expect(bridge.fetch(createUrl, init)).rejects.toThrow();
    const create = nativeCreate(bridge, async () => { throw new Error('No SDK dispatch'); });
    await expect(create('team-1', { uid: 'owner' }, input)).rejects.toThrow('fetch failed');
});

for (const width of [360, 1280]) {
    test(`Classic report retains a draft after verified finish at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await seed(0);
        const statsPath = `${gamePath}/aggregatedStats/p1`;
        await privileged(db => setDoc(doc(db, `${gamePath}/teamStats/team`), { stats: { turnovers: 4 } }));
        const originalStats = await read(statsPath);
        const diagnostics = await boot(page, 'owner', { url: '/game.html#teamId=team-1&gameId=game-1' });
        await expect(page.getByRole('link', { name: 'Live Now' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'View Live' })).toBeVisible();
        const draft = page.locator('#summary-textarea');
        await expect(draft).toBeVisible();
        await draft.fill('Unsaved recap');
        const finish = { status: 'completed', liveStatus: 'completed', homeScore: 23, awayScore: 17 };
        const before = await read(gamePath);
        await privileged(db => updateDoc(doc(db, gamePath), finish));
        await expect(page.locator('#report-freshness')).toContainText('Final · Previous score shown');
        await expect(page.getByRole('link', { name: 'Live Now' })).toHaveCount(0);
        await expect(page.getByRole('link', { name: 'View Live' })).toHaveCount(0);
        await expect(draft).toBeFocused();
        await expect(draft).toHaveValue('Unsaved recap');
        await expect(page.locator('#report-outcome')).toBeHidden();
        await expect(page.locator('#game-header')).not.toContainText('23');
        expect(await page.evaluate(() => window.reportObserverCounts)).toEqual({ attached: 1, detached: 1 });
        const reload = page.getByRole('button', { name: 'Reload report' });
        expect((await reload.boundingBox()).height).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        await reload.focus();
        await reload.press('Enter');
        await expect(page.locator('#game-header')).toContainText('23');
        await expect(page.locator('#game-header')).toContainText('17');
        await expect(page.getByRole('button', { name: 'Edit Stats', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Edit Team Stats', exact: true })).toBeVisible();
        expect(await page.evaluate(() => window.reportObserverCounts)).toEqual({ attached: 0, detached: 0 });
        expect(await read(gamePath)).toEqual({ ...before, ...finish });
        expect(await read(statsPath)).toEqual(originalStats);
        expect(diagnostics.errors).toEqual([]);
    });
}

test('Classic live report recovers after a recap save and still observes a separate finish', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 900 });
    await seed(0);
    const before = await read(gamePath);
    const diagnostics = await boot(page, 'owner', { url: '/game.html#teamId=team-1&gameId=game-1' });
    const liveNow = page.getByRole('link', { name: 'Live Now' });
    const viewLive = page.getByRole('link', { name: 'View Live' });
    const freshness = page.locator('#report-freshness');
    const reload = page.getByRole('button', { name: 'Reload report' });
    await expect(liveNow).toBeVisible();
    await expect(viewLive).toBeVisible();

    const summary = 'The Comets are still playing.';
    const draft = page.locator('#summary-textarea');
    await draft.fill(summary);
    await page.getByRole('button', { name: 'Save Summary' }).click();
    await expect(page.locator('#game-summary')).toContainText(summary);
    expect(await read(gamePath)).toEqual({ ...before, summary });
    const pendingActionCounts = await page.evaluate(() => window.pendingReportActionCounts);
    expect(pendingActionCounts.length).toBeGreaterThan(0);
    expect(pendingActionCounts.every(count => count === 0)).toBe(true);
    await expect(liveNow).toBeVisible();
    await expect(viewLive).toBeVisible();
    await expect(freshness).toBeEmpty();
    await expect(reload).toBeHidden();
    expect(await page.evaluate(() => window.reportObserverCounts)).toEqual({ attached: 1, detached: 0 });

    // Write the finish through a separate Firestore client, not the page watching it.
    const finish = { status: 'completed', liveStatus: 'completed', homeScore: 23, awayScore: 17 };
    await privileged(db => updateDoc(doc(db, gamePath), finish));
    await expect(freshness).toContainText('Final · Previous score shown');
    await expect(liveNow).toHaveCount(0);
    await expect(viewLive).toHaveCount(0);
    await expect(reload).toBeVisible();
    await expect(page.locator('#game-summary')).toContainText(summary);
    expect(await page.evaluate(() => window.reportObserverCounts)).toEqual({ attached: 1, detached: 1 });
    expect(await read(gamePath)).toEqual({ ...before, summary, ...finish });
    expect(diagnostics.errors).toEqual([]);
});

test('Classic shared Finals read physical venue and event rows on both legacy link formats', async ({ page, context }) => {
    await seed(0);
    const path = 'organizations/report-org/sharedGames/report-game';
    const timestamp = new Date('2026-10-01T12:00:00Z');
    await privileged(async db => {
        await setDoc(doc(db, 'teams/team-2'), { ownerId: 'staff', isPublic: true, name: 'Away Club', sport: 'Basketball' });
        await setDoc(doc(db, path), {
            type: 'game', homeTeamId: 'team-1', awayTeamId: 'team-2', homeTeamName: 'Contract Comets', awayTeamName: 'Away Club',
            date: timestamp, status: ' delayed ', liveStatus: ' Final ', scoreOrientation: 'venue',
            homeScore: 0, awayScore: 8, teamScore: 13, opponentScore: 6, visibility: 'private'
        });
        await setDoc(doc(db, `${path}/events/real-event`), { type: 'stat', text: 'Physical event', timestamp });
        await setDoc(doc(db, `${path}/aggregatedStats/p1`), { stats: { pts: 0 }, playerName: 'Player 1' });
    });
    const before = await read(path);
    for (const [client, uid, team, prefix, result, scores] of [
        [page, 'owner', 'team-1', 'shared_', 'Defeat', ['0', '8']],
        [await context.newPage(), 'staff', 'team-2', 'shared::', 'Victory', ['8', '0']]
    ]) {
        const id = prefix + encodeURIComponent(path);
        const diagnostics = await boot(client, uid, { url: `/game.html#teamId=${team}&gameId=${encodeURIComponent(id)}` });
        await expect(client.locator('#report-freshness')).toHaveText('Final');
        await expect(client.locator('#report-outcome')).toHaveText(result);
        await expect(client.locator('#game-header .font-mono')).toHaveText(scores);
        await expect(client.locator('#game-log')).toContainText('Physical event');
        await expect(client.getByRole('link', { name: 'View Live' })).toHaveCount(0);
        await expect(client.getByRole('button', { name: 'Edit Stats', exact: true })).toBeHidden();
        expect(diagnostics.errors).toEqual([]);
    }
    expect(await read(path)).toEqual(before);
    expect((await read(`${path}/aggregatedStats/p1`)).stats).toEqual({ pts: 0 });
});

const dayUrl = '/game-day.html#teamId=team-1&gameId=game-1';
const publicRow = id => gamePath + '/aggregatedStats/' + id;
const events = () => privileged(async db => (await getDocs(collection(db, gamePath + '/liveEvents'))).docs.map(d => d.data()));
const cell = (page, id) => page.locator('#stats-player-table button').nth(id - 1);
async function openStats(page, uid = 'owner', url = dayUrl) {
    const diagnostics = await boot(page, uid, { url });
    await expect(page.locator('#gd-stats-btn')).toBeVisible({ timeout: 10000 });
    await page.locator('#gd-stats-btn').click();
    expect(diagnostics.errors).toEqual([]);
}
test('Game Day preserves explicit zero and records one event', async ({ page }) => {
    await seed(0);
    await privileged(db => updateDoc(doc(db, publicRow('p1')), { stats: { pts: 0, PTS: 8, other: 0.5 }, minutes: 12 }));
    await openStats(page);
    await expect(cell(page, 1)).toBeEnabled();
    await expect(cell(page, 1)).toHaveText('0');
    await cell(page, 1).evaluate(b => { b.click(); b.click(); });
    const undo = page.getByRole('button', { name: 'Undo Last' });
    await expect(undo).toBeEnabled();
    await expect(cell(page, 1)).toHaveText('1');
    expect(await read(publicRow('p1'))).toMatchObject({ stats: { pts: 1, PTS: 8, other: 0.5 }, minutes: 12 });
    await undo.evaluate(b => { b.click(); b.click(); });
    await expect(cell(page, 1)).toHaveText('0');
    await expect(undo).toBeDisabled();
    expect(await events()).toMatchObject([{ type: 'stat', playerId: 'p1', stat: 'PTS', value: 1 }]);
});

const undoDay = page => page.locator('#stats-undo');
const dayStatus = page => page.locator('#stats-status');
const teamDoc = 'teams/team-1';
const settings = configPath + '/config-1';
const patch = (path, fields) => privileged(db => updateDoc(doc(db, path), fields));

for (const uid of ['owner', 'staff', 'platform', 'legacy']) test('Game Day manager read, add, reverse and reopen: ' + uid, async ({ page }) => {
    await seed(0);
    if (uid === 'legacy') await patch(teamDoc, { ownerId: '', ownerEmail: uid + '@example.com' });
    if (uid === 'platform') await privileged(db => setDoc(doc(db, 'users', uid), { isAdmin: true }));
    await privileged(db => deleteDoc(doc(db, publicRow('p1'))));
    await patch(publicRow('p2'), { stats: { PTS: 4 } });
    await page.setViewportSize({ width: uid === 'owner' ? 390 : 1280, height: 850 });
    await openStats(page, uid);
    await expect(page).toHaveURL(staticOrigin + '/game-day.html?teamId=team-1&gameId=game-1');
    const button = cell(page, 1);
    await expect(button).toBeEnabled();
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(undoDay(page)).toBeEnabled();
    await expect(button).toBeFocused();
    expect((await read(publicRow('p1'))).stats).toEqual({ pts: 1 });
    await undoDay(page).click();
    await expect(button).toBeEnabled();
    await expect(button).toHaveText('0');
    expect((await read(publicRow('p1'))).stats).toEqual({ pts: 0 });
    await cell(page, 2).click();
    await expect(undoDay(page)).toBeEnabled();
    expect((await read(publicRow('p2'))).stats).toEqual({ pts: 5, PTS: 4 });
    await page.reload();
    await page.locator('#gd-stats-btn').click();
    await expect(cell(page, 2)).toBeEnabled();
    await expect(cell(page, 2)).toHaveText('5');
    await expect(undoDay(page)).toBeDisabled();
    await cell(page, 2).click();
    await expect(undoDay(page)).toBeEnabled();
    expect((await read(publicRow('p2'))).stats).toEqual({ pts: 6, PTS: 4 });
    expect((await events()).map(e => e.playerId).sort()).toEqual(['p1', 'p2', 'p2']);
    expect(await read(gamePath)).toMatchObject({ homeScore: 3, awayScore: 5, liveClockMs: 60000 });
});

test('Game Day policy changes, missing assignment, empty and mixed settings', async ({ page }) => {
    await seed(0);
    await page.setViewportSize({ width: 390, height: 800 });
    await openStats(page);
    const table = page.locator('#stats-player-table');
    await expect(cell(page, 1)).toBeEnabled();
    await patch(settings, { columns: ['PTS', 'WR'], statDefinitions: [{ label: 'WR', id: 'effort', visibility: 'private' }] });
    await expect(dayStatus(page)).toContainText('Private player stats require the full tracker.');
    await expect(table).not.toContainText('WR');
    await expect(cell(page, 1)).toBeEnabled();
    await patch(settings, { columns: ['WR'] });
    await expect(table.locator('button')).toHaveCount(0);
    await expect(table).not.toContainText('WR');
    await patch(settings, { columns: [] });
    await expect(dayStatus(page)).toContainText('No stats configured.');
    await patch(gamePath, { statTrackerConfigId: 'missing' });
    await expect(dayStatus(page)).toContainText('Player stats unavailable.');
    await expect(table).not.toContainText('Goals');
    await patch(gamePath, { statTrackerConfigId: null });
    await expect(table).toContainText('GoalsAssists');
    await expect(cell(page, 1)).toBeEnabled();
    await cell(page, 1).click();
    await expect(undoDay(page)).toBeEnabled();
    expect((await read(publicRow('p1'))).stats).toEqual({ goals: 1, pts: 3 });
});

test('Game Day holds the confirmed event offline past the deadline and reconnects once', async ({ page }) => {
    await seed(0);
    await openStats(page);
    await page.evaluate(() => window.pauseEvent = true);
    await cell(page, 1).click();
    await expect(dayStatus(page)).toContainText('Live update pending.');
    await expect(undoDay(page)).toBeDisabled();
    expect((await read(publicRow('p1'))).stats.pts).toBe(4);
    expect(await events()).toHaveLength(0);
    await expect(dayStatus(page)).toContainText('Live update not confirmed.', { timeout: 12000 });
    await page.evaluate(() => window.network(true));
    await expect(undoDay(page)).toBeEnabled();
    await undoDay(page).click();
    await expect(cell(page, 1)).toHaveText('3');
    await expect(undoDay(page)).toBeDisabled();
    await expect.poll(events).toHaveLength(1);
    expect((await read(publicRow('p1'))).stats.pts).toBe(3);
});

for (const race of ['row', 'reset', 'assignment', 'add response', 'undo response']) {
    test('Game Day single attempt at Commit: ' + race, async ({ page }) => {
        await seed(0);
        await openStats(page);
        const reverse = race === 'undo response';
        if (reverse) {
            await cell(page, 1).click();
            await expect(undoDay(page)).toBeEnabled();
        }
        const other = env.authenticatedContext('owner').firestore();
        const competing = { row: [publicRow('p1'), { stats: { pts: 12 } }],
            reset: [gamePath, { liveResetEventId: 'next' }], assignment: [gamePath, { statTrackerConfigId: 'missing' }] }[race];
        const arrived = Promise.withResolvers(), release = Promise.withResolvers();
        let commits = 0;
        await page.route('http://' + address + '/**/documents:commit**', async route => {
            if (route.request().method() !== 'POST' || commits++) return route.continue();
            arrived.resolve();
            await release.promise;
            if (competing) return route.continue();
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            await route.abort('failed');
        });
        await (reverse ? undoDay(page) : cell(page, 1)).click();
        await arrived.promise;
        try {
            await expect(undoDay(page)).toBeDisabled();
            if (competing) await updateDoc(doc(other, competing[0]), competing[1]);
        } finally { release.resolve(); }
        if (['assignment', 'reset'].includes(race)) await expect(dayStatus(page)).toContainText('unavailable');
        else {
            await expect(cell(page, 1)).toBeEnabled();
            await expect(cell(page, 1)).toHaveText(race === 'row' ? '12' : reverse ? '3' : '4');
        }
        await expect(undoDay(page)).toBeDisabled();
        expect(await page.evaluate(() => window.callbacks)).toBe(reverse ? 2 : 1);
        expect(commits).toBe(1);
        expect((await read(publicRow('p1'))).stats.pts).toBe(race === 'row' ? 12 : race === 'add response' ? 4 : 3);
        expect(await events()).toHaveLength(reverse ? 1 : 0);
        if (race === 'row' || !competing) {
            await cell(page, 1).click();
            await expect(undoDay(page)).toBeEnabled();
            expect((await read(publicRow('p1'))).stats.pts).toBe(race === 'row' ? 13 : reverse ? 4 : 5);
        }
    });
}

for (const uid of ['delegate', 'confirmed']) test('Game Day handoff keeps permitted scoring: ' + uid, async ({ page }) => {
    await seed(0);
    if (uid === 'confirmed') {
        await patch(teamDoc, { 'teamPermissions.scorekeeping': { mode: 'all_confirmed' } });
        await privileged(db => setDoc(doc(db, 'users/' + uid), { isAdmin: false, parentTeamIds: ['team-1'] }));
        await privileged(db => setDoc(doc(db, gamePath + '/rsvps/' + uid), { userId: uid, response: 'going' }));
    }
    const result = await boot(page, uid, { url: dayUrl });
    await expect(page.getByText('Open scorekeeper')).toHaveAttribute('href', /track-basketball.html/);
    await expect(page.locator('#gd-stats-btn')).toBeHidden();
    const client = env.authenticatedContext(uid).firestore();
    await updateDoc(doc(client, publicRow('p1')), { 'stats.pts': 6 });
    expect((await read(publicRow('p1'))).stats.pts).toBe(6);
    await assertFails(updateDoc(doc(client, settings), { columns: [] }));
    expect(result.errors).toEqual([]);
});

test('Game Day manager checks use scoped grants independently of readable settings', async () => {
    await seed(0);
    await patch(teamDoc, { isPublic: false, assistantCoachIds: ['assistant'],
        'teamPermissions.videography': { mode: 'selected', memberIds: ['video'] },
        'teamPermissions.streaming': { mode: 'selected', memberIds: ['stream'] } });
    await privileged(async db => {
        for (const uid of ['linked', 'coparent']) await setDoc(doc(db, 'users/' + uid), {
            parentTeamIds: ['team-1'], parentOf: [{ teamId: 'team-1', playerId: 'p2' }]
        });
        await setDoc(doc(db, 'teams/other'), { ownerId: 'otherCoach' });
        await updateDoc(doc(db, teamDoc + '/players/p2'), { userId: 'player' });
    });
    for (const uid of ['assistant', 'volunteer', 'official', 'linked', 'coparent', 'player', 'otherCoach',
        'newcomer', 'video', 'stream', 'outsider', 'staff', null]) {
        const token = { email: uid + '@example.com', email_verified: uid !== 'staff' };
        const reply = await callable({ teamId: 'team-1', gameId: 'game-1' }, { auth: uid && { uid, token } })
            .catch(error => { expect(['permission-denied', 'unauthenticated']).toContain(error.code); return null; });
        expect(reply?.item.delegatedAccess.classicStatsManager).not.toBe(true);
        const db = (uid ? env.authenticatedContext(uid, token) : env.unauthenticatedContext()).firestore();
        expect((await getDoc(doc(db, settings))).exists()).toBe(true);
        await assertFails(getDoc(doc(db, teamDoc + '/players/p1')));
        await assertFails(updateDoc(doc(db, publicRow('p1')), { 'stats.pts': 6 }));
    }
    expect((await read(publicRow('p1'))).stats.pts).toBe(3);
});

test('Game Day signs out to the existing auth destination', async ({ page }) => {
    await boot(page, null, { url: dayUrl });
    await expect(page).toHaveURL(/app\/#\/auth/);
    await expect(page.getByText('Local authentication destination')).toBeVisible();
});

for (const tracking of ['badge', 'diamond-v2']) test('Game Day keeps scoring ownership: ' + tracking, async ({ page }) => {
    await seed(0);
    await patch(gamePath, tracking === 'badge' ? { badgeScoreControl: true } : { trackingEngine: tracking });
    await boot(page, 'owner', { url: dayUrl });
    if (tracking === 'badge') {
        await page.locator('#gd-stats-btn').click();
        await expect(page.locator('#stats-player-table')).toContainText('PTS');
    } else await expect(page.getByText('Open scorekeeper')).toHaveAttribute('href', /diamond/);
    await expect(page.locator('#stats-player-table button')).toHaveCount(0);
    await assertFails(updateDoc(doc(env.authenticatedContext('owner').firestore(), publicRow('p1')), { 'stats.pts': 8 }));
    expect(await events()).toHaveLength(0);
});

for (const prefix of ['shared_', 'shared::']) test('Game Day physical read-only counts: ' + prefix, async ({ page }) => {
    await seed(0);
    const path = 'organizations/fixture/sharedGames/physical';
    await privileged(async db => {
        await setDoc(doc(db, path), { homeTeamId: 'team-1', awayTeamId: 'team-2', type: 'game',
            date: new Date('2099-10-01'), liveStatus: 'live', statTrackerConfigId: 'config-1' });
        await setDoc(doc(db, path + '/aggregatedStats/p1'), { stats: { pts: 42 } });
    });
    const id = prefix + encodeURIComponent(path);
    await openStats(page, 'owner', dayUrl.replace('game-1', encodeURIComponent(id)));
    await expect(page.locator('#stats-player-table')).toContainText('42');
    await expect(page.locator('#stats-player-table button')).toHaveCount(0);
    expect(await read(teamDoc + '/games/' + id + '/aggregatedStats/p1')).toBeNull();
    expect(await events()).toHaveLength(0);
});

test('Game Day existing rows preserve exact integer siblings; validated reset clears the old map', async ({ page }) => {
    await seed(0);
    const { Firestore } = createRequire(new URL('../../functions/package.json', import.meta.url))('firebase-admin/firestore');
    const server = new Firestore({ projectId, host: address, ssl: false, useBigInt: true });
    try {
        const ref = server.doc(publicRow('p1'));
        const sibling = 9007199254740993n;
        await ref.update({ stats: { PTS: 4, exact: sibling, fractional: 1.25 }, minutes: 33 });
        await openStats(page);
        await cell(page, 1).click();
        await expect(undoDay(page)).toBeEnabled();
        expect((await ref.get()).data().stats).toEqual({ PTS: 4n, pts: 5n, exact: sibling, fractional: 1.25 });
        await undoDay(page).click();
        await expect(cell(page, 1)).toHaveText('4');
        expect((await ref.get()).data().stats).toEqual({ PTS: 4n, pts: 4n, exact: sibling, fractional: 1.25 });
        await patch(gamePath, { liveResetEventId: 'reset' });
        await expect(cell(page, 1)).toHaveAccessibleName('Player 1 PTS 0');
        await cell(page, 1).click();
        await expect(undoDay(page)).toBeEnabled();
        const saved = (await ref.get()).data();
        expect(saved.stats).toEqual({ pts: 1n });
        expect(saved).toMatchObject({ liveStatsEpoch: 'id:reset', liveStatsVersion: 1n, minutes: 33n });
        await page.reload();
        await page.locator('#gd-stats-btn').click();
        await expect(cell(page, 1)).toHaveAccessibleName('Player 1 PTS 1');
        expect(await events()).toHaveLength(2);
    } finally { await server.terminate(); }
});

test('Game Day raw retirement precedes hydration and persisted return remounts once', async ({ page }) => {
    await seed(0);
    await openStats(page);
    await cell(page, 1).click();
    await expect(undoDay(page)).toBeEnabled();
    await page.evaluate(() => {
        window.switchRaw(null);
        window.switchRaw({ uid: 'owner' });
    });
    await expect(undoDay(page)).toBeDisabled();
    await expect(page.locator('#stats-player-table button')).toHaveCount(0);
    await Promise.all([page.waitForEvent('load'), page.evaluate(() => window.hydrate({ uid: 'owner' }))]);
    await page.locator('#gd-stats-btn').click();
    await expect(cell(page, 1)).toHaveText('4');
    await expect(undoDay(page)).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    await expect(page.locator('#stats-player-table button')).toHaveCount(0);
    await Promise.all([page.waitForEvent('load'), page.evaluate(() =>
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))]);
    await page.locator('#gd-stats-btn').click();
    await expect(cell(page, 1)).toBeEnabled();
    expect(await page.evaluate(() => window.rawObservers.size)).toBe(1);
    expect(await events()).toHaveLength(1);
});

test('Game Day rechecks a withdrawn manager grant before updating', async ({ page }) => {
    await seed(0);
    await openStats(page);
    await expect(cell(page, 1)).toBeEnabled();
    await patch(teamDoc, { ownerId: 'replacement' });
    const button = cell(page, 1);
    if (await button.isEnabled().catch(() => false)) await button.evaluate(b => b.click());
    await expect(page.locator('#stats-player-table button')).toHaveCount(0);
    expect(await events()).toHaveLength(0);
    expect((await read(publicRow('p1'))).stats.pts).toBe(3);
    await assertFails(updateDoc(doc(env.authenticatedContext('owner').firestore(), publicRow('p1')), { 'stats.pts': 4 }));
});

test('Game Day recovered game and normal game keep their own totals and note through Back', async ({ page }) => {
    await seed(0);
    const linked = teamDoc + '/games/linked';
    await privileged(async db => {
        await setDoc(doc(db, linked), { type: 'game', opponent: 'Linked', liveStatus: 'live', statTrackerConfigId: 'config-1' });
        await setDoc(doc(db, linked + '/aggregatedStats/p1'), { stats: { pts: 18 } });
        for (const path of [gamePath, linked]) {
            await setDoc(doc(db, path + '/coachNotes/main'), { text: path === linked ? 'Fixture A' : 'Fixture B' });
        }
    });
    await openStats(page, 'owner', dayUrl.replace('game-1', 'linked'));
    const check = async linked => {
        await expect(page.locator('#subbanner-title')).toContainText(linked ? 'Linked' : 'Rockets');
        await expect(page.locator('#coaches-only-note-input')).toHaveValue(linked ? 'Fixture A' : 'Fixture B');
        await expect(cell(page, 1)).toHaveText(linked ? '18' : '3');
        await expect(cell(page, 1)).toBeEnabled();
        await expect(undoDay(page)).toBeDisabled();
    };
    await check(true);
    await page.goto('/game-day.html?teamId=team-1&gameId=game-1');
    await page.locator('#gd-stats-btn').click();
    await check(false);
    await page.goBack();
    await page.locator('#gd-stats-btn').click();
    await check(true);
    expect(await events()).toHaveLength(0);
});

// Actual Standard tracker, separate from the Live route above. Each case creates
// only its own records and checks saved state with a separate server reader.
async function withStandardFixture(options, run) {
    const token = randomUUID();
    const teamId = 'classic-' + token;
    const owner = 'owner-' + token;
    const helper = 'helper-' + token;
    const outsider = 'outside-' + token;
    const teamPath = `teams/${teamId}`;
    const path = `${teamPath}/games/a`;
    const second = `${teamPath}/games/b`;
    const game = { type: 'game', opponent: 'Synthetic opponent', status: 'scheduled',
        trackingEngine: 'legacy', date: new Date('2026-10-01T12:00:00Z'),
        homeScore: 4, awayScore: 3, statTrackerConfigId: options.privateStats ? 'assigned' : 'unmatched',
        opponentStats: { opp1: { name: '', number: '3', pts: 3 } } };
    if (options.emptyAssignment) game.statTrackerConfigId = '';
    if (options.live) game.status = 'live';
    if (options.restart) Object.assign(game, { homeScore: 0, awayScore: 0 });
    const rows = {
        ...(options.restart && { [`${path}/events/old`]: { type: 'stat' } }),
        [`users/${owner}`]: { isAdmin: false },
        [`users/${helper}`]: { isAdmin: false, ...(options.confirmed && { parentTeamIds: [teamId] }) },
        [`users/${outsider}`]: { isAdmin: options.role === 'platform',
            ...(['parent', 'second parent', 'unverified alias'].includes(options.role) && { parentTeamIds: [teamId] }) },
        [teamPath]: { name: 'Synthetic Comets', ownerId: owner, sport: 'Basketball',
            active: true, isPublic: options.role !== 'private roster', adminEmails: ['classic-admin@example.test'],
            ...(['assistant', 'selected assistant'].includes(options.role) && { assistantCoachIds: [outsider] }),
            ...(options.role === 'legacy owner' && { ownerId: '', ownerEmail: 'classic-legacy@example.test' }),
            teamPermissions: { ...(options.role === 'streamer' && { streaming: { mode: 'selected', memberIds: [outsider] } }),
                scorekeeping: options.confirmed ?
                { mode: 'all_confirmed' } : { mode: 'selected', memberIds: options.role === 'selected assistant' ? [outsider] : [helper] } } },
        [path]: game,
        [second]: { ...game, opponent: 'Replacement opponent', statTrackerConfigId: options.role === 'unverified alias' ? null : '' },
        [`${teamPath}/players/p1`]: { name: 'Synthetic player with a long display label', number: '1', active: true,
            ...(options.role === 'player' && { userId: outsider }) },
        ...(options.role === 'other coach' && { [`teams/other-${token}`]: { ownerId: outsider, name: 'Synthetic other team' } }),
        [`${path}/aggregatedStats/p1`]: { playerName: 'Synthetic player', stats: { pts: options.restart ? 0 : 4, reb: 0, legacy: 8 } },
        ...(options.confirmed ? { [`${path}/rsvps/${helper}`]: { userId: helper, response: 'yes' } } : {}),
        ...(options.unmatched && { [`${teamPath}/statTrackerConfigs/other`]: { name: 'Unmatched catalog row', columns: ['REB'] } }),
        ...(options.privateStats ? {
            [`${teamPath}/statTrackerConfigs/assigned`]: { name: 'Synthetic private column', columns: ['PTS', 'REB', 'EFFORT'],
                statDefinitions: [{ id: 'effort', acronym: 'EFFORT', scope: 'player', visibility: 'private' }] },
            [`${path}/privatePlayerStats/p1`]: { stats: { effort: 77 } }
        } : {})
    };
    const created = [];
    const fresh = key => privileged(async db => (await getDocFromServer(doc(db, key))).data() || null);
    const list = key => privileged(async db => {
        const snap = await getDocsFromServer(collection(db, key));
        expect(snap.metadata.fromCache).toBe(false);
        return snap.docs.map(row => ({ id: row.id, ...row.data() }));
    });
    try {
        await privileged(async db => {
            await runTransaction(db, async tx => {
                const refs = Object.keys(rows).map(key => doc(db, key));
                const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
                if (snapshots.some(snap => snap.exists())) throw Error('Synthetic fixture collision');
                for (const ref of refs) tx.set(ref, rows[ref.path]);
            });
        });
        created.push(...Object.keys(rows));
        const classicUsers = {
            [owner]: { uid: owner, email: 'classic-owner@example.test', emailVerified: true },
            [helper]: { uid: helper, email: 'classic-helper@example.test', emailVerified: true },
            [outsider]: { uid: outsider, email: 'classic-outsider@example.test', emailVerified: true }
        };
        const url = `/track.html?teamId=${teamId}&gameId=ignored#gameId=a`;
        await run({ url, teamPath, path, second, owner, helper, outsider, classicUsers, fresh, list });
    } finally {
        if (created.length) await privileged(async db => {
            const relatedPaths = [
                ...[path, second].flatMap(gamePath =>
                    ['events', 'aggregatedStats', 'privatePlayerStats', 'liveEvents'].map(name => `${gamePath}/${name}`)),
                `${teamPath}/players`, `${teamPath}/statTrackerConfigs`
            ];
            const related = await Promise.all(relatedPaths.map(key => getDocsFromServer(collection(db, key))));
            await Promise.all([...new Set([...created, ...related.flatMap(snap => snap.docs.map(row => row.ref.path))])]
                .map(key => deleteDoc(doc(db, key))));
        });
    }
}

for (const [mode, width] of [['owner', 1280], ['selected', 390], ['confirmed', 390]]) {
    test(`Standard track.html ${mode} keeps its live draft and saves scoped totals`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await withStandardFixture({ confirmed: mode === 'confirmed', unmatched: mode !== 'owner' }, async f => {
            const uid = mode === 'owner' ? f.owner : f.helper;
            const diagnostics = await boot(page, uid, { url: f.url, classicUsers: f.classicUsers });
            const locator = id => page.locator('#' + id);
            const ready = locator('standard-tracker');
            const home = locator('home-score'), away = locator('away-score');
            const bump = (id, key, opponent) => page.locator(`[onclick="incrementStat('${id}', '${key}', 1, ${opponent})"]`);
            await expect(ready).not.toHaveAttribute('inert');
            await expect(home).toHaveText('4');
            await expect(away).toHaveText('3');
            await locator('startBtn').click();
            await bump('p1', 'pts', false).click();
            await expect(home).toHaveText('5');
            await locator('undoLastBtn').click();
            await expect(home).toHaveText('4');
            await bump('opp1', 'pts', true).click();
            await expect(away).toHaveText('4');
            await locator('undoLastBtn').click();
            await expect(away).toHaveText('3');
            await bump('p1', 'reb', false).click();
            await expect(locator('stat-p1-reb')).toHaveText('1');
            await expect(home).toHaveText('4');
            await locator('undoLastBtn').click();
            await expect(locator('stat-p1-reb')).toHaveText('0');
            await locator('finish-btn').click();
            await expect(page.getByRole('button', { name: 'Save & Complete' })).toBeEnabled();
            await expect(locator('finalHomeScore')).toHaveValue('4');
            await expect(locator('finalAwayScore')).toHaveValue('3');
            const draft = locator('gameSummary');
            await draft.fill('Synthetic summary');
            await locator('update-report-summary').check();
            await draft.focus();
            await page.evaluate(() => window.__classicRepeat());
            await expect(draft).toBeFocused();
            await expect(draft).toHaveValue('Synthetic summary');
            await expect(locator('finish-modal')).toBeVisible();
            await locator('cancel-finish').click();
            await bump('p1', 'pts', false).click();
            await bump('opp1', 'pts', true).click();
            await locator('finish-btn').click();
            await page.getByRole('button', { name: 'Save & Complete' }).click();
            await expect(page.getByText('Local tracker destination')).toBeVisible();
            expect(new URL(page.url()).hash).toBe('#teamId=' + f.teamPath.split('/').at(-1) + '&gameId=a');
            expect(await f.fresh(f.path)).toMatchObject({ status: 'completed', completedBy: uid,
                statTrackerConfigId: 'unmatched', homeScore: 5, awayScore: 4, summary: 'Synthetic summary',
                opponentStats: { opp1: { pts: 4 } } });
            expect((await f.fresh(`${f.path}/aggregatedStats/p1`)).stats).toMatchObject({ pts: 5, reb: 0, legacy: 8 });
            expect((await f.list(`${f.path}/events`)).map(row => row.id)).toEqual([
                'finish-log-000001', 'finish-log-000002', 'finish-log-000003', 'finish-log-000004'
            ]); // Start, period and two non-undone taps.
            expect(await f.list(`${f.path}/privatePlayerStats`)).toEqual([]);
            expect(await f.fresh(f.second)).toMatchObject({ status: 'scheduled', homeScore: 4, awayScore: 3 });
            expect(diagnostics.errors).toEqual([]);
            expect(diagnostics.alerts).toEqual([]);

            // Cold reopen sees the committed score. Only the manager can delete.
            await page.goto(f.url);
            if (mode === 'confirmed') {
                // The existing callable grants all-confirmed scoring only during
                // eligible scheduled/live games, not on a cold completed link.
                await expect(page.getByText('Local tracker destination')).toBeVisible();
                expect(diagnostics.alerts).toEqual(['You do not have scorekeeping access for this game.']);
            } else {
                await expect(ready).not.toHaveAttribute('inert');
                await expect(home).toHaveText('5');
                await locator('startBtn').click();
                await bump('p1', 'pts', false).click();
                await locator('finish-btn').click();
                await expect(locator('update-report-summary')).not.toBeChecked();
                await page.getByRole('button', { name: 'Save & Complete' }).click();
                await expect(page.getByText('Local tracker destination')).toBeVisible();
                expect(await f.fresh(f.path)).toMatchObject({ status: 'completed', homeScore: 6,
                    completedBy: uid, summary: 'Synthetic summary' });
                expect((await f.fresh(`${f.path}/aggregatedStats/p1`)).stats.pts).toBe(6);
            }
            const client = env.authenticatedContext(uid, { email: f.classicUsers[uid].email, email_verified: true }).firestore();
            const events = await f.list(`${f.path}/events`);
            const deletion = deleteDoc(doc(client, `${f.path}/events/${events[0].id}`));
            if (mode === 'owner') {
                await deletion;
                expect(await f.list(`${f.path}/events`)).toHaveLength(events.length - 1);
            } else {
                await assertFails(deletion);
                await assertFails(setDoc(doc(client, f.teamPath, 'players', 'not-allowed'), { name: 'Synthetic fixture' }));
                await assertFails(setDoc(doc(client, f.teamPath, 'statTrackerConfigs', 'not-allowed'), { name: 'Synthetic fixture' }));
                expect(await f.list(`${f.path}/events`)).toEqual(events);
                expect(await f.fresh(`${f.teamPath}/players/not-allowed`)).toBeNull();
                expect(await f.fresh(`${f.teamPath}/statTrackerConfigs/not-allowed`)).toBeNull();
            }
        });
    });
}

test('Standard track.html retires a held SDK read on account replacement and keeps the accepted route on Stay', async ({ page }) => {
    await withStandardFixture({}, async f => {
        const diagnostics = await boot(page, f.owner, { url: f.url, classicUsers: f.classicUsers });
        const tracker = page.locator('#standard-tracker');
        await expect(tracker).not.toHaveAttribute('inert');
        await page.locator('#startBtn').click();
        const draft = page.locator('#statsTableBody input').first();
        await draft.fill('Synthetic retained note');
        await draft.focus();
        await page.evaluate(() => { window.location.hash = 'gameId=b'; });
        await expect(page).toHaveURL(new RegExp('#gameId=a$'));
        await expect(draft).toBeFocused();
        await expect(draft).toHaveValue('Synthetic retained note');
        expect(diagnostics.alerts).toEqual(['You have an active game in progress. Any unsaved data will be lost. Do you want to leave?']);

        // A real read settles under the original client; the replacement uses
        // a distinct client and matching delegated callable identity.
        await page.evaluate(path => { window.__classicPrincipal.hold = { path }; window.__classicRepeat(); }, f.path);
        await expect.poll(() => page.evaluate(() => window.__classicPrincipal.settled?.call?.uid)).toBe(f.owner);
        await page.evaluate(uid => window.__classicSwitch(uid), f.helper);
        await expect(tracker).not.toHaveAttribute('inert');
        await expect(draft).toHaveValue('');
        await expect(page.locator('#timer')).toHaveText('00:00');
        await page.evaluate(() => window.__classicPrincipal.settled.resolve());
        await expect.poll(() => page.evaluate(() => window.__classicPrincipal.settled)).toBeNull();
        expect(await page.evaluate(() => window.__classicPrincipal.reads.some(call =>
            call.path.includes('/aggregatedStats') && call.uid === window.__classicPrincipal.auth.currentUser.uid))).toBe(true);
        expect(await f.list(`${f.path}/events`)).toEqual([]);
        expect(await f.fresh(f.path)).toMatchObject({ status: 'scheduled', homeScore: 4, awayScore: 3 });
        expect(diagnostics.errors).toEqual([]);
    });
});

test('Standard track.html preserves Forward after accepting Back to a different game', async ({ page }) => {
    await withStandardFixture({}, async f => {
        const diagnostics = await boot(page, f.owner, { url: f.url, classicUsers: f.classicUsers, acceptConfirm: true });
        const title = page.locator('#game-title');
        await expect(title).toHaveText('vs. Synthetic opponent');
        await page.locator('#startBtn').click();
        await page.evaluate(() => { window.location.hash = 'gameId=b'; });
        await expect(title).toHaveText('vs. Replacement opponent');
        await page.goBack();
        await expect(title).toHaveText('vs. Synthetic opponent');
        await page.goForward();
        await expect(title).toHaveText('vs. Replacement opponent');
        expect(diagnostics.errors).toEqual([]);
        expect(await f.list(`${f.path}/events`)).toEqual([]);
        expect(await f.list(`${f.second}/events`)).toEqual([]);
    });
});

for (const firstEntry of [true, false]) {
    test(`Standard track.html second Back ${firstEntry ? 'keeps a draft with only Forward history' : 'exits to a real prior page'}`, async ({ page }) => {
        await withStandardFixture({}, async f => {
            if (!firstEntry) {
                await page.route('**/prior.html', route => route.fulfill({ contentType: 'text/html', body: '<h1>Prior page</h1>' }));
                await page.goto('/prior.html');
            }
            const diagnostics = await boot(page, f.owner, { url: f.url, classicUsers: f.classicUsers, acceptConfirm: true, firstEntry });
            const title = page.locator('#game-title');
            await expect(title).toHaveText('vs. Synthetic opponent');
            await page.evaluate(() => { location.hash = 'gameId=b'; });
            await expect(title).toHaveText('vs. Replacement opponent');
            await page.goBack();
            await expect(title).toHaveText('vs. Synthetic opponent');
            await page.locator('#startBtn').click();
            await page.locator("[onclick=\"incrementStat('p1', 'pts', 1, false)\"]").click();
            await expect(page.locator('#home-score')).toHaveText('5');
            await page.goBack();
            if (firstEntry) {
                await expect(title).toHaveText('vs. Synthetic opponent');
                await expect(page.locator('#home-score')).toHaveText('5');
                await expect(page.locator('#stopBtn')).toBeEnabled();
                await expect.poll(() => page.evaluate(() => history.state?.trackingPage)).toBe(true);
                await page.locator('#undoLastBtn').click();
                await expect(page.locator('#home-score')).toHaveText('4');
                await page.goForward();
                await expect(title).toHaveText('vs. Replacement opponent');
            } else {
                await expect(page.getByRole('heading', { name: 'Prior page' })).toBeVisible();
            }
            expect(diagnostics.errors).toEqual([]);
            expect(await f.list(`${f.path}/events`)).toEqual([]);
        });
    });
}

test('Standard track.html does not resume a Finish transaction read under a replacement UID', async ({ page }) => {
    await withStandardFixture({}, async f => {
        const diagnostics = await boot(page, f.owner, { url: f.url, classicUsers: f.classicUsers });
        await expect(page.locator('#standard-tracker')).not.toHaveAttribute('inert');
        await page.locator('#startBtn').click();
        await page.locator("[onclick=\"incrementStat('p1', 'pts', 1, false)\"]").click();
        await page.evaluate(path => { window.__classicPrincipal.hold = { path: 'transaction:' + path }; }, f.path);
        await page.locator('#finish-btn').click();
        const submit = page.getByRole('button', { name: 'Save & Complete' });
        await submit.click();
        await expect.poll(() => page.evaluate(() => window.__classicPrincipal.settled?.call.uid)).toBe(f.owner);
        await page.evaluate(uid => window.__classicSwitch(uid), f.helper);
        await expect(page.locator('#standard-tracker')).toHaveAttribute('inert', '');
        await page.evaluate(() => window.__classicPrincipal.settled.resolve());
        await expect.poll(() => page.evaluate(() => window.__classicPrincipal.settled)).toBeNull();
        await expect(page.locator('#standard-tracker')).not.toHaveAttribute('inert');
        await expect(page.locator('#home-score')).toHaveText('4');
        expect(await f.list(`${f.path}/events`)).toEqual([]);
        expect(await f.fresh(f.path)).toMatchObject({ status: 'scheduled', homeScore: 4, awayScore: 3 });
        expect(diagnostics.alerts).toEqual([]);
        expect(diagnostics.errors).toEqual([]);
    });
});

test('Standard track.html manager Reset then Finish uses the new epoch and keeps private metrics separate', async ({ page }) => {
    await withStandardFixture({ privateStats: true }, async f => {
        const diagnostics = await boot(page, f.owner, { url: f.url, classicUsers: f.classicUsers, acceptConfirm: true });
        const tracker = page.locator('#standard-tracker');
        await expect(tracker).not.toHaveAttribute('inert');
        await expect(page.locator('#stat-p1-effort')).toHaveText('77');
        await page.locator('#resetBtn').click();
        await expect(tracker).not.toHaveAttribute('inert');
        await expect(page.locator('#stat-p1-effort')).toHaveText('0');
        const reset = await f.fresh(f.path);
        expect(reset.liveResetEventId).toEqual(expect.any(String));
        expect(reset).toMatchObject({ homeScore: 0, awayScore: 0, opponentStats: {} });
        expect(await f.list(`${f.path}/aggregatedStats`)).toEqual([]);
        expect(await f.list(`${f.path}/privatePlayerStats`)).toEqual([]);
        await page.locator('#startBtn').click();
        await page.locator("[onclick=\"incrementStat('p1', 'effort', 1, false)\"]").click();
        await page.locator('#finish-btn').click();
        await page.getByRole('button', { name: 'Save & Complete' }).click();
        await expect(page.getByText('Local tracker destination')).toBeVisible();
        const match = await f.fresh(f.path);
        expect(match).toMatchObject({ status: 'completed', liveResetEventId: reset.liveResetEventId, homeScore: 0, awayScore: 0 });
        expect((await f.fresh(`${f.path}/aggregatedStats/p1`)).stats).not.toHaveProperty('effort');
        expect((await f.fresh(`${f.path}/privatePlayerStats/p1`)).stats).toMatchObject({ effort: 1 });
        expect(diagnostics.alerts).toEqual([]);
        expect(diagnostics.errors).toEqual([]);
    });
});

for (const [mode, expected] of [
    ...['parent', 'second parent', 'assistant', 'other coach', 'player', 'newcomer', 'streamer']
        .map(role => [role, 'You do not have scorekeeping access for this game.']),
    ['unverified alias', null],
    ['private roster', 'Error loading game data.'],
    ['signed out', null]
]) {
    test(`Standard track.html ${mode} cannot start scoring`, async ({ page }) => {
        await withStandardFixture({ role: mode }, async f => {
            const uid = mode === 'signed out' ? null : mode === 'private roster' ? f.helper : f.outsider;
            const before = await f.fresh(f.path);
            const diagnostics = await boot(page, uid, { url: f.url, classicUsers: f.classicUsers,
                profile: mode === 'unverified alias' ? { email: 'classic-admin@example.test', emailVerified: false } : {} });
            if (mode === 'signed out') await expect(page.getByText('Local authentication destination')).toBeVisible();
            else if (mode === 'private roster') await expect(page.locator('#standard-tracker')).toHaveAttribute('inert', '');
            else if (mode === 'unverified alias') {
                // The unmatched game needs a complete companion read. The public-only
                // second game still reaches the ordinary server-side Finish denial.
                const tracker = page.locator('#standard-tracker');
                await expect(tracker).not.toHaveAttribute('inert');
                await expect(page.locator('#player-stat-status')).toContainText('unavailable');
                await expect(page.locator('#finish-btn')).toBeDisabled();
                const client = env.authenticatedContext(uid, { email: 'classic-admin@example.test', email_verified: false }).firestore();
                await assertFails(updateDoc(doc(client, f.path), { status: 'completed' }));
                await assertFails(updateDoc(doc(client, f.path + '/aggregatedStats/p1'), { 'stats.pts': 5 }));
                const second = await f.fresh(f.second);
                await page.goto(f.url.replace('gameId=a', 'gameId=b').replace('ignored', 'second'));
                await expect(page.locator('#game-title')).toHaveText('vs. Replacement opponent');
                await expect(tracker).not.toHaveAttribute('inert');
                await page.locator('#finish-btn').click();
                await page.getByRole('button', { name: 'Save & Complete' }).click();
                await expect.poll(() => diagnostics.alerts[0]).toMatch(/^Error finishing game:/);
                expect(await f.fresh(f.second)).toEqual(second);
                expect(await f.list(f.second + '/events')).toEqual([]);
            } else await expect(page.getByText('Local tracker destination')).toBeVisible();
            if (expected && mode !== 'unverified alias') await expect.poll(() => diagnostics.alerts[0]).toBe(expected);
            expect(await f.fresh(f.path)).toEqual(before);
            expect(await f.list(`${f.path}/events`)).toEqual([]);
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

for (const [role, profile] of [
    ['verified listed staff', { email: 'classic-admin@example.test' }],
    ['legacy owner', { email: 'classic-legacy@example.test' }],
    ['platform', { isAdmin: true }],
    ['selected assistant', {}]
]) {
    test(`Standard track.html ${role} retains existing scoring access`, async ({ page }) => {
        await withStandardFixture({ role }, async f => {
            const diagnostics = await boot(page, f.outsider, { url: f.url, classicUsers: f.classicUsers, profile });
            await expect(page.locator('#standard-tracker')).not.toHaveAttribute('inert');
            await page.locator('#startBtn').click();
            await page.locator("[onclick=\"incrementStat('p1', 'pts', 1, false)\"]").click();
            await page.locator('#finish-btn').click();
            await page.getByRole('button', { name: 'Save & Complete' }).click();
            await expect(page.getByText('Local tracker destination')).toBeVisible();
            expect(await f.fresh(f.path)).toMatchObject({ status: 'completed', homeScore: 5, completedBy: f.outsider });
            expect(diagnostics.alerts).toEqual([]);
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

test('Standard track.html retires the same UID after a confirmed grant change', async ({ page }) => {
    await withStandardFixture({}, async f => {
        const diagnostics = await boot(page, f.helper, { url: f.url, classicUsers: f.classicUsers });
        await expect(page.locator('#standard-tracker')).not.toHaveAttribute('inert');
        await page.locator('#startBtn').click();
        await page.locator("[onclick=\"incrementStat('p1', 'pts', 1, false)\"]").click();
        await expect(page.locator('#home-score')).toHaveText('5');
        await privileged(db => updateDoc(doc(db, f.teamPath), { 'teamPermissions.scorekeeping.memberIds': [] }));
        await page.evaluate(() => window.__classicRepeat());
        await expect(page.getByText('Local tracker destination')).toBeVisible();
        expect(diagnostics.alerts).toEqual(['You do not have scorekeeping access for this game.']);
        expect(await f.fresh(f.path)).toMatchObject({ status: 'scheduled', homeScore: 4, awayScore: 3 });
        expect(await f.list(`${f.path}/events`)).toEqual([]);
        expect(diagnostics.errors).toEqual([]);
    });
});

test('Standard track.html selected helper Reset cannot publish an epoch or remove saved rows', async ({ page }) => {
    await withStandardFixture({ privateStats: true }, async f => {
        const before = await f.fresh(f.path);
        const totals = await f.list(`${f.path}/aggregatedStats`);
        const privateTotals = await f.list(`${f.path}/privatePlayerStats`);
        const diagnostics = await boot(page, f.helper, { url: f.url, classicUsers: f.classicUsers, acceptConfirm: true });
        const tracker = page.locator('#standard-tracker');
        await expect(tracker).not.toHaveAttribute('inert');
        await page.locator('#resetBtn').click();
        await expect.poll(() => diagnostics.alerts[0]).toMatch(/^Error resetting game:.*Reload before trying again\.$/s);
        expect(await f.fresh(f.path)).toEqual(before);
        expect(await f.list(`${f.path}/aggregatedStats`)).toEqual(totals);
        expect(await f.list(`${f.path}/privatePlayerStats`)).toEqual(privateTotals);
        expect(await f.list(`${f.path}/events`)).toEqual([]);
        expect(diagnostics.errors).toEqual([]);
    });
});

for (const beta of [false, true]) {
    test(`Active classic ${beta ? 'Beta' : 'Standard'} retains the last confirmed total on changed scoring, recovers on next tap`, async ({ page }) => {
        await withStandardFixture({ privateStats: true }, async f => {
            const url = beta ? f.url.replace('track.', 'track-basketball.') : f.url;
            const diagnostics = await boot(page, f.owner, { url, classicUsers: f.classicUsers });
            if (beta) await page.locator('[data-bench="p1"]').click();
            const button = page.locator(beta ? '[data-player="p1"][data-stat="pts"][data-delta="1"]' :
                "[onclick=\"incrementStat('p1', 'pts', 1, false)\"]");
            const score = page.locator(beta ? '#score-line' : '#home-score');
            await page.locator(beta ? '#start-stop' : '#startBtn').click();
            await button.click();
            await expect(score).toContainText('5');
            const change = scoringColumn => privileged(db => updateDoc(doc(db, f.teamPath + '/statTrackerConfigs/assigned'), { scoringColumn }));
            await change('REB');
            await button.click();
            await expect(score).not.toContainText('6', { timeout: 1500 });
            await expect(page.locator('#player-stat-status')).not.toBeEmpty();
            await expect(score).toContainText('5');
            await change(null);
            await button.evaluate(el => { el.click(); el.click(); });
            await expect(score).toContainText('7');
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

for (const beta of [false, true]) {
    const pageName = beta ? 'Beta' : 'Standard';
    const route = f => beta ? f.url.replace('track.', 'track-basketball.') : f.url;
    for (const mode of beta ? ['owner', 'selected', 'confirmed', 'empty', 'private'] : ['empty']) {
        test(`Active classic ${pageName} ${mode} preserves binding and totals on save and reopen`, async ({ page }) => {
            await page.setViewportSize({ width: mode === 'owner' ? 1280 : 390, height: 850 });
            await withStandardFixture({ emptyAssignment: mode === 'empty', confirmed: mode === 'confirmed',
                privateStats: mode === 'private' }, async f => {
                const uid = ['selected', 'confirmed'].includes(mode) ? f.helper : f.owner;
                const url = route(f);
                const diagnostics = await boot(page, uid, { url, classicUsers: f.classicUsers });
                for (const total of [5, 6]) {
                    if (total === 6) {
                        await page.goto(url);
                        if (mode === 'confirmed') {
                            await expect(page.getByText('Local tracker destination')).toBeVisible();
                            expect(diagnostics.alerts).toEqual(['You do not have scorekeeping access for this game.']);
                            break;
                        }
                    }
                    if (beta) await page.locator('[data-bench="p1"]').click();
                    const score = page.locator(beta ? '#score-line' : '#home-score');
                    await expect(score).toContainText(String(total - 1));
                    await page.locator(beta ? '#start-stop' : '#startBtn').click();
                    const tap = page.locator(beta ? '[data-player="p1"][data-stat="pts"][data-delta="1"]' :
                        "[onclick=\"incrementStat('p1', 'pts', 1, false)\"]");
                    await tap.press('Enter');
                    await expect(score).toContainText(String(total));
                    await page.locator(beta ? '#undo-mini' : '#undoLastBtn').click();
                    await expect(score).toContainText(String(total - 1));
                    await tap.click();
                    await expect(score).toContainText(String(total));
                    const reads = await page.evaluate(() => window.__classicPrincipal.reads.map(row => row.path));
                    for (const name of ['aggregatedStats', 'privatePlayerStats']) {
                        expect(reads).toContain(f.path + '/' + name);
                        expect(reads).toContain('count:' + f.path + '/' + name);
                    }
                    await page.locator(beta ? '#finish-tab' : '#finish-btn').click();
                    await page.locator(beta ? '#finish-save' : '#finish-form button[type=submit]').click();
                    await expect(page.getByText('Local tracker destination')).toBeVisible();
                    expect(await f.fresh(f.path)).toMatchObject({ homeScore: total, completedBy: uid,
                        statTrackerConfigId: mode === 'empty' ? '' : mode === 'private' ? 'assigned' : 'unmatched' });
                    const row = await f.fresh(f.path + '/aggregatedStats/p1');
                    expect(row.stats).toMatchObject({ pts: total, legacy: 8, reb: 0 });
                    expect(row.stats).not.toHaveProperty('effort');
                    const companion = await f.fresh(f.path + '/privatePlayerStats/p1');
                    if (mode === 'private') expect(companion.stats).toEqual({ effort: 77 });
                    else expect(companion).toBeNull();
                    expect(diagnostics.errors).toEqual([]);
                }
            });
        });
    }
    for (const manager of [true, false]) {
        test(`Active classic ${pageName} cold restart after decline, manager=${manager}`, async ({ page }) => {
            await withStandardFixture({ privateStats: true, restart: true }, async f => {
                let yes = false;
                const diagnostics = await boot(page, manager ? f.owner : f.helper,
                    { url: route(f), classicUsers: f.classicUsers, confirmClassic: () => yes });
                const start = page.locator(beta ? '#start-stop' : '#startBtn');
                await expect(page.locator(beta ? '#game-subtitle' : '#game-title')).toContainText('Synthetic opponent');
                await start.click();
                await expect.poll(() => diagnostics.alerts[0]).toContain('Starting fresh');
                expect(await f.fresh(f.path)).not.toHaveProperty('liveResetEventId');
                yes = true;
                await start.click();
                if (manager) {
                    if (beta) await expect(start).toHaveText('Pause');
                    else await expect(page.locator('#stopBtn')).toBeEnabled();
                    expect(await f.fresh(f.path)).toMatchObject({ liveResetEventId: expect.any(String), homeScore: 0, awayScore: 0 });
                } else {
                    await expect(page.locator('#player-stat-status')).toContainText('Check saved stats');
                    expect(await f.fresh(f.path)).not.toHaveProperty('liveResetEventId');
                }
                for (const name of ['events', 'aggregatedStats', 'privatePlayerStats'])
                    expect(await f.list(f.path + '/' + name)).toHaveLength(manager ? 0 : 1);
                expect(diagnostics.errors).toEqual([]);
            });
        });
    }
}

for (const live of [true, false]) for (const manager of [true, false]) test(`Active classic Standard Cancel live=${live}, manager=${manager}`, async ({ page }) => {
    await withStandardFixture({ privateStats: true, restart: true, live }, async f => {
        const before = await f.fresh(f.path);
        const diagnostics = await boot(page, manager ? f.owner : f.helper,
            { url: f.url, classicUsers: f.classicUsers, acceptConfirm: true });
        await page.locator('#cancelBtn').click();
        if (manager) await expect(page.getByText('Local tracker destination')).toBeVisible();
        else await expect(page.locator('#player-stat-status')).toContainText('Check saved stats');
        expect(await f.fresh(f.path)).toMatchObject({ ...before, status: live && manager ? 'scheduled' : before.status });
        expect(await f.list(f.path + '/events')).toHaveLength(manager ? 0 : 1);
        expect(await f.list(f.path + '/aggregatedStats')).toHaveLength(manager ? 0 : 1);
        expect((await f.fresh(f.path + '/privatePlayerStats/p1')).stats).toEqual({ effort: 77 });
        expect(diagnostics.errors).toEqual([]);
    });
});

for (const [role, profile] of [
    ['parent'], ['second parent'], ['assistant'], ['other coach'], ['player'], ['newcomer'], ['streamer'], ['signed out'],
    ['verified listed staff', { email: 'classic-admin@example.test' }],
    ['legacy owner', { email: 'classic-legacy@example.test' }],
    ['platform', { isAdmin: true }], ['selected assistant', {}], ['selected unverified', { emailVerified: false }]
]) {
    test(`Active classic Beta role: ${role}`, async ({ page }) => {
        await withStandardFixture({ role }, async f => {
            const uid = role === 'signed out' ? null : role === 'selected unverified' ? f.helper : f.outsider;
            const before = await f.fresh(f.path);
            const diagnostics = await boot(page, uid, {
                url: f.url.replace('track.', 'track-basketball.'), classicUsers: f.classicUsers, profile
            });
            if (profile) {
                await page.locator('[data-bench="p1"]').click();
                await page.locator('#start-stop').click();
                await page.locator('[data-player="p1"][data-stat="pts"][data-delta="1"]').click();
                await expect(page.locator('#score-line')).toHaveText('5 — 3');
                await page.locator('#finish-tab').click();
                await page.locator('#finish-save').click();
                await expect(page.getByText('Local tracker destination')).toBeVisible();
                expect(await f.fresh(f.path)).toMatchObject({ completedBy: uid, status: 'completed', homeScore: 5 });
                expect((await f.fresh(f.path + '/aggregatedStats/p1')).stats).toMatchObject({ pts: 5, reb: 0, legacy: 8 });
            } else {
                await expect(page.getByText(uid ? 'Local tracker destination' : 'Local authentication destination')).toBeVisible();
                const client = (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
                await assertFails(updateDoc(doc(client, f.path + '/aggregatedStats/p1'), { 'stats.pts': 5 }));
                await assertFails(deleteDoc(doc(client, f.path + '/aggregatedStats/p1')));
                expect(await f.fresh(f.path)).toEqual(before);
                expect((await f.fresh(f.path + '/aggregatedStats/p1')).stats.pts).toBe(4);
            }
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

for (const beta of [false, true]) test(`Active classic held intent and replacement (beta=${beta})`, async ({ page }) => {
    await withStandardFixture({ privateStats: true }, async f => {
        const url = beta ? f.url.replace('track.', 'track-basketball.') : f.url;
        const diagnostics = await boot(page, f.owner, { url, classicUsers: f.classicUsers });
        if (beta) await page.locator('[data-bench="p1"]').click();
        const score = page.locator(beta ? '#score-line' : '#home-score');
        await page.locator(beta ? '#start-stop' : '#startBtn').click();
        await page.evaluate(path => { window.__classicPrincipal.hold = { path }; }, f.teamPath + '/statTrackerConfigs/assigned');
        await page.locator(beta ? '[data-player="p1"][data-stat="pts"][data-delta="1"]' :
            "[onclick=\"incrementStat('p1', 'pts', 1, false)\"]").click();
        await expect.poll(() => page.evaluate(() => window.__classicPrincipal.settled?.call.uid)).toBe(f.owner);
        if (beta) {
            await page.locator('#opponents-tab').click();
            await page.locator('[data-opp-edit]').first().fill('Local edit');
            await page.locator('[data-opp-stat][data-stat="pts"]').first().click();
            await expect(score).toHaveText('4 — 5');
        } else {
            await page.locator('#notes-p1').fill('Local edit');
            await expect(score).toHaveText('4');
        }
        await page.evaluate(uid => window.__classicSwitch(uid), f.helper);
        await expect(page.locator(beta ? '#game-subtitle' : '#game-title')).toContainText('Synthetic opponent');
        await page.evaluate(() => window.__classicPrincipal.settled.resolve());
        await expect.poll(() => page.evaluate(() => window.__classicPrincipal.settled)).toBeNull();
        await expect(score).toContainText('4');
        await expect(page.locator(beta ? '#start-stop' : '#startBtn')).toBeEnabled();
        expect((await f.fresh(f.path + '/aggregatedStats/p1')).stats.pts).toBe(4);
        expect(diagnostics.errors).toEqual([]);
    });
});

for (const rejectRead of [false, true]) {
    test(`Active classic Beta keeps a substitution during a ${rejectRead ? 'rejected' : 'successful'} scoring read`, async ({ page }) => {
        await withStandardFixture({ privateStats: true }, async f => {
            await privileged(db => setDoc(doc(db, f.teamPath + '/players/p2'), {
                name: 'Synthetic substitute', number: '2', active: true
            }));
            const diagnostics = await boot(page, f.owner, {
                url: f.url.replace('track.', 'track-basketball.'), classicUsers: f.classicUsers
            });
            const points = id => page.locator(`[data-player="${id}"][data-stat="pts"][data-delta="2"]`);
            const score = page.locator('#score-line');
            await page.locator('[data-bench="p1"]').click();
            await page.locator('#start-stop').click();
            await expect(page.locator('#start-stop')).toHaveText('Pause');
            await page.evaluate(path => { window.__classicPrincipal.hold = { path }; }, f.teamPath + '/statTrackerConfigs/assigned');
            await points('p1').click();
            await expect.poll(() => page.evaluate(() => !!window.__classicPrincipal.settled)).toBe(true);
            try {
                await page.locator('#full-line-swap').click();
                await expect(points('p1')).toHaveCount(0);
                await expect(points('p2')).toBeVisible();
                await expect(score).toHaveText('4 — 3');
            } finally {
                await page.evaluate(reject => {
                    const gate = window.__classicPrincipal.settled;
                    if (reject) gate.reject(new Error('Synthetic freshness read failure'));
                    else gate.resolve();
                }, rejectRead);
            }

            if (rejectRead) {
                await expect(page.locator('#player-stat-status')).toContainText('Player stats unavailable');
                await expect(score).toHaveText('4 — 3');
            } else {
                await expect(score).toHaveText('6 — 3');
            }
            // The new lineup still accepts a fresh tap after either outcome.
            await points('p2').click();
            const expectedScore = rejectRead ? 6 : 8;
            await expect(score).toHaveText(`${expectedScore} — 3`);
            await page.locator('#finish-tab').click();
            await page.locator('#finish-save').click();
            await expect(page.getByText('Local tracker destination')).toBeVisible();
            expect(await f.fresh(f.path)).toMatchObject({ status: 'completed', homeScore: expectedScore, awayScore: 3 });
            expect((await f.fresh(f.path + '/aggregatedStats/p1')).stats).toMatchObject({
                pts: rejectRead ? 4 : 6, legacy: 8
            });
            expect((await f.fresh(f.path + '/aggregatedStats/p2')).stats.pts).toBe(2);
            expect((await f.fresh(f.path + '/privatePlayerStats/p1')).stats.effort).toBe(77);
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

for (const late of [true, false]) for (const target of ['opp1', 'opp2']) for (const key of ['pts', 'reb']) {
    test(`Active classic Beta opponent order: late=${late} ${target} ${key}`, async ({ page }) => {
        await withStandardFixture({ privateStats: true }, async f => {
            await privileged(db => updateDoc(doc(db, f.path), {
                'opponentStats.opp1.name': 'Red', 'opponentStats.opp2': { name: 'Blue', pts: 0 }
            }));
            const url = f.url.replace('track.', 'track-basketball.');
            const diagnostics = await boot(page, f.owner, { url, classicUsers: f.classicUsers });
            const score = page.locator('#score-line');
            const undo = page.locator('#undo-mini');
            const amount = key === 'pts' ? 2 : 1;
            const tap = (id, stat, delta) => page.locator(`[data-opp="${id}"][data-stat="${stat}"][data-delta="${delta}"]`).click();
            const totals = async () => {
                await expect(score).toHaveText(key === 'pts' ? '4 — 5' : '4 — 3');
                for (const id of ['opp1', 'opp2']) {
                    const pts = (id === 'opp1' ? 3 : 0) + (id === target && key === 'pts' ? 2 : 0);
                    const reb = id === target && key === 'reb' ? 1 : 0;
                    await expect(page.locator(`[data-opp-edit="${id}"] + div`)).toContainText(`PTS ${pts} · REB ${reb}`);
                }
            };
            await page.locator('[data-bench="p1"]').click();
            await page.locator('#start-stop').click();
            await page.locator('#opponents-tab').click();
            await tap('opp1', 'pts', 1);
            await page.locator('#live-tab').click();
            await page.evaluate(path => { window.__classicPrincipal.hold = { path }; }, f.teamPath + '/statTrackerConfigs/assigned');
            await page.locator('[data-player="p1"][data-stat="pts"][data-delta="1"]').click();
            await expect.poll(() => page.evaluate(() => !!window.__classicPrincipal.settled)).toBe(true);
            const release = () => page.evaluate(() => window.__classicPrincipal.settled.resolve());
            if (!late) {
                await release();
                await expect(score).toHaveText('5 — 4');
            }
            await undo.click();
            await undo.click();
            await page.locator('#opponents-tab').click();
            if (!late) await expect(score).toHaveText('4 — 3');
            await tap(target, key, amount);
            await tap('opp1', 'pts', 3);
            if (late) await release();
            await expect(score).toHaveText(key === 'pts' ? '4 — 8' : '4 — 6');
            await undo.click();
            await totals();
            const text = `Opp ${target === 'opp1' ? 'Red' : 'Blue'} ${key.toUpperCase()} +${amount}`;
            await expect(page.locator('#log-mobile p:first-child').filter({ hasText: /^Opp / })).toHaveText([text]);
            await page.locator('#finish-tab').click();
            await page.locator('#finish-save').click();
            await expect(page.getByText('Local tracker destination')).toBeVisible();
            expect(await f.fresh(f.path)).toMatchObject({
                homeScore: 4, awayScore: key === 'pts' ? 5 : 3,
                opponentStats: { [target]: { [key]: amount + (target === 'opp1' && key === 'pts' ? 3 : 0) } }
            });
            expect((await f.list(f.path + '/events')).filter(row => row.type === 'stat')).toEqual([
                expect.objectContaining({ text, playerId: target, statKey: key, value: amount, isOpponent: true })
            ]);
            await page.goto(url);
            await page.locator('[data-bench="p1"]').click();
            await page.locator('#opponents-tab').click();
            await totals();
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

for (const late of [false, true]) {
    test(`Active classic Beta keeps a removed play retired through Undo and reopen: late=${late}`, async ({ page }) => {
        await withStandardFixture({ privateStats: true }, async f => {
            const url = f.url.replace('track.', 'track-basketball.');
            const diagnostics = await boot(page, f.owner, { url, classicUsers: f.classicUsers });
            const score = page.locator('#score-line');
            const tap = n => page.locator(`[data-player="p1"][data-stat="pts"][data-delta="${n}"]`).click();
            await page.locator('[data-bench="p1"]').click();
            await page.locator('#start-stop').click();
            await tap(2);
            await expect(score).toHaveText('6 — 3');
            if (late) await page.evaluate(path => {
                window.__classicPrincipal.hold = { path };
            }, f.teamPath + '/statTrackerConfigs/assigned');
            await tap(3);
            if (late) await expect.poll(() => page.evaluate(() => !!window.__classicPrincipal.settled)).toBe(true);
            else await expect(score).toHaveText('9 — 3');
            await page.locator('#log-mobile > div').filter({ hasText: 'PTS +2' }).locator('button').click();
            await page.locator('#opponents-tab').click();
            await page.locator('[data-opp="opp1"][data-stat="pts"][data-delta="1"]').click();
            if (late) await page.evaluate(() => window.__classicPrincipal.settled.resolve());
            await expect(score).toHaveText('7 — 4');
            await page.locator('#undo-mini').click();
            await expect(score).toHaveText('7 — 3');
            await expect(page.locator('#log-mobile')).not.toContainText('PTS +2');
            await page.locator('#finish-tab').click();
            await page.locator('#finish-save').click();
            await expect(page.getByText('Local tracker destination')).toBeVisible();
            expect(await f.fresh(f.path)).toMatchObject({ homeScore: 7, awayScore: 3 });
            expect((await f.fresh(f.path + '/aggregatedStats/p1')).stats.pts).toBe(7);
            expect((await f.list(f.path + '/events')).filter(e => e.type === 'stat')).toEqual([
                expect.objectContaining({ playerId: 'p1', statKey: 'pts', value: 3 })
            ]);
            await page.goto(url);
            await expect(score).toHaveText('7 — 3');
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

for (const beta of [false, true]) for (const remove of [false, true]) {
    test(`Active classic ${beta ? 'Beta' : 'Standard'} signed counters survive ${remove ? 'Remove' : 'Undo'} and reopen`, async ({ page }) => {
        await page.setViewportSize({ width: remove ? 1280 : 390, height: 850 });
        await withStandardFixture({ privateStats: true }, async f => {
            const row = f.path + '/aggregatedStats/p1';
            await privileged(async db => {
                await updateDoc(doc(db, f.teamPath + '/statTrackerConfigs/assigned'), {
                    columns: ['PTS', 'DIFF', 'EFFORT'], scoringColumn: 'PTS'
                });
                await updateDoc(doc(db, row), { 'stats.diff': -1.25 });
                await updateDoc(doc(db, f.path), { 'opponentStats.opp1.diff': -0.5 });
            });
            const url = beta ? f.url.replace('track.', 'track-basketball.') : f.url;
            const diagnostics = await boot(page, f.owner, { url, classicUsers: f.classicUsers });
            const home = page.locator(beta ? '#live-players' : '#stat-p1-diff');
            const away = page.locator(beta ? '[data-opp-edit="opp1"] + div' : '#stat-opp1-diff');
            const reverse = async () => {
                if (beta) await page.locator('#live-tab').click();
                if (remove) await page.locator(beta ? '#log-mobile > div' : '#gameLog > div')
                    .filter({ hasText: 'DIFF' }).first().locator('button').click();
                else await page.locator(beta ? '#undo-mini' : '#undoLastBtn').click();
            };
            if (beta) await page.locator('[data-bench="p1"]').click();
            await page.locator(beta ? '#start-stop' : '#startBtn').click();
            await page.locator(beta ? '[data-player="p1"][data-stat="diff"]' :
                "[onclick=\"incrementStat('p1', 'diff', 1, false)\"]").click();
            await expect(home).toContainText('-0.25');
            await reverse();
            await expect(home).toContainText('-1.25');
            if (beta) await page.locator('#opponents-tab').click();
            await page.locator(beta ? '[data-opp="opp1"][data-stat="diff"]' :
                "[onclick=\"incrementStat('opp1', 'diff', 1, true)\"]").click();
            await expect(away).toContainText('0.5');
            await reverse();
            await expect(away).toContainText('-0.5');
            await page.locator(beta ? '#finish-tab' : '#finish-btn').click();
            await page.locator(beta ? '#finish-save' : '#finish-form button[type=submit]').click();
            await expect(page.getByText('Local tracker destination')).toBeVisible();
            expect((await f.fresh(row)).stats).toMatchObject({ pts: 4, diff: -1.25, legacy: 8 });
            expect(await f.fresh(f.path)).toMatchObject({ homeScore: 4, awayScore: 3, opponentStats: { opp1: { diff: -0.5 } } });
            await page.goto(url);
            if (beta) await page.locator('[data-bench="p1"]').click();
            await expect(home).toContainText('-1.25');
            await expect(away).toContainText('-0.5');
            expect(diagnostics.errors).toEqual([]);
        });
    });
}

for (const beta of [false, true]) {
    test(`Classic Finish ${beta ? 'Beta' : 'Standard'} reviews fresh totals and preserves notes through a retry`, async ({ page }) => {
        await withStandardFixture({ privateStats: true }, async f => {
            await boot(page, f.owner, { url: beta ? f.url.replace('track.html', 'track-basketball.html') : f.url, classicUsers: f.classicUsers });
            const open = page.locator(beta ? '#finish-tab' : '#finish-btn');
            const save = page.locator(beta ? '#finish-save' : '#finish-form button[type=submit]');
            const notes = page.locator(beta ? '#notes-final' : '#gameSummary');
            await open.click();
            await notes.fill('Reviewed');
            const row = f.path + '/aggregatedStats/p1';
            await patch(row, { 'stats.pts': 5 });
            await save.click();
            await expect(page.locator('#player-stat-status')).toHaveText('Check saved stats before continuing. Reload the game.');
            await expect(notes).toHaveValue('Reviewed');
            expect((await f.fresh(row)).stats.pts).toBe(5);
            expect((await f.fresh(f.path)).status).toBe('scheduled');
            await patch(row, { 'stats.pts': 4 });
            await save.dblclick();
            await expect.poll(() => f.fresh(f.path)).toMatchObject({ status: 'completed', summary: 'Reviewed', completedBy: f.owner });
            expect((await f.fresh(row)).stats.pts).toBe(4);
            expect((await f.fresh(f.path + '/privatePlayerStats/p1')).stats.effort).toBe(77);
        });
    });
}

const liveConfig = 'teams/team-1/statTrackerConfigs/config-1';
const livePlayer = gamePath + '/aggregatedStats/p1';
const livePrivate = gamePath + '/privatePlayerStats/p1';
const liveTap = "[onclick=\"incrementStat('p1', 'pts', 1, false)\"]";

for (const assignment of [' config-1 ', '  ', null, 'missing']) {
    test('Inline Live preserves the assignment and split across reload: ' + JSON.stringify(assignment), async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await seed(0);
        await patch(gamePath, { statTrackerConfigId: assignment, homeScore: 0 });
        await privileged(async db => {
            await setDoc(doc(db, liveConfig), {
                ...(assignment !== ' config-1 ' && { name: 'Basketball' }),
                baseType: 'Basketball', columns: ['PTS', 'EFFORT'],
                statDefinitions: [{ id: 'effort', acronym: 'EFFORT', scope: 'player', visibility: 'private' }]
            });
            await setDoc(doc(db, livePrivate), { stats: { effort: 0 } });
            await updateDoc(doc(db, livePlayer), { 'stats.extra': 7 });
            await setDoc(doc(db, gamePath + '/liveEvents/sparse'), { type: 'note', note: 'Retained note' });
        });
        const diagnostics = await boot(page, 'delegate');
        const button = page.locator(liveTap);
        await expect(page.locator('#home-score')).toHaveText('0');
        if (assignment === 'missing') {
            await expect(page.locator('#stat-status')).toContainText('unavailable');
            await expect(button).toBeDisabled();
            await page.evaluate(() => window.incrementStat('p1', 'pts', 1, false));
            await expect(page.locator('#home-score')).toHaveText('0');
            expect((await read(livePlayer)).stats).toEqual({ pts: 3, extra: 7 });
        } else {
            await expect(page.locator('#stat-p1-effort')).toHaveText('0');
            await expect(page.locator('#gameSummary')).toHaveValue('Retained note');
            await page.locator("[onclick=\"incrementStat('p1', 'effort', 1, false)\"]").click();
            await expect.poll(async () => (await read(livePrivate)).stats).toEqual({ effort: 1 });
            expect((await events()).map(e => e.type)).toEqual(['note']);
            await button.click();
            await expect.poll(async () => (await read(livePlayer)).stats).toEqual({ pts: 4, extra: 7 });
            await page.reload();
            await expect(page.locator('#stat-p1-effort')).toHaveText('1');
            await expect(page.locator('#stat-p1-pts')).toHaveText('4');
            await expect(page.locator('#home-score')).toHaveText('1');
        }
        expect(diagnostics.errors).toEqual([]);
    });
}

for (const change of ['config', 'winner', 'other', 'summary', 'note', 'late failure', 'same UID', 'rejection']) {
    test('Inline Live staged resume: ' + change, async ({ page }) => {
        await seed(21);
        await patch(gamePath, { statTrackerConfigId: '' });
        await page.addInitScript(() => {
            if (!sessionStorage.held) window.holdPage = 2;
            sessionStorage.held = 'yes';
        });
        const diagnostics = await boot(page);
        await page.waitForFunction(() => window.releasePage);
        await expect(page.locator('#stat-status')).toContainText('Loading');
        await expect(page.locator('#finish-btn')).toBeDisabled();
        await expect(page.locator('#gameLog .undo-log-btn')).toHaveCount(0);
        await page.evaluate(() => window.incrementStat('p1', 'pts', 1, false));
        await expect(page.locator('#home-score')).toHaveText('3');
        if (change === 'config') await patch(liveConfig, { scoringColumn: 'PTS' });
        if (change === 'winner' || change === 'other') {
            await privileged(db => setDoc(doc(db, 'teams/team-1/statTrackerConfigs/another'),
                { name: change === 'winner' ? 'A' : 'Z', baseType: 'Basketball', columns: ['REB'] }));
        }
        if (change === 'summary') {
            await page.locator('#gameSummary').evaluate(field => {
                field.value = 'Draft recap';
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        if (change === 'note' || change === 'late failure') {
            await page.fill('#live-note-input', 'Draft note');
            await page.click('#live-note-add');
            await expect(page.locator('#gameLog')).toContainText('Draft note');
        }
        if (change === 'same UID') {
            await page.evaluate(async () => {
                const { auth } = await import('/js/firebase.js?v=4433200');
                for (const observe of window.rawObservers) observe(auth.currentUser);
                window.hydrate(auth.currentUser);
            });
            await expect(page.locator(liveTap)).toBeEnabled();
        }
        await page.evaluate(reject => window.releasePage(reject), ['rejection', 'late failure', 'same UID'].includes(change));
        if (change === 'other' || change === 'same UID') {
            await expect(page.locator('#stat-status')).toBeEmpty();
            await expect(page.locator('#gameLog .undo-log-btn')).toHaveCount(21);
        } else {
            await expect(page.locator('#stat-status')).toHaveText(/unavailable|Check the stat configuration/);
            await expect(page.locator(liveTap)).toBeDisabled();
            await expect(page.locator('#gameLog')).not.toContainText('History');
            if (change === 'summary') await expect(page.locator('#gameSummary')).toHaveValue('Draft recap');
            if (change === 'note' || change === 'late failure') await expect(page.locator('#gameLog')).toContainText('Draft note');
        }
        await page.reload();
        await expect(page.locator('#gameLog .undo-log-btn')).toHaveCount(21);
        await expect(page.locator('#stat-status')).toBeEmpty();
        expect((await read(livePlayer)).stats).toEqual({ pts: 3 });
        expect((await events()).length).toBe(21);
        expect(diagnostics.errors).toEqual([]);
    });
}

for (const [role, who, allowed, profile = {}] of [
    ['owner', 'owner', true, { emailVerified: false }],
    ['selected', 'helper', true],
    ['confirmed', 'helper', true],
    ['verified staff', 'outsider', true, { email: 'classic-admin@example.test' }],
    ['platform', 'outsider', true, { isAdmin: true }],
    ['selected assistant', 'outsider', true],
    ['unverified alias', 'outsider', false, { email: 'classic-admin@example.test', emailVerified: false }],
    ...['assistant', 'parent', 'second parent', 'player', 'other coach', 'streamer', 'unselected', 'newcomer']
        .map(role => [role, 'outsider', false])
]) {
    test('Inline Live scoring access: ' + role, async ({ page }) => {
        await withStandardFixture({ role, privateStats: true, confirmed: role === 'confirmed' }, async f => {
            const uid = f[who];
            const url = f.url.replace('track.', 'track-live.');
            await patch(f.path, { liveClockMs: 60000, liveClockRunning: false });
            const path = f.path + '/aggregatedStats/p1';
            const before = await f.fresh(path);
            const diagnostics = await boot(page, uid, { url, classicUsers: f.classicUsers, profile });
            if (allowed) {
                const button = page.locator("[onclick=\"incrementStat('p1', 'reb', 1, false)\"]");
                await expect(button).toBeEnabled();
                await expect(page.locator('#stat-p1-effort')).toHaveText('77');
                await button.click();
                await expect.poll(async () => (await f.fresh(path)).stats).toEqual({ pts: 4, reb: 1, legacy: 8 });
                await page.reload();
                await expect(page.locator('#stat-p1-reb')).toHaveText('1');
                await expect(page.locator('#stat-p1-effort')).toHaveText('77');
            } else {
                if (role === 'unverified alias') {
                    await expect(page.locator('#stat-status')).toContainText('unavailable');
                    await expect(page.locator('#finish-btn')).toBeDisabled();
                    // Wait for the public control to mount, then verify it has no private total.
                    await expect(page.locator('#stat-p1-effort')).toHaveText('—');
                    await expect(page.locator(liveTap)).toBeDisabled();
                    await page.evaluate(() => window.incrementStat('p1', 'effort', 1, false));
                    await expect(page.locator('#stat-p1-effort')).toHaveText('—');
                } else {
                    await expect.poll(() => diagnostics.alerts.length).toBeGreaterThan(0);
                    await expect(page.locator(liveTap)).toHaveCount(0);
                }
                const db = env.authenticatedContext(uid, { email: profile.email || f.classicUsers[uid].email,
                    email_verified: profile.emailVerified ?? true }).firestore();
                await assertFails(getDocFromServer(doc(db, f.path + '/privatePlayerStats/p1')));
                await assertFails(updateDoc(doc(db, path), { 'stats.reb': 1 }));
                expect(await f.fresh(path)).toEqual(before);
                expect(await f.list(f.path + '/liveEvents')).toEqual([]);
            }
            expect((await f.fresh(f.path + '/privatePlayerStats/p1')).stats).toEqual({ effort: 77 });
            expect(diagnostics.errors).toEqual([]);
        });
    });
}
