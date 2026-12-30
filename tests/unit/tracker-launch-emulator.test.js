import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import * as apps from '../../js/vendor/firebase-app.js';
import * as authSdk from '../../js/vendor/firebase-auth.js';
import * as functionsSdk from '../../js/vendor/firebase-functions.js';
import * as store from '../../js/vendor/firebase-firestore.js';
import { createBaseballLiveState, parseBaseballPeriodLabel } from '../../js/live-scorekeeping-baseball.js';
import { resolveTrackLiveClockResume } from '../../js/track-live-state.js';
import { buildLiveTrackerQueueStorageKey } from '../../js/live-tracker-queue.js';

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
    const sdk = await vi.importActual('../../js/vendor/firebase-firestore.js');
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
