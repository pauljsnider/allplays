// @vitest-environment jsdom
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as apps from '../../js/vendor/firebase-app.js';
import * as auth from '../../js/vendor/firebase-auth.js';
import * as store from '../../js/vendor/firebase-firestore.js';
import * as functions from '../../js/vendor/firebase-functions.js';

const binding = vi.hoisted(() => ({ app: null, db: null, auth: null, functions: null, native: false, enabled: true, read: null, calls: [] }));
vi.mock('../../js/vendor/firebase-firestore.js', async importOriginal => {
    const sdk = await importOriginal();
    async function read(kind, source, operation) {
        const result = await operation(source);
        binding.calls.push({ kind, source });
        const hold = binding.read;
        if (hold) await hold(kind, source);
        return result;
    }
    return {
        ...sdk,
        getDocFromServer: ref => read('document', ref, sdk.getDocFromServer),
        getDocsFromServer: query => read('page', query, sdk.getDocsFromServer),
        getCountFromServer: query => read('count', query, sdk.getCountFromServer)
    };
});
vi.mock('../../js/firebase.js', async () => ({
    ...await vi.importActual('../../js/vendor/firebase-firestore.js'),
    ...await vi.importActual('../../js/vendor/firebase-auth.js'),
    ...await vi.importActual('../../js/vendor/firebase-functions.js'),
    get app() { return binding.app; },
    get db() { return binding.db; },
    get auth() { return binding.auth; },
    get functions() { return binding.functions; },
    storage: null, appCheckReady: Promise.resolve()
}));
vi.mock('../../js/firebase.js?v=4433200', () => import('../../js/firebase.js'));
vi.mock('../../js/firebase-images.js?v=18', () => ({ imageStorage: null, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('../../apps/app/src/lib/firebaseAuthRuntime', async () => ({
    ...await vi.importActual('../../js/vendor/firebase-auth.js'),
    get auth() { return binding.auth; }
}));
vi.mock('@capacitor-firebase/authentication', () => ({
    FirebaseAuthentication: { addListener: async () => ({ remove: async () => {} }),
        getCurrentUser: async () => ({ user: binding.auth.currentUser }) }
}));
vi.mock('@capacitor/core', async importOriginal => {
    const original = await importOriginal();
    return { ...original, Capacitor: { ...original.Capacitor,
        isNativePlatform: () => binding.native, getPlatform: () => binding.native ? 'android' : 'web'
    } };
});
vi.mock('../../apps/app/src/lib/launchFeatures', async importOriginal => ({
    ...await importOriginal(),
    get STANDARD_BASEBALL_LIVE_ENABLED() { return binding.enabled; }
}));

// Keep Watch and aggregates connected while holding just one real SDK mutation.
async function holdableFirestorePort(upstreamHost) {
    let gate;
    const proxy = createServer(async (incoming, downstream) => {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        if (gate && incoming.method === 'POST' && incoming.url.includes('/Write/channel') &&
            [...new URLSearchParams(body.toString()).values()].some(value => value.includes(gate.path))) {
            const match = gate;
            gate = undefined;
            match.received();
            await match.hold;
        }
        const upstream = request('http://' + upstreamHost, {
            path: incoming.url, method: incoming.method, agent: false,
            headers: { ...incoming.headers, host: upstreamHost, connection: 'close' }
        }, response => {
            downstream.writeHead(response.statusCode, response.headers);
            response.pipe(downstream);
        });
        upstream.on('error', () => { if (!downstream.destroyed) downstream.destroy(); });
        downstream.on('close', () => upstream.destroy());
        upstream.end(body);
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    return {
        port: proxy.address().port,
        holdWrite(path) {
            let received, release, timeout;
            const captured = new Promise(resolve => { received = resolve; });
            const hold = new Promise(resolve => { release = resolve; });
            gate = { path, received, hold };
            const ready = Promise.race([captured, new Promise((_, reject) => {
                timeout = setTimeout(() => reject(Error('SDK mutation was not captured')), 8000);
            })]).finally(() => clearTimeout(timeout));
            return { ready, release() { gate = undefined; release(); } };
        },
        async close() {
            const closed = once(proxy, 'close');
            proxy.close();
            proxy.closeAllConnections();
            await closed;
        }
    };
}

const project = 'demo-allplays';
const host = /^(?:127\.0\.0\.1|localhost):\d+$/;
const requireFunctions = createRequire(resolve('functions/package.json'));
const base = 'standard-baseball-' + randomUUID();
const uid = base + '-staff', guest = base + '-guest';
const team = 'teams/' + base, game = team + '/games/fixture';
const feed = game + '/liveEvents';
const state = { inning: 8, half: 'top', balls: 2, strikes: 1, outs: 2,
    bases: { first: true, second: false, third: true } };
const unavailable = 'Live situation unavailable';
const confirmed = 'Top 8 · 2 balls · 1 strike · 2 outs · Bases: 1, 3';

describe.skipIf(process.env.STANDARD_BASEBALL_EMULATOR !== '1')('mounted Standard with the vendored Auth and Firestore SDK', () => {
    let adminApp, db, StandardTracker, now, proxy;
    const madeDocs = new Set(), madeUsers = new Set();
    const identity = id => ({ email: id + '@fixture.invalid', password: 'isolated-demo-fixture', uid: id });
    async function create(path, data) {
        await db.doc(path).create(data);
        madeDocs.add(path);
    }
    const signIn = id => {
        const { email, password } = identity(id);
        return auth.signInWithEmailAndPassword(binding.auth, email, password);
    };
    beforeAll(async () => {
        const { FIREBASE_AUTH_EMULATOR_HOST: a, FIRESTORE_EMULATOR_HOST: f, FIREBASE_EMULATOR_HUB: hub } = process.env;
        expect([a, f, hub].every(value => host.test(value))).toBe(true);
        expect(process.env.GCLOUD_PROJECT).toBe(project);
        const servers = await (await fetch('http://' + hub + '/emulators')).json();
        expect(servers.auth.host + ':' + servers.auth.port).toBe(a);
        expect(servers.firestore.host + ':' + servers.firestore.port).toBe(f);
        const callable = servers.functions.host + ':' + servers.functions.port;
        expect(host.test(callable)).toBe(true);
        // An accidental fallback must not open a non-local service.
        proxy = await holdableFirestorePort(f);
        const realFetch = globalThis.fetch;
        vi.stubGlobal('fetch', (...args) => {
            const url = new URL(args[0]?.url ?? args[0]);
            // Existing hosted staff discovery can hedge its callable through
            // HTTP. Keep that exact demo-project endpoint on the same emulator.
            if (url.href === 'https://us-central1-' + project + '.cloudfunctions.net/listManagedTeams' &&
                args[1]?.method === 'POST') {
                return realFetch('http://' + callable + '/' + project + '/us-central1/listManagedTeams', args[1]);
            }
            if (![a, f, callable, '127.0.0.1:' + proxy.port].includes(url.host)) throw Error('Non-emulator request blocked');
            return realFetch(...args);
        });
        vi.stubGlobal('React', React);
        const admin = requireFunctions('firebase-admin');
        const { Timestamp } = requireFunctions('firebase-admin/firestore');
        adminApp = admin.initializeApp({ projectId: project }, base);
        db = adminApp.firestore();
        now = Timestamp.now();
        for (const id of [uid, guest]) {
            await adminApp.auth().createUser({ ...identity(id), emailVerified: true });
            madeUsers.add(id);
            await create('users/' + id, {});
        }
        await create(team, { ownerId: uid, name: 'Fixture team', isPublic: true, sport: 'Baseball' });
        await create(game, {
            type: 'game', date: now, status: 'scheduled', opponent: 'Fixture opponent',
            homeScore: 0, awayScore: 0, statTrackerConfigId: 'fixture', period: 'T8',
            opponentStats: { opponent: { name: 'Fixture visitor', number: '2', '1b': 0 } }
        });
        await create(team + '/players/player', { name: 'Fixture player', number: '1' });
        await create(team + '/statTrackerConfigs/fixture', { name: 'Fixture Standard', baseType: 'Baseball', columns: ['1B'] });
        await create(feed + '/first', { type: 'baseball', period: 'T8', baseballState: state, createdAt: now });
        binding.app = apps.initializeApp({ projectId: project, apiKey: 'fixture-only' });
        binding.auth = auth.initializeAuth(binding.app, { persistence: auth.inMemoryPersistence });
        auth.connectAuthEmulator(binding.auth, 'http://' + a, { disableWarnings: true });
        binding.db = store.initializeFirestore(binding.app, { experimentalForceLongPolling: true });
        store.connectFirestoreEmulator(binding.db, '127.0.0.1', proxy.port);
        binding.functions = functions.getFunctions(binding.app);
        functions.connectFunctionsEmulator(binding.functions, servers.functions.host, servers.functions.port);
        ({ StandardTracker } = await import('../../apps/app/src/pages/StandardTracker.tsx'));
    }, 60_000);

    afterEach(() => {
        cleanup();
        binding.enabled = true;
        binding.calls.length = 0;
        binding.read = null;
        binding.native = false;
        localStorage.clear();
    });
    afterAll(async () => {
        try {
            if (binding.db) await store.terminate(binding.db);
            if (binding.app) await apps.deleteApp(binding.app);
            if (db) {
                const batch = db.batch();
                for (const path of madeDocs) batch.delete(db.doc(path));
                await batch.commit();
            }
            for (const id of madeUsers) await adminApp.auth().deleteUser(id);
            if (adminApp) await adminApp.delete();
        } finally { await proxy?.close(); vi.unstubAllGlobals(); }
    }, 60_000);

    async function mount({ native = false, id = uid, nativeId = id } = {}) {
        const { user } = await signIn(id);
        binding.native = native;
        if (native) localStorage.setItem('allplays-native-auth-session', JSON.stringify({ uid: nativeId, provider: 'native-plugin' }));
        const route = '/schedule/' + base + '/fixture/track';
        return render(React.createElement(MemoryRouter, { initialEntries: [route] },
            React.createElement(Routes, null, React.createElement(Route, {
                path: '/schedule/:teamId/:eventId/track',
                element: React.createElement(StandardTracker, { auth: { user } })
            }))));
    }
    const find = text => screen.findByText(text, {}, { timeout: 22_000 });
    const grid = name => screen.findByTestId('standard-tracker-' + name, {}, { timeout: 10_000 });
    async function counts(eventCount, liveCount) {
        await waitFor(async () => {
            expect((await db.collection(game + '/events').get()).size).toBe(eventCount);
            expect((await db.collection(feed).get()).size).toBe(liveCount);
        }, { timeout: 8000 });
    }

    it.each([false, true])('reviews the same real situation without adding or locking any writes (native=%s)', async native => {
        await mount({ native });
        await find(confirmed);
        const paths = binding.calls.filter(call => call.kind === 'document').map(call => call.source.path);
        expect(paths).toEqual(expect.arrayContaining([game, team + '/statTrackerConfigs/fixture']));
        const authority = store.query(store.collection(binding.db, game + '/teamStats'),
            store.orderBy(store.documentId()), store.limit(1));
        const ordered = store.query(store.collection(binding.db, feed), store.orderBy('createdAt', 'desc'),
            store.orderBy(store.documentId(), 'desc'), store.limit(20));
        expect(binding.calls.some(({ kind, source }) => kind === 'count' && store.queryEqual(source, authority))).toBe(true);
        expect(binding.calls.some(({ kind, source }) => kind === 'page' && store.queryEqual(source, ordered))).toBe(true);
        const teamGrid = await grid('grid');
        const awayGrid = await grid('opponent-grid');
        expect(screen.getByText(confirmed).compareDocumentPosition(teamGrid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        for (const section of [teamGrid, awayGrid]) {
            fireEvent.click(await within(section).findByRole('button', { name: /1B/i }));
            await find(unavailable);
            await counts(1, 1);
            await waitFor(() => expect(screen.getByRole('button', { name: 'Undo last' }).disabled).toBe(false));
            fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
            await counts(0, 1);
        }
        expect(screen.queryByText(confirmed)).toBeNull();
        const later = delta => now.constructor.fromMillis(now.toMillis() + delta);
        try {
            await create(feed + '/score', { type: 'score_update', period: 'H1', createdAt: later(2) });
            await create(feed + '/older', { type: 'baseball', baseballState: state, createdAt: later(-1) });
            await db.doc(feed + '/first').delete();
            const prefix = store.query(store.collection(binding.db, feed), store.orderBy('createdAt', 'desc'),
                store.orderBy(store.documentId(), 'desc'), store.endAt(store.Timestamp.fromMillis(now.toMillis() - 1), 'older'),
                store.limit(20));
            await waitFor(() => expect(binding.calls.some(({ kind, source }) =>
                kind === 'count' && store.queryEqual(source, prefix))).toBe(true), { timeout: 8000 });
            expect(screen.getByText(unavailable)).toBeTruthy();
            await create(feed + '/newer', { type: 'baseball', baseballState: { ...state, balls: 3 }, createdAt: later(1) });
            await find('Top 8 · 3 balls · 1 strike · 2 outs · Bases: 1, 3');
        } finally {
            cleanup();
            for (const id of ['score', 'older', 'newer']) await db.doc(feed + '/' + id).delete();
            await db.doc(feed + '/first').set({ type: 'baseball', period: 'T8', baseballState: state, createdAt: now });
        }
        await mount({ native });
        await find(confirmed);
    }, 45_000);

    const firstPlayCases = [false, true].flatMap(native =>
        [0, 19, 20, 21].flatMap(size => ['none', 'save', 'undo'].flatMap(action =>
            (action === 'none' ? ['grid'] : ['grid', 'opponent-grid']).map(side => ({ native, size, action, side })))));
    it.each(firstPlayCases)('first play after $size neutral rows: $action $side native=$native', async ({ native, size, action, side }) => {
        const first = db.doc(feed + '/first');
        const play = (await first.get()).data();
        const neutral = Array.from({ length: size }, (_, i) => db.doc(feed + '/neutral-' + i));
        const batch = db.batch();
        batch.delete(first);
        neutral.forEach((ref, i) => batch.set(ref, {
            type: i % 2 ? 'clock_sync' : 'score_update', period: 'H1',
            createdAt: now.constructor.fromMillis(now.toMillis() - size + i)
        }));
        await batch.commit();
        try {
            await mount({ native });
            await find(unavailable);
            let undo;
            if (action !== 'none') {
                fireEvent.click(await within(await grid(side)).findByRole('button', { name: /1B/i }));
                await counts(1, size);
                undo = screen.getByRole('button', { name: 'Undo last' });
                await waitFor(() => expect(undo.disabled).toBe(false));
                if (action === 'undo') {
                    fireEvent.click(undo);
                    await counts(0, size);
                }
            }
            await first.set(play);
            await find(confirmed);
            if (action === 'save') {
                fireEvent.click(undo);
                await counts(0, size + 1);
                await find(unavailable);
            }
        } finally {
            cleanup();
            const restore = db.batch();
            neutral.forEach(ref => restore.delete(ref));
            await restore.set(first, play).commit();
        }
    }, 45_000);

    it.each([false, true])('does not retire a play awaiting authority at save (late rejection=%s)', async reject => {
        const authority = store.query(store.collection(binding.db, game + '/teamStats'),
            store.orderBy(store.documentId()), store.limit(1));
        let release, captured = false, sawPage = false;
        const gate = new Promise(resolve => { release = resolve; });
        binding.read = async (kind, source) => {
            if (kind === 'page') sawPage = true;
            if (!sawPage || kind !== 'count' || !store.queryEqual(source, authority)) return;
            captured = true;
            await gate;
            if (reject) throw Object.assign(Error('Stale read'), { code: 'permission-denied' });
        };
        try {
            await mount({ native: reject });
            await waitFor(() => expect(captured).toBe(true), { timeout: 10000 });
            expect(screen.queryByText(confirmed)).toBeNull();
            binding.read = null;
            fireEvent.click(await within(await grid('grid')).findByRole('button', { name: /1B/i }));
            await counts(1, 1);
            await find(confirmed);
            await act(async () => { release(); await gate; });
            expect(screen.getByText(confirmed)).toBeTruthy();
            fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
            await counts(0, 1);
            await find(unavailable);
        } finally { release(); }
    }, 45_000);

    it('does not expose a status to public viewers or mismatched bridge identities', async () => {
        const guestView = await mount({ id: guest });
        await find(/Tracker access is limited to staff scorekeepers|You do not have permission to load this team schedule/);
        expect((await store.getDocsFromServer(store.query(store.collection(binding.db, feed), store.limit(20)))).size).toBe(1);
        expect(screen.queryByTestId('standard-tracker-grid')).toBeNull();
        expect(screen.queryByText(confirmed)).toBeNull();
        guestView.unmount();
        await mount({ native: true, nativeId: guest });
        await grid('grid');
        expect(screen.queryByText(confirmed)).toBeNull();
        expect(screen.queryByText(unavailable)).toBeNull();
    }, 30_000);

    it('retires the preview when fresh scorekeeping authority is denied even though the feed is public', async () => {
        await mount();
        await find(confirmed);
        try {
            await db.doc(team).update({ ownerId: guest });
            await store.getDocsFromServer(store.query(store.collection(binding.db, feed), store.limit(20)));
            act(() => document.dispatchEvent(new Event('visibilitychange')));
            await waitFor(() => expect(screen.queryByText(/live situation|Top 8/i)).toBeNull());
            binding.calls.length = 0;
            act(() => document.dispatchEvent(new Event('visibilitychange')));
            expect(binding.calls).toEqual([]);
        } finally {
            cleanup();
            await db.doc(team).update({ ownerId: uid });
        }
    }, 30_000);

    it.each([false, true])('does not sample or add any live rows with the shipping flag off (native=%s)', async native => {
        binding.enabled = false;
        await mount({ native });
        const teamGrid = await grid('grid'), opponentGrid = await grid('opponent-grid');
        for (const section of [teamGrid, opponentGrid]) {
            fireEvent.click(await within(section).findByRole('button', { name: /1B/i }));
            await counts(1, 1);
            await waitFor(() => expect(screen.getByRole('button', { name: 'Undo last' }).disabled).toBe(false));
            fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
            await counts(0, 1);
        }
        expect(binding.calls.filter(call => call.kind === 'page' || call.kind === 'document')).toEqual([]);
        expect(screen.queryByText(unavailable)).toBeNull();
        expect(screen.queryByText(confirmed)).toBeNull();
    }, 45_000);

    it.each(['aaa', 'zzz'])('rejects an unordered play on a full page (ID %s) until repaired', async id => {
        const older = Array.from({ length: 19 }, (_, i) => feed + '/older-' + i);
        const sparse = feed + '/' + id;
        const createdAt = now.constructor.fromMillis(now.toMillis() - 10);
        try {
            for (const path of older) await create(path, { type: 'score_update', createdAt });
            await create(sparse, { type: 'baseball', period: 'T8', baseballState: state });
            await mount();
            const status = await screen.findByText(/^(Top 8|Live situation unavailable)/, {}, { timeout: 10_000 });
            expect(status.textContent).toBe(unavailable);
            await db.doc(sparse).update({ createdAt });
            await find(confirmed);
            await db.doc(sparse).update({ createdAt: null });
            await find(unavailable);
            cleanup();
            await mount();
            expect((await screen.findByText(/^(Top 8|Live situation unavailable)/, {}, { timeout: 10_000 })).textContent).toBe(unavailable);
            await db.doc(sparse).delete();
            madeDocs.delete(sparse);
            await find(confirmed);
        } finally {
            cleanup();
            for (const path of [...older, sparse]) {
                if (madeDocs.has(path)) { await db.doc(path).delete(); madeDocs.delete(path); }
            }
        }
    }, 45_000);

    it('requires an unsaturated membership tail even with the first play at the head', async () => {
        const older = Array.from({ length: 38 }, (_, i) => feed + '/older-' + i);
        const createdAt = now.constructor.fromMillis(now.toMillis() - 10);
        try {
            for (const path of older) await create(path, { type: 'score_update', createdAt });
            await mount();
            const status = await screen.findByText(/^(Top 8|Live situation unavailable)/, {}, { timeout: 10_000 });
            expect(status.textContent).toBe(unavailable);
            await db.doc(older[37]).delete();
            madeDocs.delete(older[37]);
            await find(confirmed);
        } finally {
            cleanup();
            for (const path of older) {
                if (madeDocs.has(path)) { await db.doc(path).delete(); madeDocs.delete(path); }
            }
        }
    }, 45_000);

    it('refuses an unordered short page and recovers across offline and a clean reconnect', async () => {
        await mount();
        await find(confirmed);
        await create(feed + '/unordered', { type: 'baseball', period: 'T8', baseballState: state });
        await find(unavailable);
        const hidden = store.doc(binding.db, feed + '/unordered');
        await waitFor(() => expect(binding.calls.some(({ kind, source }) =>
            kind === 'page' && store.queryEqual(source, store.query(hidden.parent, store.orderBy(store.documentId()), store.limit(20)))
        )).toBe(true));
        await db.doc(feed + '/unordered').delete();
        madeDocs.delete(feed + '/unordered');
        await find(confirmed);
        await act(() => store.disableNetwork(binding.db));
        try { await find(unavailable); }
        finally { await act(() => store.enableNetwork(binding.db)); }
        await find(confirmed);
    }, 45_000);

    it('does not use an older play behind a pending same-path delete; unrelated pending work does not block it', async () => {
        await mount();
        await find(confirmed);
        const path = feed + '/newest';
        const newer = 'Top 8 · 3 balls · 1 strike · 2 outs · Bases: 1, 3';
        await create(path, { type: 'baseball', period: 'T8', baseballState: { ...state, balls: 3 },
            createdAt: now.constructor.fromMillis(now.toMillis() + 30) });
        await find(newer);
        const pendingDelete = proxy.holdWrite(path);
        const deleted = store.deleteDoc(store.doc(binding.db, path)).catch(error => error.code);
        try {
            await pendingDelete.ready;
            expect((await db.doc(path).get()).exists).toBe(true);
            await find(unavailable);
            expect(screen.queryByText(confirmed)).toBeNull();
        } finally { pendingDelete.release(); }
        expect(await deleted).toBe('permission-denied');
        await find(newer);
        await db.doc(path).delete();
        madeDocs.delete(path);
        await find(confirmed);

        const other = team + '/statTrackerConfigs/pending-unrelated';
        const pendingWrite = proxy.holdWrite(other);
        const written = store.setDoc(store.doc(binding.db, other), { baseType: 'Baseball' });
        // Always release the held operation and register any successful create for cleanup.
        try {
            await pendingWrite.ready;
            expect((await db.doc(other).get()).exists).toBe(false);
            act(() => document.dispatchEvent(new Event('visibilitychange')));
            await find(confirmed);
            expect((await db.doc(other).get()).exists).toBe(false);
        } finally {
            pendingWrite.release();
            await written;
            madeDocs.add(other);
        }
    }, 45_000);

    it('accepts a verified prefix on a full page, but not a saturated candidate prefix', async () => {
        await mount();
        await find(confirmed);
        const rows = Array.from({ length: 20 }, (_, i) => feed + '/hub-' + i);
        for (const path of rows.slice(0, 18)) {
            await create(path, { type: 'score_update', period: 'H1', createdAt: now.constructor.fromMillis(now.toMillis() + 10) });
        }
        // Fill the last position with an older neutral row. The inclusive
        // candidate prefix has 19 entries, not 20.
        await create(feed + '/older', { type: 'score_update', createdAt: now.constructor.fromMillis(now.toMillis() - 10) });
        try {
            await find(confirmed);
            await create(rows[18], { type: 'score_update', period: 'B9', createdAt: now.constructor.fromMillis(now.toMillis() + 10) });
            await find(unavailable);
            await create(rows[19], { type: 'score_update', period: 'T8', createdAt: now.constructor.fromMillis(now.toMillis() + 10) });
            expect(screen.queryByText(confirmed)).toBeNull();
        } finally {
            cleanup();
            for (const path of [...rows, feed + '/older']) {
                if (madeDocs.has(path)) { await db.doc(path).delete(); madeDocs.delete(path); }
            }
        }
    }, 45_000);

    it.each([false, true])('ignores a delayed pre-reset delivery after matching acknowledgment (reject=%s)', async rejectRead => {
        await mount();
        await find(confirmed);
        const feedRef = store.collection(binding.db, feed);
        const ordered = store.query(feedRef, store.orderBy('createdAt', 'desc'), store.orderBy(store.documentId(), 'desc'), store.limit(20));
        let capture, unhold, completed;
        const held = new Promise(resolve => { capture = resolve; });
        const hold = new Promise(resolve => { unhold = resolve; });
        const released = new Promise(resolve => { completed = resolve; });
        binding.read = async (kind, source) => {
            if (kind !== 'page' || !store.queryEqual(source, ordered)) return;
            binding.read = null;
            capture();
            await hold;
            completed();
            if (rejectRead) throw Object.assign(Error('Retired read'), { code: 'permission-denied' });
        };
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        let timeout;
        try {
            await Promise.race([held, new Promise((_, reject) => {
                timeout = setTimeout(() => reject(Error('Server page was not captured')), 8000);
            })]);
            const timestamp = delta => now.constructor.fromMillis(now.toMillis() + delta);
            await create(feed + '/reset', { type: 'reset', eventId: 'reset', createdAt: timestamp(1), baseballState: state });
            await find(unavailable);
            await create(feed + '/intervening', { type: 'baseball', period: 'T8', createdAt: timestamp(2),
                baseballState: { ...state, balls: 3 } });
            await act(() => db.doc(game).update({ liveResetEventId: 'reset', liveResetAt: timestamp(3) }));
            await find('Top 8 · 3 balls · 1 strike · 2 outs · Bases: 1, 3');
            await act(async () => { unhold(); await released; });
            expect(screen.queryByText(confirmed)).toBeNull();
            expect(screen.getByText('Top 8 · 3 balls · 1 strike · 2 outs · Bases: 1, 3')).toBeTruthy();
        } finally {
            clearTimeout(timeout);
            unhold();
            cleanup();
            await db.doc(game).update({ liveResetEventId: null, liveResetAt: null });
            for (const id of ['reset', 'intervening']) {
                const path = feed + '/' + id;
                if (madeDocs.has(path)) { await db.doc(path).delete(); madeDocs.delete(path); }
            }
        }
    }, 45_000);

    it('retires on an observed paused half change and recovers only with matching fresh state', async () => {
        await mount();
        await find(confirmed);
        await act(() => db.doc(game).update({ period: 'B9' }));
        await find(unavailable);
        expect(screen.queryByText(confirmed)).toBeNull();
        await create(feed + '/period', { type: 'period_change', period: 'B9', createdAt: now.constructor.fromMillis(now.toMillis() + 20) });
        await create(feed + '/next', { type: 'baseball', period: 'B9', baseballState: {
            inning: 9, half: 'bottom', balls: 0, strikes: 0, outs: 0, bases: { first: false, second: false, third: false }
        }, createdAt: now.constructor.fromMillis(now.toMillis() + 30) });
        await find('Bottom 9 · 0 balls · 0 strikes · 0 outs · Bases empty');
    }, 30_000);
});
