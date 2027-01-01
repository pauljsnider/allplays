import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expect as browserExpect } from '@playwright/test';
import { startTrackerEntryBrowser } from '../helpers/tracker-launch-entry.js';
import { JSDOM } from 'jsdom';
import * as apps from '../../js/vendor/firebase-app.js';
import * as authSdk from '../../js/vendor/firebase-auth.js';
import * as functionsSdk from '../../js/vendor/firebase-functions.js';
import * as store from '../../js/vendor/firebase-firestore.js';
import { createBaseballLiveState, parseBaseballPeriodLabel } from '../../js/live-scorekeeping-baseball.js';
import { resolveTrackLiveClockResume } from '../../js/track-live-state.js';
import { buildLiveTrackerQueueStorageKey, buildLiveTrackerStateStorageKey, buildLiveTrackerPendingFinishStorageKey } from '../../js/live-tracker-queue.js';

const transport = vi.hoisted(() => ({
    db: null, auth: null, functions: null, calls: [], hook: null, noGameGrant: false,
    dispatch: async (kind, target, operation) => {
        transport.calls.push({ kind, target });
        const hook = transport.hook;
        const result = await operation();
        if (hook) await hook(kind, target, result);
        return result;
    }
}));

// Replace SDK bootstrap only. Both wrappers use the real legacy/app callable adapters.
vi.mock('../../js/firebase.js?v=4433200', async () => {
    const sdk = await import('../../js/vendor/firebase-firestore.js');
    const authSdk = await vi.importActual('../../js/vendor/firebase-auth.js');
    return {
        ...sdk, ...authSdk,
        get auth() { return transport.auth; },
        get db() { return transport.db; },
        get functions() { return transport.functions; },
        httpsCallable: (functions, name) => payload => transport.dispatch('grant', payload, async () => {
            const { httpsCallable } = await vi.importActual('../../js/vendor/firebase-functions.js');
            const data = transport.noGameGrant ? { teamId: payload.teamId } : payload;
            return httpsCallable(functions, name)(data);
        })
    };
});
vi.mock('../../js/firebase.js', async () => import('../../js/firebase.js?v=4433200'));
// db.js also imports the unrelated image Firebase bootstrap. Do not open production connections.
vi.mock('../../js/firebase-images.js?v=18', () => ({ imageStorage: null, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('../../js/vendor/firebase-firestore.js', async importOriginal => {
    const sdk = await importOriginal();
    return {
        ...sdk,
        getDoc: ref => transport.dispatch('doc', ref, () => sdk.getDoc(ref)),
        getDocFromServer: ref => transport.dispatch('game', ref, () => sdk.getDocFromServer(ref)),
        getDocsFromServer: ref => transport.dispatch('query', ref, () => sdk.getDocsFromServer(ref)),
        getCountFromServer: ref => transport.dispatch('count', ref, () => sdk.getCountFromServer(ref)),
        waitForPendingWrites: db => transport.dispatch('barrier', db, () => sdk.waitForPendingWrites(db))
    };
});

const requireFunctions = createRequire(new URL('../../functions/package.json', import.meta.url));
const project = 'demo-game-day-candidates';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const hub = process.env.FIREBASE_EMULATOR_HUB;
const loopback = /^(?:127\.0\.0\.1|localhost):\d+$/;
const prefix = 'tracker-' + randomUUID();
const teamId = prefix + '-local', peerId = prefix + '-peer', gameId = 'game', adjacent = 'another';
const team = 'teams/' + teamId, peer = 'teams/' + peerId, path = team + '/games/' + gameId;
const cfg = team + '/statTrackerConfigs/';
const uid = role => prefix + '-' + role;
const email = role => uid(role) + '@fixture.invalid';
const password = 'isolated-emulator-fixture';
const refusal = reason => ({ status: 'refused', reason });
const localBytes = new Map();
const history = ['events', 'liveEvents', 'aggregatedStats', 'privatePlayerStats', 'teamStats'];

describe.skipIf(process.env.GAME_DAY_CANDIDATES_EMULATOR !== '1')('tracker launch bindings against the shipped SDK and registered callable', () => {
    let adminApp, db, dom, functionsPort, app, web, react, generation, currentGame, now;
    const madeDocs = new Set();
    const madeUsers = new Set();
    const raw = () => ({ status: 'scheduled', date: now, homeScore: 0, awayScore: 0 });
    async function create(path, value) {
        await db.doc(path).create(value);
        madeDocs.add(path);
    }

    beforeAll(async () => {
        expect([authHost, firestoreHost, hub].every(host => loopback.test(host))).toBe(true);
        expect(process.env.GCLOUD_PROJECT).toBe(project);
        const { functions } = await (await fetch(`http://${hub}/emulators`)).json();
        expect(loopback.test(`${functions.host}:${functions.port}`)).toBe(true);
        functionsPort = functions.port;
        dom = new JSDOM('', { url: `http://${firestoreHost}` });
        vi.stubGlobal('XMLHttpRequest', dom.window.XMLHttpRequest);
        vi.stubGlobal('navigator', { onLine: true });
        vi.stubGlobal('localStorage', { getItem: key => localBytes.get(key) ?? null });
        const admin = requireFunctions('firebase-admin');
        adminApp = admin.initializeApp({ projectId: project }, prefix);
        db = adminApp.firestore();
        now = admin.firestore.Timestamp.now();
        const roles = ['owner', 'admin', 'coach', 'assistant-granted', 'assistant', 'selected', 'confirmed', 'parent',
            'second-parent', 'player', 'unrelated-coach', 'newcomer', 'spectator', 'unverified', 'platform-only'];
        await Promise.all(roles.map(async role => {
            await adminApp.auth().createUser({
                uid: uid(role), email: email(role), password,
                emailVerified: ['admin', 'coach', 'assistant-granted'].includes(role)
            });
            madeUsers.add(uid(role));
        }));
        await create(team, {
            ownerId: uid('owner'), isPublic: false, sport: 'Soccer',
            adminEmails: ['admin', 'coach', 'assistant-granted', 'unverified'].map(email),
            teamPermissions: { scorekeeping: { mode: 'selected', memberIds: [uid('selected')] } }
        });
        await create(peer, {
            ownerId: uid('unrelated-coach'), isPublic: false, sport: 'Soccer',
            teamPermissions: { scorekeeping: { mode: 'all_confirmed' } }
        });
        await create(path, raw());
        await create(team + '/games/' + adjacent, { ...raw(), sharedScheduleId: prefix + '-link', opponentTeamId: peerId });
        await create(peer + '/games/' + adjacent, { ...raw(), sharedScheduleId: prefix + '-link', opponentTeamId: teamId });
        await create(peer + '/games/' + adjacent + '/rsvps/' + uid('confirmed'), { response: 'confirmed' });
        await create('users/' + uid('parent'), { parentTeamIds: [teamId] });
        await create('users/' + uid('second-parent'), { parentTeamIds: [teamId] });
        await create('users/' + uid('player'), { teamIds: [teamId] });
        await create('users/' + uid('platform-only'), { isPlatformAdmin: true });
        currentGame = { teamId, gameId };
        await createClient('owner');
    }, 60_000);

    async function closeClient() {
        if (app) {
            try { await store.terminate(transport.db); }
            finally { await apps.deleteApp(app); app = null; }
        }
    }
    async function signIn(role) {
        generation++;
        if (role === 'signed-out') await authSdk.signOut(transport.auth);
        else await authSdk.signInWithEmailAndPassword(transport.auth, email(role), password);
    }
    async function createClient(role) {
        await closeClient();
        generation = 0;
        app = apps.initializeApp({ projectId: project, apiKey: 'emulator-only' }, prefix);
        transport.auth = authSdk.initializeAuth(app, { persistence: authSdk.inMemoryPersistence });
        authSdk.connectAuthEmulator(transport.auth, `http://${authHost}`, { disableWarnings: true });
        transport.db = store.initializeFirestore(app, { experimentalForceLongPolling: true });
        store.connectFirestoreEmulator(transport.db, '127.0.0.1', Number(firestoreHost.split(':')[1]));
        transport.functions = functionsSdk.getFunctions(app);
        functionsSdk.connectFunctionsEmulator(transport.functions, '127.0.0.1', functionsPort);
        await signIn(role);
        const { createWebTrackerLaunchVerifier } = await import('../../js/tracker-launch-web.js');
        const { createAppTrackerLaunchVerifier } = await import('../../apps/app/src/lib/adapters/legacyTrackerLaunch.ts');
        web = createWebTrackerLaunchVerifier(() => generation);
        react = createAppTrackerLaunchVerifier(() => generation);
    }

    afterEach(() => {
        transport.hook = null;
        transport.noGameGrant = false;
        transport.calls.length = 0;
        localBytes.clear();
    });
    afterAll(async () => {
        try {
            await closeClient();
            if (db) {
                const batch = db.batch();
                for (const path of madeDocs) batch.delete(db.doc(path));
                await batch.commit();
            }
            if (adminApp) {
                if (madeUsers.size) await adminApp.auth().deleteUsers([...madeUsers]);
                await adminApp.delete();
            }
        } finally {
            dom?.window.close();
            vi.unstubAllGlobals();
        }
    }, 60_000);

    async function both(input = currentGame) {
        const legacy = await web(input), app = await react(input);
        expect(app).toEqual(legacy);
        return legacy;
    }
    const control = () => ({
        status: 'verified', ...currentGame, recommended: 'simple', modes: ['simple', 'full']
    });

    it('boots the marked web document using server evidence, without starting play', async () => {
        const game = 'live-entry + &';
        const gamePath = team + '/games/' + game;
        const configPath = cfg + 'live-entry';
        await create(gamePath, { ...raw(), statTrackerConfigId: 'live-entry', sport: 'Soccer', isHome: false,
            opponentTeamId: peerId, opponentTeamName: 'Checked opponent', periods: [{ label: ' Tip ' }, 'Next'] });
        await create(configPath, { name: 'Fixture Basketball', baseType: 'Basketball', columns: ['Court-Score', 'REB'],
            scoringColumn: 'court-SCORE', periods: [] });
        for (let i = 0; i < 6; i++) await create(team + '/players/entry-' + i, {
            name: 'Fixture player ' + i, ...(i === 5 ? { num: 1 } : { number: i === 0 ? 0 : i + 1 })
        });
        const browser = await startTrackerEntryBrowser({
            project, authHost, firestoreHost, functionsPort, root: process.env.TRACKER_ENTRY_STAGED_DIR
        });
        const address = browser.origin + '/live-tracker.html#' + new URLSearchParams({ teamId, gameId: game, fromHub: '1' });
        const credentials = role => ({ email: email(role), password });
        const before = (await db.doc(gamePath).get()).data();
        const adjacentBefore = (await db.doc(team + '/games/' + adjacent).get()).data();
        const generated = ['events', 'liveEvents', 'aggregatedStats', 'privatePlayerStats'];
        try {
            for (const width of [390, 1280]) {
                const { page, close } = await browser.open({ width, credentials: credentials('owner'), init: () => {
                    window.SpeechRecognition = class {
                        start() {
                            window.fixtureSpeech = { recognition: this, result: this.onresult, end: this.onend, error: this.onerror };
                        }
                        stop() { window.fixtureSpeech.stopped = true; }
                    };
                } });
                try {
                    page.on('dialog', dialog => dialog.dismiss());
                    page.on('console', message => { if (message.type() === 'warning' && /^Failed to sync player stats/.test(message.text())) console.warn(message.text()); });
                    await page.goto(address);
                    const workspace = page.locator('#tracker-workspace');
                    await browserExpect(workspace).toBeVisible({ timeout: 35000 });
                    await browserExpect(page.locator('#game-subtitle')).toBeFocused();
                    await browserExpect(page.locator('#game-subtitle')).toContainText('Checked opponent');
                    await browserExpect(page.locator('#score-line')).toHaveText('0 — 0');
                    await browserExpect(page.locator('#period-chip')).toHaveText('Tip · 00:00');
                    await browserExpect(page.getByText('Add starters to begin', { exact: false }).first()).toBeVisible();
                    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
                    expect((await db.doc(gamePath).get()).data()).toEqual(before);
                    for (const name of generated) expect((await db.collection(gamePath + '/' + name).get()).size).toBe(0);
                    if (width === 1280) {
                        const mismatches = await page.evaluate(`(async () => {
                            const tracker = performance.getEntriesByType('resource').find(entry =>
                                new URL(entry.name).pathname === '/js/live-tracker.js');
                            const { resolveMarkedSetup } = await import(tracker.name);
                            const { splitPlayerStatsByVisibility } = await import('/js/stat-leaderboards.js');
                            const variants = ['A', 'z', 'ı', 'İ', 'ß', 'ẞ', 'ﬃ', 'ς', 'Σ', 'ſ', 'Å', 'K', '-', ' '];
                            const keyFor = (config, input) => {
                                const split = splitPlayerStatsByVisibility(config, { [input]: 2 });
                                return Object.keys({ ...split.publicStats, ...split.privateStats })[0];
                            };
                            const mismatches = [];
                            for (const prefix of ['a', 'in', 'point', 'court']) for (const a of variants) for (const b of variants) {
                                const column = prefix + a + b + 'z';
                                for (const second of ['REB', column.toUpperCase()]) {
                                    const config = { id: 'config', baseType: 'Basketball', columns: [column, second], scoringColumn: column };
                                    const source = column.toLowerCase();
                                    const button = column.toUpperCase().toLowerCase();
                                    const otherKeys = [second.toLowerCase(), second.toUpperCase().toLowerCase()];
                                    const key = keyFor(config, source);
                                    const scores = value => value.toUpperCase() === column.toUpperCase();
                                    const valid = Boolean(key) && source === button && key === keyFor(config, button)
                                        && scores(button) && !scores(second) && !scores(otherKeys[1])
                                        && !otherKeys.some(other => keyFor(config, other) === key);
                                    const accepted = Boolean(resolveMarkedSetup({ game: { statTrackerConfigId: 'config' }, configs: [config] }));
                                    if (valid !== accepted) mismatches.push({ column, second, valid, accepted });
                                }
                            }
                            return mismatches;
                        })()`);
                        expect(mismatches).toEqual([]);
                        const reservedMismatches = await page.evaluate(`(async () => {
                            const moduleUrl = path => performance.getEntriesByType('resource').find(entry =>
                                new URL(entry.name).pathname === path).name;
                            const { resolveMarkedSetup } = await import(moduleUrl('/js/live-tracker.js'));
                            const { db, doc, writeBatch } = await import(moduleUrl('/js/firebase.js'));
                            const { splitPlayerStatsByVisibility } = await import('/js/stat-leaderboards.js');
                            const ref = doc(db, 'fixtures/parse-only');
                            const mismatches = [];
                            for (const prefix of ['__', '_-', 'x__', '']) for (const suffix of ['__', '_-', 'x__', '']) {
                                for (const join of ['', '-', ' ', '.', '/']) for (const core of ['reb', 'count', 'pts', 'made', 'total']) {
                                    const field = (prefix + join + core + join + suffix).trim();
                                    for (const scoring of [true, false]) for (const privateStat of [true, false]) {
                                        const columns = scoring ? [field, 'AST'] : ['Court-Score', field];
                                        const config = { id: 'config', baseType: 'Basketball', columns, scoringColumn: columns[0],
                                            statDefinitions: columns.map(label => ({ label, id: label,
                                                visibility: privateStat && label === field ? 'private' : 'public' })) };
                                        const { publicStats, privateStats } = splitPlayerStatsByVisibility(config,
                                            Object.fromEntries([...columns, 'fouls'].map(label => [label.toLowerCase(), 0])));
                                        let acceptedBySdk = true;
                                        try {
                                            // set() synchronously parses both maps with the shipping SDK; never commit.
                                            const batch = writeBatch(db);
                                            batch.set(ref, { stats: publicStats });
                                            batch.set(ref, { stats: privateStats });
                                        } catch (error) {
                                            if (error.code !== 'invalid-argument') throw error;
                                            acceptedBySdk = false;
                                        }
                                        const accepted = Boolean(resolveMarkedSetup({ game: { statTrackerConfigId: 'config' }, configs: [config] }));
                                        if (accepted !== acceptedBySdk) mismatches.push({ field, scoring, privateStat });
                                    }
                                }
                            }
                            return mismatches;
                        })()`);
                        expect(reservedMismatches).toEqual([]);
                        await page.getByRole('button', { name: /auto.fill/i }).click();
                        const scores = page.locator('#live-players button[data-stat="court-score"][data-delta="2"]');
                        await browserExpect(scores).toHaveCount(5);
                        expect(await scores.evaluateAll(nodes => nodes.map(node => node.dataset.player)))
                            .toEqual(Array.from({ length: 5 }, (_, i) => 'entry-' + i));
                        await page.locator('#opponents-tab').click();
                        await browserExpect(page.locator('[data-opp-stat][data-stat="court-score"][data-delta="2"]')).toHaveCount(3);
                        await page.locator('#live-tab').click();
                        for (const button of await scores.all()) await browserExpect(button).toBeDisabled();
                        await page.getByRole('button', { name: 'Start', exact: true }).click();
                        await browserExpect(scores.first()).toBeEnabled();
                        await scores.first().click();
                        await browserExpect(page.locator('#score-line')).toHaveText('2 — 0');
                        await expect.poll(async () => (await db.doc(gamePath).get()).data().awayScore, { timeout: 15000 }).toBe(2);
                        await expect.poll(async () => (await db.doc(gamePath + '/aggregatedStats/entry-0').get()).data()?.stats.courtscore, { timeout: 15000 }).toBe(2);
                        const scoredEvents = async () => (await db.collection(gamePath + '/liveEvents').get()).docs
                            .map(doc => doc.data()).filter(row => row.statKey === 'court-score');
                        await expect.poll(scoredEvents, { timeout: 15000 }).toHaveLength(1);
                        expect((await db.doc(gamePath).get()).data().statTrackerConfigId).toBe('live-entry');
                        expect((await db.doc(team + '/games/' + adjacent).get()).data()).toEqual(adjacentBefore);

                        const voice = page.locator('#voice-note-btn');
                        await voice.click();
                        await page.evaluate(() => {
                            window.fixtureSpeech.result({ results: [[{ transcript: 'Current voice note' }]] });
                            window.fixtureSpeech.end();
                        });
                        await browserExpect(voice).toHaveText('Start voice note');
                        const notes = async () => (await db.collection(gamePath + '/liveEvents').get()).docs
                            .map(row => row.data()).filter(row => row.type === 'note').map(row => row.note);
                        await expect.poll(notes).toEqual(['Current voice note']);
                        await voice.click();
                        await page.evaluate(() => { location.hash = '#retired'; });
                        await browserExpect(page.getByRole('alert')).toHaveText('Could not verify this game.');
                        const detached = await page.evaluate(() => {
                            const speech = window.fixtureSpeech;
                            speech.result({ results: [[{ transcript: 'Late voice note' }]] });
                            speech.error({ error: 'network' });
                            speech.end();
                            return speech.stopped && [speech.recognition.onresult, speech.recognition.onerror,
                                speech.recognition.onend].every(handler => handler === null);
                        });
                        expect(detached).toBe(true);
                        await browserExpect(workspace).toBeHidden();
                        expect(await notes()).toEqual(['Current voice note']);
                    }
                } finally { await close(); }
            }
            for (const role of ['parent', 'signed-out']) {
                const { page, close } = await browser.open({ credentials: role === 'signed-out' ? null : credentials(role) });
                try {
                    await page.goto(address);
                    const alert = page.getByRole('alert');
                    await browserExpect(alert).toHaveText(role === 'parent' ? 'Tracking unavailable.' : 'Sign in to continue');
                    await browserExpect(alert).toBeFocused();
                    await browserExpect(page.locator('#tracker-workspace')).toBeHidden();
                } finally { await close(); }
            }
        } finally {
            await browser.close();
            for (const name of generated) {
                const rows = await db.collection(gamePath + '/' + name).get();
                await Promise.all(rows.docs.map(row => row.ref.delete()));
            }
            await db.doc(configPath).delete();
            await Promise.all(Array.from({ length: 6 }, (_, i) => db.doc(team + '/players/entry-' + i).delete()));
        }
    }, 150_000);

    it('keeps staged controls inert through unsafe inputs, changed records, and retired attempts', async () => {
        const game = 'entry-refusals';
        const gamePath = team + '/games/' + game;
        const configPath = cfg + game;
        const baseConfig = { name: 'Fixture config', baseType: 'Basketball', columns: ['PTS', 'REB'], scoringColumn: 'PTS' };
        const original = { ...raw(), date: new Date().toISOString().replace('Z', '+00:00'), statTrackerConfigId: game };
        await create(gamePath, original);
        await create(configPath, baseConfig);
        const browser = await startTrackerEntryBrowser({
            project, authHost, firestoreHost, functionsPort, root: process.env.TRACKER_ENTRY_STAGED_DIR
        });
        const mark = new URLSearchParams({ teamId, gameId: game, fromHub: '1' });
        const address = browser.origin + '/live-tracker.html#' + mark;
        const credentials = { email: email('owner'), password };
        async function withPage(run, init) {
            const { page, close } = await browser.open({ credentials, init });
            try { await run(page); } finally { await close(); }
        }
        async function refused(page, message, exit = 'Return to Game') {
            await browserExpect(page.getByRole('alert')).toHaveText(message, { timeout: 20000 });
            await browserExpect(page.getByRole('alert')).toBeFocused();
            await browserExpect(page.getByRole('link', { name: exit })).toBeVisible();
            expect((await page.getByRole('link', { name: exit }).boundingBox()).height).toBeGreaterThanOrEqual(44);
            await browserExpect(page.locator('#tracker-workspace')).toBeHidden();
            await browserExpect(page.locator('#tracker-workspace')).toHaveAttribute('inert', '');
        }
        try {
            await withPage(async page => {
                for (const suffix of ['?fromHub=0#' + mark, '#' + mark + '&teamId=another',
                    '#' + mark + '&trackerMode=full', '#' + mark.toString().replace('fromHub=1', '%66romHub=1'),
                    '#' + mark.toString().replace(game, 'sharedh_not-local'), '#' + mark.toString().replace(game, 'a%3Ab')]) {
                    await page.goto(browser.origin + '/blank');
                    await page.goto(browser.origin + '/live-tracker.html' + suffix);
                    await refused(page, 'Could not verify this game.', 'Return to Schedule');
                    expect(await page.evaluate(() => window.trackerFixtureReads)).toBeUndefined();
                }
                await page.route('**/js/tracker-arrival.js?v=*', route => route.abort());
                await page.goto(browser.origin + '/blank');
                await page.goto(address);
                await refused(page, 'Could not verify this game.', 'Return to Schedule');
            });
            for (const [columns, scoringColumn, periods] of [
                [['REB'], null], [['REB'], 'PTS'], [['Court-Score','Court Score'], 'Court-Score'],
                [['Court Score','Court-Score'], 'Court-Score'], [['PTS','pTs'], null], [['---'], '---'],
                [['time'], 'time'], [['fouls'], 'fouls'], [['PTS'], ['PTS']], [['PTS'], null, [{}]], [['Sayı', 'REB'], 'Sayı'], [['Straße', 'REB'], 'Straße'],
                [['PTS', 'P-T-S'], 'PTS'], [['SS', 'ß'], 'SS'], [['__score__', 'REB'], '__score__'], [['PTS', '__reb__'], 'PTS']
            ]) {
                await db.doc(configPath).set({ ...baseConfig, columns, scoringColumn, ...(periods ? { periods } : {}) });
                await withPage(async page => {
                    await page.goto(address);
                    await refused(page, 'Game changed.');
                    expect(await page.evaluate(() => window.trackerFixtureReads.some(({path}) => path?.endsWith('/players')))).toBe(false);
                });
            }
            await db.doc(configPath).set(baseConfig);
            const keys = [buildLiveTrackerQueueStorageKey, buildLiveTrackerStateStorageKey, buildLiveTrackerPendingFinishStorageKey]
                .map(key => key(teamId, game));
            await withPage(async page => {
                await page.goto(browser.origin + '/blank');
                for (const [i, key] of keys.entries()) {
                    const bytes = ['', 'not-json', '[]'][i];
                    await page.evaluate(([key, bytes]) => {
                        localStorage.clear();
                        localStorage.setItem(key, bytes);
                    }, [key, bytes]);
                    await page.goto(address);
                    await refused(page, 'Game changed.');
                    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(bytes);
                    await page.goto(browser.origin + '/blank');
                }
            });
            const holdRoster = () => {
                window.trackerFixtureRead = async (kind, path, result) => {
                    if (kind === 'getDocsFromServer' && path?.endsWith('/players') && !window.releaseRoster) {
                        await new Promise(resolve => { window.releaseRoster = resolve; });
                    }
                    return result;
                };
            };
            await withPage(async page => {
                for (const change of ['final', 'draft', 'retire']) {
                    await page.goto(browser.origin + '/blank');
                    await page.goto(address);
                    await page.waitForFunction(() => typeof window.releaseRoster === 'function');
                    await browserExpect(page.getByRole('status')).toHaveText('Checking game…');
                    await browserExpect(page.locator('#tracker-workspace')).toHaveAttribute('inert', '');
                    await page.keyboard.press('Tab');
                    expect(await page.evaluate(() => document.activeElement.closest('#tracker-workspace'))).toBeNull();
                    if (change === 'final') await db.doc(gamePath).update({ status: 'completed' });
                    if (change === 'draft') await page.evaluate(key => localStorage.setItem(key, 'late-bytes'), keys[0]);
                    if (change === 'retire') await page.evaluate(() => {
                        const href = location.href;
                        history.pushState({}, '', '#changed');
                        history.replaceState({}, '', href);
                    });
                    await page.evaluate(() => window.releaseRoster());
                    await refused(page, change === 'retire' ? 'Could not verify this game.' : 'Game changed.',
                        change === 'retire' ? 'Return to Schedule' : 'Return to Game');
                    if (change === 'draft') {
                        expect(await page.evaluate(key => localStorage.getItem(key), keys[0])).toBe('late-bytes');
                        await page.evaluate(key => localStorage.removeItem(key), keys[0]);
                    }
                    if (change === 'final') await db.doc(gamePath).set(original);
                }
            }, holdRoster);
            const originalTeam = (await db.doc(team).get()).data();
            const { page: coachPage, close: closeCoach } = await browser.open({ credentials: {
                email: email('coach'), password
            }, init: holdRoster });
            try {
                await coachPage.goto(address);
                await coachPage.waitForFunction(() => typeof window.releaseRoster === 'function');
                await db.doc(team).update({ adminEmails: originalTeam.adminEmails.filter(address => address !== email('coach')) });
                await coachPage.evaluate(() => window.releaseRoster());
                await refused(coachPage, 'Tracking unavailable.');
            } finally {
                await closeCoach();
                await db.doc(team).set(originalTeam);
            }
            for (const offline of [true, false]) {
                await withPage(async page => {
                    await page.goto(address);
                    await page.waitForFunction(() => typeof window.releaseRoster === 'function');
                    if (offline) {
                        await page.evaluate(() => {
                            Object.defineProperty(navigator, 'onLine', { value: false });
                            dispatchEvent(new Event('offline'));
                        });
                    }
                    await refused(page, 'Could not verify this game.');
                    await page.evaluate(() => window.releaseRoster());
                }, holdRoster);
            }

            // No reused promise: a new document sees the updated saved setup.
            await db.doc(configPath).set({ ...baseConfig, columns: ['POINTS'], scoringColumn: null, periods: ['First'] });
            await withPage(async page => {
                await page.goto(address);
                await browserExpect(page.locator('#tracker-workspace')).toBeVisible({ timeout: 30000 });
                await browserExpect(page.locator('#period-chip')).toHaveText('First · 00:00');
                await browserExpect(page.getByText('No bench', { exact: true }).first()).toBeVisible();
            });
            expect((await db.doc(gamePath).get()).data()).toEqual(original);
        } finally {
            await browser.close();
            await db.doc(configPath).delete();
        }
    }, 240_000);

    it('keeps a retired Finish from dispatching more writes, touching newer storage or navigating', async () => {
        const browser = await startTrackerEntryBrowser({
            project, authHost, firestoreHost, functionsPort, root: process.env.TRACKER_ENTRY_STAGED_DIR
        });
        const configPath = cfg + 'finish-config';
        await create(configPath, { name: 'Finish Basketball', baseType: 'Basketball', columns: ['PTS', 'REB'] });
        try {
            for (const scenario of ['success', 'rejection', 'current']) {
                const game = 'finish + & ' + scenario;
                const gamePath = team + '/games/' + game;
                const before = { ...raw(), sport: 'Basketball', statTrackerConfigId: 'finish-config' };
                await create(gamePath, before);
                const playerPath = team + '/players/finish-player';
                if (scenario === 'success') await create(playerPath, { name: 'Finish fixture', number: 1 });
                const { page, close } = await browser.open({ credentials: { email: email('owner'), password }, init: () => {
                    let calls = 0;
                    window.trackerFixtureTransactions = () => calls;
                    window.trackerFixtureTransaction = async run => {
                        calls++;
                        if (!window.fixtureHoldFinish || calls !== 1) return run();
                        const { reject, gate } = window.fixtureHoldFinish;
                        const result = reject ? undefined : await run();
                        window.fixtureFinishStarted = true;
                        try {
                            await gate;
                            if (reject) throw Object.assign(new Error('Fixture transport rejection'), { code: 'unavailable' });
                            return result;
                        } finally {
                            setTimeout(() => { window.fixtureFinishSettled = true; }, 0);
                        }
                    };
                } });
                const address = browser.origin + '/live-tracker.html#' + new URLSearchParams({ teamId, gameId: game, fromHub: '1' });
                const keys = [buildLiveTrackerStateStorageKey, buildLiveTrackerQueueStorageKey, buildLiveTrackerPendingFinishStorageKey]
                    .map(key => key(teamId, game));
                const unexpectedDialogs = [];
                page.on('dialog', async dialog => { unexpectedDialogs.push(dialog.message()); await dialog.dismiss(); });
                try {
                    await page.goto(address);
                    await browserExpect(page.locator('#tracker-workspace'), 'Finish ' + scenario).toBeVisible({ timeout: 35000 });
                    if (scenario !== 'current') await page.evaluate(reject => {
                        const gate = new Promise(resolve => { window.releaseFinish = resolve; });
                        window.fixtureHoldFinish = { reject, gate };
                    }, scenario === 'rejection');
                    await page.locator('#finish-tab').click();
                    await page.locator('#finish-save').click();
                    if (scenario === 'current') {
                        await page.waitForURL(url => url.pathname === '/game.html');
                        const params = await page.evaluate(`(async () => {
                            const { getUrlParams } = await import('/js/utils.js');
                            return getUrlParams();
                        })()`);
                        expect(params).toMatchObject({ teamId, gameId: game });
                        expect((await db.doc(gamePath).get()).data().status).toBe('completed');
                    } else {
                        await page.waitForFunction(() => window.fixtureFinishStarted);
                        await page.evaluate(() => { location.hash = '#retired'; });
                        await browserExpect(page.getByRole('alert')).toHaveText('Could not verify this game.');
                        await page.evaluate(keys => {
                            keys.forEach((key, i) => localStorage.setItem(key, 'newer-' + i));
                            window.releaseFinish();
                        }, keys);
                        await page.waitForFunction(() => window.fixtureFinishSettled);
                        expect(page.url()).toBe(address.split('#')[0] + '#retired');
                        expect(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys)).toEqual(['newer-0', 'newer-1', 'newer-2']);
                        expect(await page.evaluate(() => window.trackerFixtureTransactions())).toBe(1);
                        expect((await db.doc(gamePath).get()).data()).toEqual(before);
                    }
                    expect(unexpectedDialogs).toEqual([]);
                } finally {
                    await close();
                    for (const name of ['events', 'aggregatedStats', 'privatePlayerStats']) {
                        const rows = await db.collection(gamePath + '/' + name).get();
                        await Promise.all(rows.docs.map(row => row.ref.delete()));
                    }
                }
            }
        } finally {
            await browser.close();
            await db.doc(team + '/players/finish-player').delete();
            await db.doc(configPath).delete();
        }
    }, 150_000);

    it('matches exact-game grants and real rules across the role matrix', async () => {
        for (const role of ['owner', 'admin', 'coach', 'assistant-granted']) {
            await signIn(role);
            expect(await both(), role).toEqual(control());
        }
        for (const role of ['assistant', 'selected', 'parent', 'second-parent', 'player', 'unrelated-coach', 'newcomer',
            'spectator', 'unverified', 'platform-only', 'signed-out']) {
            await signIn(role);
            transport.calls.length = 0;
            expect(await both(), role).toEqual(refusal('denied'));
            expect(transport.calls.some(({ kind }) => ['game', 'query', 'count'].includes(kind)), role).toBe(false);
            if (['parent', 'selected'].includes(role)) {
                expect((await store.getDocFromServer(store.doc(transport.db, path))).exists()).toBe(true);
            }
        }
        await signIn('confirmed');
        const confirmedGame = { teamId: peerId, gameId: adjacent };
        expect(await both(confirmedGame)).toEqual(refusal('denied'));
        expect((await store.getDocFromServer(store.doc(transport.db, peer + '/games/' + adjacent))).exists()).toBe(true);
        await signIn('owner');
        transport.calls.length = 0;
        transport.noGameGrant = true;
        expect(await both()).toEqual(refusal('denied'));
        expect(transport.calls.filter(({ kind }) => kind === 'grant').map(({ target }) => target)).toEqual([currentGame, currentGame]);
        expect(transport.calls.some(({ kind }) => kind === 'game' || kind === 'query')).toBe(false);
        transport.noGameGrant = false;
        for (const patch of [{ active: false }, { archived: true }]) {
            await db.doc(team).update(patch);
            expect(await both()).toEqual(refusal('ineligible'));
            await db.doc(team).update({ active: true, archived: false });
        }
        expect(await both({ ...currentGame, gameId: 'not-stored' })).toEqual(refusal('ineligible'));
    }, 150_000);

    it('keeps the local stored side and ignores history in adjacent games', async () => {
        await signIn('owner');
        const local = { teamId, gameId: adjacent };
        const peerGame = { teamId: peerId, gameId: adjacent };
        expect(await both(local)).toMatchObject({ status: 'verified', ...local });
        await create(team + '/games/' + adjacent + '/events/fixture', {});
        expect(await both()).toEqual(control());
        expect(await both(local)).toEqual(refusal('ineligible'));
        await signIn('unrelated-coach');
        transport.calls.length = 0;
        expect(await both(peerGame)).toMatchObject({ status: 'verified', ...peerGame });
        const paths = transport.calls.filter(({ kind }) => kind === 'game').map(({ target }) => target.path);
        expect(new Set(paths)).toEqual(new Set([peer + '/games/' + adjacent]));
    }, 90_000);

    it('blocks each committed activity row and persisted 0–0 resume state, without mutation', async () => {
        await signIn('owner');
        const before = (await db.doc(path).get()).data();
        for (const col of history) {
            const row = path + '/' + col + '/fixture';
            await create(row, {});
            expect(await both(), col).toEqual(refusal('ineligible'));
            expect((await db.doc(row).get()).exists).toBe(true);
            await db.doc(row).delete();
        }
        const deleteField = requireFunctions('firebase-admin').firestore.FieldValue.delete;
        const { updateGame } = await import('../../js/db.js');
        const { updateLiveGameClockState, updateGameScore } = await import('../../apps/app/src/lib/scheduleService.ts');
        const capture = async (write, expectedPeriod) => {
            const savedBefore = (await db.doc(path).get()).data();
            await write();
            const saved = (await db.doc(path).get()).data();
            for (const col of history) expect((await db.collection(path + '/' + col).count().get()).data().count).toBe(0);
            expect(saved).toMatchObject({ homeScore: 0, awayScore: 0, status: 'scheduled' });
            if (expectedPeriod) {
                expect(resolveTrackLiveClockResume({ currentGame: saved })).toMatchObject({
                    currentPeriod: expectedPeriod, elapsed: 0, wasRunning: false
                });
            }
            expect(await both()).toEqual(refusal('ineligible'));
            expect((await db.doc(path).get()).data()).toEqual(saved);
            const signalKeys = Object.keys(saved).filter(key => !Object.hasOwn(savedBefore, key));
            expect(signalKeys.length).toBeGreaterThan(0);
            await db.doc(path).update(Object.fromEntries(signalKeys.map(key => [key, deleteField()])));
            expect((await db.doc(path).get()).data()).toEqual(savedBefore);
            return saved;
        };

        // Execute the real static tracker period handler and its deferred persistence callback.
        const tracker = readFileSync(new URL('../../track-live.html', import.meta.url), 'utf8');
        const source = name => tracker.match(new RegExp(`^ {8}function ${name}\\([\\s\\S]*?^ {8}\\}`, 'm'))?.[0];
        const handlers = ['updateBaseballPeriodFromLabel', 'handlePeriodSelection', 'createFootballLiveState',
            'scheduleBaseballStateSync', 'scheduleFootballStateSync'].map(source);
        expect(handlers.every(Boolean)).toBe(true);
        const selectPeriod = new Function('currentTeamId', 'currentGameId', 'period', 'updateGame',
            'createBaseballLiveState', 'parseBaseballPeriodLabel', `
                const homeScore = 0, awayScore = 0, currentGame = {}, liveSync = {}, callbacks = [];
                const baseball = period === 'B2';
                const gameState = { isRunning: false, isBaseballScorekeeping: baseball,
                    baseballState: createBaseballLiveState(), footballState: { possession: 'away', down: '3' } };
                const renderBaseballScorekeeping = () => {}, updateActivePeriodButtons = () => {},
                    updateVolleyballDisplay = () => {}, addLogEntry = () => {}, isFootballTrackingConfig = () => !baseball;
                const setTimeout = callback => callbacks.push(callback);
                const broadcastTrackerLiveEvent = () => { throw Error('Unexpected broadcast'); };
                ${handlers.join('\n')}
                handlePeriodSelection({ getAttribute: key => key === 'data-period' ? period : null });
                if (callbacks.length !== 1) throw Error('Expected exactly one stopped-state save');
                return callbacks[0]();
            `);
        expect((await capture(() => selectPeriod(teamId, gameId, 'Q2', updateGame, createBaseballLiveState, parseBaseballPeriodLabel), 'Q2'))
            .liveFootballState).toMatchObject({ possession: 'away', down: '3' });
        expect((await capture(() => selectPeriod(teamId, gameId, 'B2', updateGame, createBaseballLiveState, parseBaseballPeriodLabel), 'B2'))
            .liveBaseballState).toMatchObject({ inning: 2, half: 'bottom' });

        const clockUser = { uid: uid('owner') };
        const earlyGame = { ...raw(), sport: 'Soccer', date: new Date(Date.now() + 3 * 3600000) };
        expect((await capture(() => updateLiveGameClockState(teamId, gameId, {
            liveClockMs: 0, liveClockRunning: false, liveClockPeriod: 'H2', currentGame: earlyGame
        }, clockUser), 'H2')).liveClockUpdatedBy).toBe(clockUser.uid);
        expect((await capture(() => updateGameScore(teamId, gameId, { homeScore: 0, awayScore: 0 }, clockUser)))
            .scoreUpdatedBy).toBe(clockUser.uid);
        expect((await capture(() => updateGame(teamId, gameId, { liveLineup: { onCourt: ['fixture'], bench: [] } })))
            .liveLineup).toEqual({ onCourt: ['fixture'], bench: [] });
        expect(await both()).toEqual(control());
        expect((await db.doc(path).get()).data()).toEqual(before);
    }, 120_000);

    it('reads every ordered config, detects excluded nameless rows, and leaves saved setup and scores intact', async () => {
        await signIn('owner');
        const sample = { baseType: 'Soccer', columns: ['GOALS'] };
        const batch = db.batch();
        for (let i = 0; i <= 100; i++) {
            const id = String(i).padStart(3, '0');
            const address = cfg + id;
            batch.create(db.doc(address), { name: id, ...sample });
        }
        await batch.commit();
        for (let i = 0; i <= 100; i++) madeDocs.add(cfg + String(i).padStart(3, '0'));
        await db.doc(path).update({ statTrackerConfigId: '100' });
        expect(await both()).toEqual(control());
        // A verified missing assignment is distinct from an incomplete ordered result.
        await db.doc(path).update({ statTrackerConfigId: 'not-stored' });
        const nameless = cfg + 'nameless';
        await create(nameless, sample);
        expect(await both()).toEqual(refusal('unverifiable'));
        await db.doc(nameless).delete();
        expect(await both()).toEqual(refusal('missing-setup'));
        const { updateGame } = await import('../../js/db.js');
        await db.doc(path).update({ statTrackerConfigId: '099' });
        expect(await both()).toEqual(control());
        await updateGame(teamId, gameId, { location: 'Fixture field', statTrackerConfigId: '099' });
        expect((await db.doc(path).get()).data()).toMatchObject({
            location: 'Fixture field', statTrackerConfigId: '099', homeScore: 0, awayScore: 0
        });
        expect((await db.doc(cfg + '099').get()).data()).toMatchObject(sample);
        await db.doc(path).set(raw());
    }, 120_000);

    function holdNext(kind, predicate = () => true, reject = false) {
        let entered, release;
        const waiting = new Promise(resolve => { entered = resolve; });
        const held = new Promise(resolve => { release = resolve; });
        transport.hook = async (operation, ref) => {
            if (operation !== kind || !predicate(ref)) return;
            transport.hook = null;
            entered();
            await held;
            if (reject) throw Object.assign(new Error('Synthetic transport failure'), { code: 'unavailable' });
        };
        return { waiting, release };
    }

    it('creates one persisted counterpart from a marked Start without Auto-fill and preserves two scoring taps', async () => {
        const id = 'start-linked';
        const source = db.doc(team + '/games/' + id);
        const peers = db.collection(peer + '/games');
        const mirrors = () => peers.where('sharedScheduleOpponentGameId', '==', id).get();
        const data = { ...raw(), opponentTeamId: peerId, statTrackerConfigId: id };
        await create(source.path, data);
        await create(cfg + id, { name: 'Start Basketball', baseType: 'Basketball', columns: ['PTS'] });
        const playerPath = team + '/players/start-player';
        await create(playerPath, { name: 'Start fixture', number: 1 });
        await db.doc(peer).update({ ownerId: uid('owner') });
        const browser = await startTrackerEntryBrowser({
            project, authHost, firestoreHost, functionsPort, root: process.env.TRACKER_ENTRY_STAGED_DIR
        });
        try {
            const { page, close } = await browser.open({ credentials: { email: email('owner'), password } });
            try {
                page.on('dialog', dialog => dialog.dismiss());
                await page.goto(browser.origin + '/live-tracker.html#' + new URLSearchParams({ teamId, gameId: id, fromHub: '1' }));
                await browserExpect(page.locator('#tracker-workspace')).toBeVisible({ timeout: 35000 });
                expect((await source.get()).data()).toEqual(data);
                expect((await mirrors()).size).toBe(0);
                const starts = () => source.collection('liveEvents').where('type', '==', 'clock_start').get();
                expect((await starts()).size).toBe(0);
                await page.getByRole('button', { name: 'Start', exact: true }).click();
                await expect.poll(async () => (await starts()).size, { timeout: 15000 }).toBe(1);
                await expect.poll(async () => {
                    const saved = (await source.get()).data();
                    return !!saved.liveClockRunning && !!saved.liveLineup && !!saved.sharedScheduleOpponentGameId;
                }, { timeout: 15000 }).toBe(true);
                const linked = (await source.get()).data();
                expect((await mirrors()).docs.map(row => row.id)).toEqual([linked.sharedScheduleOpponentGameId]);
                expect(linked.sharedScheduleOpponentTeamId).toBe(peerId);
                await page.getByRole('button', { name: 'Pause', exact: true }).click();
                await expect.poll(async () => (await source.get()).data().liveClockRunning).toBe(false);
                await page.getByRole('button', { name: /auto.fill/i }).click();
                await expect.poll(async () => (await source.get()).data().liveLineup?.onCourt).toEqual(['start-player']);
                await page.locator('#live-tab').click();
                const score = page.locator('#live-players [data-stat="pts"][data-delta="2"]');
                await browserExpect(score).toBeEnabled();
                await page.evaluate(sourceTeamPath => {
                    let release;
                    const held = new Promise(resolve => { release = resolve; });
                    window.fixtureReleaseScore = release;
                    window.fixtureActiveTransactions = 0;
                    window.trackerFixtureTransaction = async run => {
                        window.fixtureActiveTransactions++;
                        try { return await run(); }
                        finally { window.fixtureActiveTransactions--; }
                    };
                    window.trackerFixtureRead = async (method, path, value) => {
                        if (method === 'getDoc' && path === sourceTeamPath && !window.fixtureScoreWaiting) {
                            window.fixtureScoreWaiting = true;
                            await held;
                        }
                        return value;
                    };
                }, team);
                try {
                    await score.click();
                    await page.waitForFunction(() => window.fixtureScoreWaiting);
                    await score.click();
                    await browserExpect(page.locator('#score-line')).toHaveText('4 — 0');
                    await expect.poll(async () => (await source.collection('aggregatedStats').doc('start-player').get()).data()?.stats.pts,
                        { timeout: 15000 }).toBe(4);
                } finally {
                    await page.evaluate(() => window.fixtureReleaseScore());
                }
                const mirror = peers.doc(linked.sharedScheduleOpponentGameId);
                await expect.poll(async () => [(await source.get()).data().homeScore, (await mirror.get()).data().awayScore],
                    { timeout: 15000 }).toEqual([4, 4]);
                await page.waitForFunction(() => window.fixtureActiveTransactions === 0);
                expect([(await source.get()).data().homeScore, (await mirror.get()).data().awayScore]).toEqual([4, 4]);
                await expect.poll(async () => (await source.collection('liveEvents').where('statKey', '==', 'pts').get()).size)
                    .toBe(2);

                // Drop the browser connection, not the emulator or the test reader.
                await page.context().setOffline(true);
                try {
                    const offlineSave = page.waitForEvent('console', {
                        predicate: message => message.text().includes('Failed to sync live scores:'),
                        timeout: 30000
                    });
                    await score.click();
                    await browserExpect(page.locator('#score-line')).toHaveText('6 — 0');
                    await score.click();
                    await browserExpect(page.locator('#score-line')).toHaveText('8 — 0');
                    await offlineSave;
                    expect((await source.get()).data().homeScore).toBe(4);
                } finally {
                    await page.context().setOffline(false);
                }
                // No more scoring actions: reconnect must persist the latest snapshot.
                await expect.poll(async () => [(await source.get()).data().homeScore, (await mirror.get()).data().awayScore],
                    { timeout: 15000 }).toEqual([8, 8]);
                await expect.poll(async () => (await source.collection('aggregatedStats').doc('start-player').get()).data()?.stats.pts,
                    { timeout: 15000 }).toBe(8);

            } finally {
                await close();
            }
        } finally {
            await browser.close();
            for (const row of (await mirrors()).docs) madeDocs.add(row.ref.path);
            for (const name of history) {
                for (const row of (await source.collection(name).get()).docs) madeDocs.add(row.ref.path);
            }
            await db.doc(peer).update({ ownerId: uid('unrelated-coach') });
        }
    }, 60_000);

    it('keeps the confirmed opponent until a marked Clear or replacement commits', async () => {
        const id = 'opponent-edit';
        const thirdId = prefix + '-opponent-edit-third';
        const source = db.doc(team + '/games/' + id);
        const mirror = db.doc(peer + '/games/' + id);
        const newMirrors = db.collection('teams/' + thirdId + '/games')
            .where('sharedScheduleOpponentGameId', '==', id);
        const sharedScheduleId = prefix + '-' + id;
        const original = { ...raw(), statTrackerConfigId: id, opponent: 'Original Rival',
            opponentTeamId: peerId, opponentTeamName: 'Original Rival', sharedScheduleId,
            sharedScheduleOpponentTeamId: peerId, sharedScheduleOpponentGameId: id };
        await create(source.path, original);
        await create(mirror.path, { ...raw(), opponentTeamId: teamId, sharedScheduleId,
            sharedScheduleOpponentTeamId: teamId, sharedScheduleOpponentGameId: id });
        await create(cfg + id, { name: 'Edit Basketball', baseType: 'Basketball', columns: ['PTS'] });
        await create('teams/' + thirdId, { name: 'Replacement Rival', ownerId: uid('owner'), sport: 'Basketball' });
        await db.doc(peer).update({ ownerId: uid('owner'), name: 'Original Rival' });
        const browser = await startTrackerEntryBrowser({
            project, authHost, firestoreHost, functionsPort, root: process.env.TRACKER_ENTRY_STAGED_DIR
        });
        try {
            const { page, close } = await browser.open({ credentials: { email: email('owner'), password } });
            try {
                await page.goto(browser.origin + '/live-tracker.html#' + new URLSearchParams({ teamId, gameId: id, fromHub: '1' }));
                await browserExpect(page.locator('#tracker-workspace')).toBeVisible({ timeout: 35000 });
                await page.locator('#opponents-tab').click();
                const link = page.locator('#opp-team-linked');
                const clear = page.locator('#opp-team-clear');
                const status = page.locator('#opp-team-save-status');
                const search = page.locator('#opp-team-search');
                // Stub unrelated public discovery; owned team queries still use Firestore.
                await page.route("**/listPublicTeams", route => route.fulfill({ json: { result: { teams: [] } } }));
                const replace = async () => {
                    await search.fill('');
                    await search.fill('Replacement Rival');
                    await page.locator('[data-opp-team="' + thirdId + '"]').click();
                };
                const unchanged = async () => {
                    expect((await source.get()).data()).toEqual(original);
                    expect((await mirror.get()).exists).toBe(true);
                    expect((await newMirrors.get()).size).toBe(0);
                    await browserExpect(link).toBeVisible();
                    await browserExpect(link).toContainText('Original Rival');
                };
                await unchanged();
                await page.evaluate(() => {
                    window.fixtureRejectedTransactions = 0;
                    window.trackerFixtureTransaction = async run => {
                        try { return await run(); }
                        catch (error) { window.fixtureRejectedTransactions++; throw error; }
                    };
                });
                await page.context().setOffline(true);
                try {
                    await clear.click();
                    await page.waitForFunction(() => window.fixtureRejectedTransactions > 0, null, { timeout: 30000 });
                } finally {
                    await page.context().setOffline(false);
                }
                await unchanged();
                await browserExpect(status).toHaveText(/could not clear/i);
                await browserExpect(clear).toBeEnabled();

                await db.doc(peer).update({ ownerId: uid('unrelated-coach') });
                await clear.click();
                await browserExpect(status).toHaveText(/could not clear/i);
                await unchanged();
                await replace();
                await browserExpect(status).toHaveText(/could not link/i);
                await unchanged();

                // A new selection supersedes the failed Clear; reconnect never
                // replays that older edit. Both linked schedules must agree.
                await db.doc(peer).update({ ownerId: uid('owner') });
                await replace();
                await browserExpect(link).toContainText('Replacement Rival', { timeout: 15000 });
                await browserExpect(status).toBeEmpty();
                const saved = (await source.get()).data();
                expect(saved.opponentTeamId).toBe(thirdId);
                expect((await mirror.get()).exists).toBe(false);
                const counterpart = (await newMirrors.get()).docs;
                expect(counterpart.map(row => row.id)).toEqual([saved.sharedScheduleOpponentGameId]);
                expect(counterpart[0].data().opponentTeamId).toBe(teamId);
                await clear.click();
                await browserExpect(link).toBeHidden();
                expect((await source.get()).data().opponentTeamId).toBeNull();
                expect((await newMirrors.get()).size).toBe(0);
            } finally {
                await close();
            }
        } finally {
            await browser.close();
            for (const row of (await newMirrors.get()).docs) madeDocs.add(row.ref.path);
            await db.doc(peer).update({ ownerId: uid('unrelated-coach'), name: requireFunctions('firebase-admin/firestore').FieldValue.delete() });
        }
    }, 90_000);

    it('rechecks the source when scoped mirror writes overlap or an opponent is cleared', async () => {
        await signIn('owner');
        const id = 'mirror-overlap';
        const source = db.doc(team + '/games/' + id);
        const peers = db.collection(peer + '/games');
        const mirrors = () => peers.where('sharedScheduleOpponentGameId', '==', id).get();
        const data = { ...raw(), opponentTeamId: peerId };
        await create(source.path, data);
        await db.doc(peer).update({ ownerId: uid('owner') });
        const { updateGame } = await import('../../js/db.js');
        const save = patch => updateGame(teamId, id, patch, { isCurrent: () => true });
        try {
            for (const clear of [false, true]) {
                await source.set(data);
                const hold = holdNext('doc', ref => ref.path === team);
                const lineup = { onCourt: [], bench: ['fixture'] };
                const delayed = save({ liveLineup: lineup });
                const settled = delayed.then(() => null, error => error);
                try {
                    await Promise.race([hold.waiting, settled.then(error => { throw error || Error('Expected mirror preparation'); })]);
                    await save(clear ? { opponentTeamId: null } : { liveClockRunning: true });
                } finally {
                    hold.release();
                    await settled;
                }
                expect(await settled).toBeNull();
                const saved = (await source.get()).data();
                expect(saved.liveLineup).toEqual(lineup);
                const rows = (await mirrors()).docs;
                for (const row of rows) madeDocs.add(row.ref.path);
                if (clear) {
                    expect(saved.opponentTeamId).toBeNull();
                    expect(saved.sharedScheduleOpponentGameId).toBeFalsy();
                    expect(rows).toHaveLength(0);
                } else {
                    expect(saved.liveClockRunning).toBe(true);
                    expect(rows.map(row => row.id)).toEqual([saved.sharedScheduleOpponentGameId]);
                    await rows[0].ref.delete();
                }
            }
        } finally {
            for (const row of (await mirrors()).docs) madeDocs.add(row.ref.path);
            await db.doc(peer).update({ ownerId: uid('unrelated-coach') });
        }
    }, 60_000);

    it.each([
        ['scores', { homeScore: 2, awayScore: 0 }, { homeScore: 4, awayScore: 0 }],
        ['clock', { liveClockRunning: true, liveClockMs: 100 }, { liveClockRunning: false, liveClockUpdatedAt: 200 }],
        ['lineup', { liveLineup: { onCourt: ['a'] } }, { liveLineup: { onCourt: ['a', 'b'] } }],
        ['opponent stats', { opponentStats: { pts: 0 } }, { opponentStats: { pts: 2 } }],
        ['opponent selection', { opponentTeamId: peerId, opponentTeamName: 'First' },
            { opponentTeamId: null, opponentTeamName: null }],
        ['denied mirror fallback', { homeScore: 2 }, { homeScore: 4 }],
        ['failed preparation', { homeScore: 2 }, { homeScore: 4 }]
    ])('preserves the latest scoped %s through a held save', async (kind, first, latest) => {
        await signIn('owner');
        const id = 'ordered-' + kind.replaceAll(' ', '-');
        const source = db.doc(team + '/games/' + id);
        const mirrors = () => db.collection(peer + '/games').where('sharedScheduleOpponentGameId', '==', id).get();
        const { updateGame } = await import('../../js/db.js');
        const current = generation;
        const scope = { isCurrent: () => generation === current };
        const save = patch => updateGame(teamId, id, patch, scope);
        const denied = kind === 'denied mirror fallback';
        const rejects = kind === 'failed preparation';
        await create(source.path, { ...raw(), opponentTeamId: peerId });
        await db.doc(peer).update({ ownerId: uid(denied ? 'unrelated-coach' : 'owner') });
        const hold = holdNext('doc', ref => ref.path === team, rejects);
        const older = save(first).then(() => null, error => error);
        let newer;
        try {
            await Promise.race([hold.waiting, older.then(error => { throw error || Error('Expected older save preparation'); })]);
            newer = save(latest).then(() => null, error => error);
            // An unrelated patch must still finish while this group is held.
            await save({ liveHasData: true });
            // Give an unordered newer write time to commit before releasing the older retry.
            let timer;
            try { await Promise.race([newer, new Promise(resolve => { timer = setTimeout(resolve, 1500); })]); }
            finally { clearTimeout(timer); }
        } finally {
            hold.release();
            await Promise.all([older, newer]);
            for (const row of (await mirrors()).docs) madeDocs.add(row.ref.path);
            await db.doc(peer).update({ ownerId: uid('unrelated-coach') });
        }
        if (rejects) expect(await older).toMatchObject({ code: 'unavailable' });
        else expect(await older).toBeNull();
        expect(await newer).toBeNull();
        const saved = (await source.get()).data();
        expect(saved).toMatchObject({ ...latest, liveHasData: true });
        if (kind === 'clock') expect(saved.liveClockMs).toBe(100);
        const rows = (await mirrors()).docs;
        if (denied || latest.opponentTeamId === null) {
            expect(rows).toHaveLength(0);
            expect(saved.sharedScheduleOpponentGameId).toBeFalsy();
        } else {
            expect(rows.map(row => row.id)).toEqual([saved.sharedScheduleOpponentGameId]);
            if ('homeScore' in latest) expect(rows[0].data().awayScore).toBe(latest.homeScore);
        }
    }, 30_000);

    it.each(['denied', 'retired', 'allowed'])('keeps all three schedules consistent on %s scoped replacement', async kind => {
        await signIn('owner');
        const id = 'mirror-replace-' + kind;
        const thirdId = prefix + '-replacement-' + kind;
        const thirdTeam = db.doc('teams/' + thirdId);
        const thirdGames = thirdTeam.collection('games');
        const source = db.doc(team + '/games/' + id);
        const previous = db.doc(peer + '/games/' + id);
        const link = { sharedScheduleId: prefix + '-' + id, sharedScheduleOpponentTeamId: peerId, sharedScheduleOpponentGameId: id };
        const data = { ...raw(), ...link, opponentTeamId: peerId };
        const oldMirror = { ...raw(), ...link, opponentTeamId: teamId, sharedScheduleOpponentTeamId: teamId };
        const unrelated = db.doc(peer + '/games/' + adjacent);
        const unrelatedBefore = (await unrelated.get()).data();
        await create(thirdTeam.path, { ownerId: uid(kind === 'allowed' ? 'owner' : 'unrelated-coach'), isPublic: true });
        await create(source.path, data);
        await create(previous.path, oldMirror);
        await db.doc(peer).update({ ownerId: uid('owner') });
        const { updateGame } = await import('../../js/db.js');
        const current = generation;
        const hold = kind === 'retired' ? holdNext('doc', ref => ref.path === team) : null;
        const save = updateGame(teamId, id, { opponentTeamId: thirdId }, { isCurrent: () => generation === current });
        const settled = save.then(() => null, error => error);
        try {
            if (hold) {
                try {
                    await Promise.race([hold.waiting, settled.then(error => { throw error || Error('Expected replacement preparation'); })]);
                    generation++;
                } finally {
                    hold.release();
                    await settled;
                }
            }
            expect(await settled).toBeNull();
            const saved = (await source.get()).data();
            const targets = (await thirdGames.get()).docs;
            for (const row of targets) madeDocs.add(row.ref.path);
            expect((await unrelated.get()).data()).toEqual(unrelatedBefore);
            if (kind === 'retired') {
                expect(saved).toEqual(data);
                expect((await previous.get()).data()).toEqual(oldMirror);
                expect(targets).toHaveLength(0);
            } else {
                expect(saved.opponentTeamId).toBe(thirdId);
                expect((await previous.get()).exists).toBe(false);
                if (kind === 'denied') {
                    expect(saved).toMatchObject({ sharedScheduleId: null,
                        sharedScheduleOpponentTeamId: null, sharedScheduleOpponentGameId: null });
                    expect(targets).toHaveLength(0);
                } else {
                    expect(targets.map(row => row.id)).toEqual([saved.sharedScheduleOpponentGameId]);
                    expect(saved.sharedScheduleOpponentTeamId).toBe(thirdId);
                    expect(targets[0].data()).toMatchObject({
                        sharedScheduleOpponentTeamId: teamId, sharedScheduleOpponentGameId: id
                    });
                }
            }
        } finally {
            await db.doc(peer).update({ ownerId: uid('unrelated-coach') });
        }
    }, 60_000);

    it('stops retired linked game writes after a held source team read and allows a fresh save', async () => {
        await signIn('owner');
        const sourceId = 'mirror-source';
        const peerGameId = 'mirror-peer';
        const source = db.doc(team + '/games/' + sourceId);
        const mirror = db.doc(peer + '/games/' + peerGameId);
        const sharedScheduleId = prefix + '-mirror-race';
        const sourceData = { ...raw(), location: 'Old location', opponentTeamId: peerId, sharedScheduleId,
            sharedScheduleOpponentTeamId: peerId, sharedScheduleOpponentGameId: peerGameId };
        const mirrorData = { ...raw(), location: 'Old location', opponentTeamId: teamId, sharedScheduleId,
            sharedScheduleOpponentTeamId: teamId, sharedScheduleOpponentGameId: sourceId };
        await create(source.path, sourceData);
        await create(mirror.path, mirrorData);
        await db.doc(peer).update({ ownerId: uid('owner') });
        try {
            const { updateGame } = await import('../../js/db.js');
            for (const reject of [false, true]) {
                const expectedGeneration = generation;
                const hold = holdNext('doc', ref => ref.path === team, reject);
                const lineup = { onCourt: ['fixture'], bench: [] };
                const old = updateGame(teamId, sourceId, { liveLineup: lineup }, {
                    isCurrent: () => generation === expectedGeneration
                });
                const settled = old.then(() => null, error => error);
                try {
                    await Promise.race([hold.waiting, settled.then(error => { throw error || Error('Mirror did not read source team'); })]);
                    expect((await source.get()).data()).toEqual(sourceData);
                    generation++;
                    await mirror.update({ location: 'Newer counterpart location' });
                } finally {
                    hold.release();
                    await settled;
                }
                expect((await source.get()).data()).toEqual(sourceData);
                expect((await mirror.get()).data()).toEqual({ ...mirrorData, location: 'Newer counterpart location' });
                const current = generation;
                await updateGame(teamId, sourceId, { location: sourceData.location, homeScore: 2, liveLineup: lineup }, {
                    isCurrent: () => generation === current
                });
                expect((await source.get()).data()).toMatchObject({ homeScore: 2, liveLineup: lineup });
                expect((await mirror.get()).data()).toMatchObject({ location: sourceData.location, awayScore: 2 });
                await source.set(sourceData);
                await mirror.set(mirrorData);
            }
        } finally {
            await db.doc(peer).update({ ownerId: uid('unrelated-coach') });
        }
    }, 60_000);

    it('links and detaches scoped mirrors atomically and leaves no counterpart on denied creation', async () => {
        await signIn('owner');
        const sourceId = 'mirror-create';
        const source = db.doc(team + '/games/' + sourceId);
        const peerGames = db.collection(peer + '/games');
        const unrelated = peerGames.doc(adjacent);
        const unrelatedBefore = (await unrelated.get()).data();
        await create(source.path, raw());
        const { updateGame } = await import('../../js/db.js');
        const current = generation;
        const scope = { isCurrent: () => generation === current };
        const link = () => updateGame(teamId, sourceId, { opponentTeamId: peerId }, scope);
        const peerIds = async () => (await peerGames.get()).docs.map(row => row.id);
        const before = await peerIds();
        const empty = async () => expect(await peerIds()).toEqual(before);
        const sourceRead = async () => (await source.get()).data();
        // Owner can write the source but not the other team's games.
        await link();
        await empty();
        expect((await sourceRead()).sharedScheduleOpponentGameId).toBeUndefined();

        await db.doc(peer).update({ ownerId: uid('owner') });
        let mirror;
        try {
            await link();
            const saved = await sourceRead();
            mirror = peerGames.doc(saved.sharedScheduleOpponentGameId);
            expect((await mirror.get()).data()).toMatchObject({
                sharedScheduleId: saved.sharedScheduleId, sharedScheduleOpponentGameId: sourceId,
                sharedScheduleOpponentTeamId: teamId
            });
            await updateGame(teamId, sourceId, { opponentTeamId: null }, scope);
            expect((await mirror.get()).exists).toBe(false);
            expect(await sourceRead()).toMatchObject({ sharedScheduleId: null,
                sharedScheduleOpponentTeamId: null, sharedScheduleOpponentGameId: null });
            await empty();
            expect((await unrelated.get()).data()).toEqual(unrelatedBefore);
        } finally {
            if (mirror) await mirror.delete();
            await db.doc(peer).update({ ownerId: uid('unrelated-coach') });
        }
    }, 60_000);

    it('fences held real snapshots, stale errors, role changes and offline reconnect', async () => {
        await signIn('owner');
        for (const verify of [web, react]) {
            for (const [kind, fail] of [['grant', false], ['game', true], ['query', false], ['count', true], ['barrier', false]]) {
                const hold = holdNext(kind, undefined, fail);
                const old = verify(currentGame);
                try {
                    await Promise.race([hold.waiting, old.then(result => { throw Error(JSON.stringify(result)); })]);
                    generation++;
                    expect(await verify(currentGame)).toEqual(control());
                } finally {
                    hold.release();
                }
                expect(await old).toEqual(refusal('obsolete'));
            }
            const game = holdNext('game');
            const oldGame = verify(currentGame);
            await game.waiting;
            try { await db.doc(path).update({ status: 'completed' }); }
            finally { game.release(); }
            expect(await oldGame).toEqual(refusal('changed'));
            await db.doc(path).set(raw());

            await signIn('admin');
            const grant = holdNext('grant');
            const oldGrant = verify(currentGame);
            await grant.waiting;
            try { await db.doc(team).update({ adminEmails: ['coach', 'assistant-granted', 'unverified'].map(email) }); }
            finally { grant.release(); }
            expect(await oldGrant).toEqual(refusal('denied'));
            await db.doc(team).update({ adminEmails: ['admin', 'coach', 'assistant-granted', 'unverified'].map(email) });
            await signIn('owner');

            const auth = holdNext('grant');
            const oldAuth = verify(currentGame);
            await auth.waiting;
            try {
                await signIn('parent');
                await signIn('owner');
                expect(await verify(currentGame)).toEqual(control());
            } finally {
                auth.release();
            }
            expect(await oldAuth).toEqual(refusal('obsolete'));

            await store.disableNetwork(transport.db);
            try { expect(await verify(currentGame)).toEqual(refusal('unverifiable')); }
            finally { await store.enableNetwork(transport.db); }
            expect(await verify(currentGame)).toEqual(control());
        }
        await createClient('parent');
        expect(await both()).toEqual(refusal('denied'));
        await createClient('owner');
        expect(await both()).toEqual(control());
    }, 180_000);

    it('uses the count after an empty query and never mistakes pending writes for a clean read', async () => {
        await signIn('owner');
        const row = path + '/events/late';
        const target = store.query(store.collection(transport.db, path + '/events'), store.limit(1));
        for (const verify of [web, react]) {
            const hold = holdNext('query', ref => store.queryEqual(ref, target));
            const launch = verify(currentGame);
            try {
                await Promise.race([hold.waiting, launch.then(result => { throw Error(JSON.stringify(result)); })]);
                await create(row, {});
            } finally {
                hold.release();
            }
            expect(await launch).toEqual(refusal('unverifiable'));
            expect((await db.doc(row).get()).exists).toBe(true);

            await store.disableNetwork(transport.db);
            let add, remove, expired;
            try {
                const pending = store.doc(transport.db, row);
                add = store.setDoc(pending, { local: true });
                remove = store.deleteDoc(pending);
                const cached = await store.getDocsFromCache(target);
                expect(cached.metadata.fromCache).toBe(true);
                expect(cached.empty).toBe(true);
                expect((await db.doc(row).get()).exists).toBe(true);
                // The real barrier must wait for pending writes, even if cache shows no rows.
                transport.calls.length = 0;
                expired = verify(currentGame);
                expect(await expired).toEqual(refusal('unverifiable'));
                expect(transport.calls.map(({ kind }) => kind)).toEqual(['barrier']);
            } finally {
                await store.enableNetwork(transport.db);
                await Promise.all([add, remove]);
            }
            expect((await db.doc(row).get()).exists).toBe(false);
            expect(await verify(currentGame)).toEqual(control());
        }
    }, 100_000);

    it('rejects same-ID setup edits under held ordered reads even with unchanged mode', async () => {
        await signIn('owner');
        const id = 'held-setup';
        const config = db.doc(cfg + id);
        const original = { name: id, baseType: 'Soccer', columns: ['GOALS'] };
        await create(cfg + id, original);
        await db.doc(path).update({ statTrackerConfigId: id });
        try {
            for (const verify of [web, react]) {
                const ordered = store.query(store.collection(transport.db, cfg.slice(0, -1)), store.orderBy('name'));
                const hold = holdNext('query', ref => store.queryEqual(ref, ordered));
                const launch = verify(currentGame);
                try {
                    await Promise.race([hold.waiting, launch.then(result => { throw Error(JSON.stringify(result)); })]);
                    await config.update({ columns: ['GOALS', 'SAVES'] });
                } finally {
                    hold.release();
                }
                expect(await launch).toEqual(refusal('changed'));
                expect(await verify(currentGame)).toEqual(control());
                await config.update({ columns: original.columns });
            }
        } finally {
            await db.doc(path).set(raw());
            await config.delete();
        }
    }, 90_000);

    it('detects a basketball draft arriving during the real SDK read and never edits the bytes', async () => {
        await signIn('owner');
        await db.doc(team).update({ sport: 'Basketball' });
        try {
            for (const verify of [web, react]) {
                for (const mode of ['basketball', 'sideline']) {
                    const key = buildLiveTrackerQueueStorageKey(teamId, gameId);
                    const target = store.query(store.collection(transport.db, path + '/liveEvents'), store.limit(1));
                    const hold = holdNext('count', ref => store.queryEqual(ref, target));
                    const pending = verify({ ...currentGame, mode });
                    try {
                        await Promise.race([hold.waiting, pending.then(result => { throw Error(JSON.stringify(result)); })]);
                        localBytes.set(key, '{}');
                    } finally {
                        hold.release();
                    }
                    expect(await pending).toEqual(refusal('ineligible'));
                    expect(localBytes.get(key)).toBe('{}');
                    localBytes.delete(key);
                    expect(await verify({ ...currentGame, mode })).toMatchObject({ status: 'verified' });
                }
            }
        } finally {
            await db.doc(team).update({ sport: 'Soccer' });
        }
    }, 120_000);
});
