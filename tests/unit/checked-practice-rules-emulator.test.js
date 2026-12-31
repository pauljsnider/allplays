import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { initializeApp as initAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore as adminStore, Timestamp } from 'firebase-admin/firestore';
import { Capacitor } from '@capacitor/core';
import * as apps from '@legacy/vendor/firebase-app.js';
import * as authSdk from '@legacy/vendor/firebase-auth.js';
import * as sdk from '@legacy/vendor/firebase-firestore.js';

const binding = vi.hoisted(() => ({ auth: null, db: null, native: false, nativeUid: null, pluginToken: vi.fn(), sdkRead: vi.fn(), sdkCount: vi.fn() }));
vi.mock('@legacy/firebase.js', async () => ({
    ...await import('@legacy/vendor/firebase-firestore.js'), db: binding.db, auth: binding.auth
}));
vi.mock('@legacy/firebase.js?v=4433200', async () => ({
    ...await import('@legacy/vendor/firebase-firestore.js'), db: binding.db, auth: binding.auth
}));
vi.mock('@legacy/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('../../apps/app/src/lib/firebaseAuthRuntime', async () => ({
    auth: binding.auth, onAuthStateChanged: (await import('@legacy/vendor/firebase-auth.js')).onAuthStateChanged
}));
vi.mock('../../apps/app/src/lib/nativeRuntime', async original => ({
    ...await original(), isNativeRuntime: () => binding.native
}));
vi.mock('../../apps/app/node_modules/@capacitor-firebase/authentication/dist/plugin.cjs.js', () => ({
    FirebaseAuthentication: {
        addListener: vi.fn(async () => ({ remove: async () => {} })),
        getCurrentUser: async () => ({ user: { uid: binding.nativeUid } }),
        getIdToken: binding.pluginToken
    }
}));
vi.mock('@legacy/vendor/firebase-firestore.js', async original => {
    const real = await original();
    return {
        ...real,
        getDocsFromServer: source => binding.sdkRead(source, real.getDocsFromServer),
        getCountFromServer: source => binding.sdkCount(source, real.getCountFromServer)
    };
});

// Run under firebase emulators:exec --only auth,firestore --project demo-allplays,
// with CHECKED_PRACTICE_EMULATOR=1. All fixture creation is scoped to this run.
const projectId = 'demo-allplays';
const { FIRESTORE_EMULATOR_HOST: storeHost, FIREBASE_AUTH_EMULATOR_HOST: authHost, FIREBASE_EMULATOR_HUB: hub } = process.env;
const fallbackKey = 'allplays-native-auth-session';
const wireOrigin = 'https://firestore.googleapis.com', restRoot = '/v1/projects/demo-allplays/databases/(default)/documents';
const unavailable = 'Practice packet unavailable.';
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

describe.skipIf(process.env.CHECKED_PRACTICE_EMULATOR !== '1')('dormant practice readers against Auth and Firestore rules', () => {
    const run = randomUUID(), password = 'fixture-only-password';
    const uid = role => run + '-' + role;
    const email = role => 'fixture-' + uid(role) + '@practice.invalid';
    const teamId = run, team = 'teams/' + teamId, sessions = team + '/practiceSessions';
    const otherTeamId = run + '-other';
    const sessionId = 'p2', session = sessions + '/' + sessionId, completions = session + '/packetCompletions';
    const owner = childId => completions + '/' + uid('owner') + '__' + childId;
    const finishRow = (role, childId) => ({ parentUserId: uid(role), childId, status: 'completed', id: 'stored-shadow' });
    const eventId = 'calendar/source';
    const blocks = [{ title: '  Drill  ', duration: 0 }];
    const ownedPaths = [], users = [], traffic = [], wire = [];
    let app, admin, store, dom, proxy, hold, mutate, read, capture, authWire;
    const make = async (path, data) => {
        await store.doc(path).create(data);
        ownedPaths.push(path);
    };
    async function onProxy(req, res) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const path = new URL(req.url, 'http://localhost').pathname;
        if (hold && req.method === 'POST' && path.endsWith('/Write/channel') && decodeURIComponent(body.toString()).includes('writes')) {
            const gate = hold;
            gate.started.resolve();
            await gate.release.promise;
        }
        // Record only request kind, method and non-secret query shapes.
        traffic.push(path.split('/').pop());
        if (req.method === 'POST' && path.endsWith(':runAggregationQuery')) {
            traffic.push(JSON.parse(body.toString()).structuredAggregationQuery.structuredQuery);
        }
        const target = request('http://' + storeHost + req.url, { method: req.method, headers: { ...req.headers, host: storeHost } }, incoming => {
            res.writeHead(incoming.statusCode, incoming.headers);
            incoming.pipe(res);
        });
        res.on('close', () => { if (!res.writableFinished) target.destroy(); });
        target.on('error', () => res.destroy());
        target.end(body);
    }

    beforeAll(async () => {
        expect(process.env.GCLOUD_PROJECT).toBe(projectId);
        for (const address of [authHost, storeHost, hub]) expect(address).toMatch(/^127\.0\.0\.1:\d+$/);
        authWire = globalThis.fetch;
        const endpoints = await authWire('http://' + hub + '/emulators').then(r => r.json());
        expect(endpoints.auth.port).toBe(Number(authHost.split(':')[1]));
        expect(endpoints.firestore.port).toBe(Number(storeHost.split(':')[1]));
        admin = initAdmin({ projectId }, run);
        store = adminStore(admin);
        const roles = ['owner','parent','unverified','second','global','listed','legacy','missing-owner','other-coach','player','helper','visitor'];
        for (const role of roles) {
            await adminAuth(admin).createUser({
                uid: uid(role), email: email(role), password, emailVerified: !['unverified','visitor'].includes(role)
            });
            users.push(uid(role));
        }
        await make(team, { ownerId: uid('owner'), adminEmails: [email('listed'), email('visitor')] });
        await make('teams/' + otherTeamId, { ownerId: uid('other-coach') });
        await make('teams/' + run + '-legacy', { ownerId: '', ownerEmailLower: email('legacy') });
        await make('teams/' + run + '-missing-owner', { ownerEmailLower: email('missing-owner') });
        for (const role of ['parent','unverified','second'])
            await make('users/' + uid(role), { parentTeamIds: role === 'second' ? [teamId, otherTeamId] : [teamId] });
        await make('users/' + uid('global'), { isAdmin: true });
        await make('users/' + uid('player'), { playerOf: [{ teamId, playerId: 'a' }] });
        await make('users/' + uid('helper'), { teamId, roles: ['scorekeeper'] });
        await make(session, { id: 'stored-shadow', eventId, homePacketGenerated: false, attendance: { secret: true } });
        await make(sessions + '/p3', { eventId, homePacketGenerated: true, homePacketContent: { blocks } });
        await make(sessions + '/recurring', { eventId: eventId + '__2030-05-06', date: new Timestamp(1893456000, 123456789) });
        await make(sessions + '/outside', { eventId: eventId + '_`', date: '2030-01-01' });
        await make(sessions + '/standalone', { homePacketContent: { blocks }, date: '2030-01-01' });
        await make('teams/' + otherTeamId + '/practiceSessions/' + sessionId, { eventId });
        await make(completions + '/' + uid('parent') + '__a', finishRow('parent', 'a'));
        await make(completions + '/' + uid('second') + '__a', finishRow('second', 'a'));
        await make(completions + '/' + uid('unverified') + '__b', finishRow('unverified', 'b'));

        proxy = createServer((req, res) => void onProxy(req, res).catch(() => res.destroy()));
        await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
        dom = new JSDOM('', { url: 'http://127.0.0.1:' + proxy.address().port });
        for (const key of ['window','document','XMLHttpRequest','localStorage']) {
            vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key]);
        }
        app = apps.initializeApp({ projectId, apiKey: 'fixture' });
        binding.auth = authSdk.initializeAuth(app, { persistence: authSdk.inMemoryPersistence });
        authSdk.connectAuthEmulator(binding.auth, 'http://' + authHost, { disableWarnings: true });
        binding.db = sdk.initializeFirestore(app, { experimentalForceLongPolling: true });
        sdk.connectFirestoreEmulator(binding.db, '127.0.0.1', proxy.address().port);

        vi.stubGlobal('__allplaysPrimaryFirebaseOptions', { projectId });
        vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', Promise.resolve());
        vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', async () => ({ token: 'fixture' }));
        vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
        binding.sdkRead.mockImplementation((source, actual) => actual(source));
        binding.sdkCount.mockImplementation((source, actual) => actual(source));
        binding.pluginToken.mockImplementation(async ({ forceRefresh }) => ({
            token: await binding.auth.currentUser.getIdToken(forceRefresh)
        }));
        vi.stubGlobal('fetch', async (input, init) => {
            const url = new URL(typeof input === 'string' ? input : input.url ?? input);
            if (['http://' + authHost, 'http://127.0.0.1:' + proxy.address().port].includes(url.origin)) return authWire(input, init);
            expect(url.origin).toBe(wireOrigin);
            expect(url.pathname.startsWith(restRoot)).toBe(true);
            expect(init.headers['X-Firebase-AppCheck']).toBe('fixture');
            const query = init.body ? JSON.parse(init.body) : undefined;
            expect(init.method === 'GET' || (init.method === 'POST' && /:(runQuery|batchGet)$/.test(url.pathname))).toBe(true);
            wire.push({ path: url.pathname.slice(restRoot.length), params: [...url.searchParams], query, method: init.method });
            const real = await authWire('http://' + storeHost + url.pathname + url.search, init);
            const raw = await real.json();
            const reply = mutate ? await mutate(raw, url, real.status) : raw;
            return Object.defineProperty(new Response(JSON.stringify(reply), { status: real.status }), 'url', { value: url.href });
        });
        ({ readCheckedPractice: read } = await import('../../apps/app/src/lib/parentPacketTransport'));
        ({ capturePacketSession: capture } = await import('../../apps/app/src/lib/authService'));
    }, 60_000);

    afterAll(async () => {
        try {
            try { if (binding.db) await sdk.terminate(binding.db); }
            finally { if (app) await apps.deleteApp(app); }
        } finally {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
            dom?.window.close();
            if (proxy) {
                proxy.closeAllConnections();
                await new Promise(resolve => proxy.close(resolve));
            }
            try {
                if (ownedPaths.length) {
                    const batch = store.batch();
                    for (const path of ownedPaths) batch.delete(store.doc(path));
                    await batch.commit();
                }
            } finally {
                try { if (users.length) await adminAuth(admin).deleteUsers(users); }
                finally { if (admin) await deleteAdmin(admin); }
            }
        }
    }, 60_000);

    async function login(role, native = false) {
        binding.native = false;
        localStorage.removeItem(fallbackKey);
        await authSdk.signOut(binding.auth);
        if (role) await authSdk.signInWithEmailAndPassword(binding.auth, email(role), password);
        binding.nativeUid = role ? uid(role) : null;
        if (native) localStorage.setItem(fallbackKey, JSON.stringify({ uid: uid(role), provider: 'native-plugin' }));
        binding.native = native;
    }
    const requestRead = (route, input, ctrl = new AbortController()) =>
        read(capture(binding.auth.currentUser?.uid ?? binding.nativeUid), { signal: ctrl.signal, deadline: Date.now() + 9000, check() {} }, route, { teamId, ...input });
    const status = (route, childId) => requestRead(route, { kind: 'owned', sessionId, childId });
    const list = route => requestRead(route, { kind: 'completions', sessionId });
    const initial = (route, target = teamId) => requestRead(route, { kind: 'initial', eventId, teamId: target });

    it('selects the exact first SDK source, keeps the REST projected recheck bounded, and retains fallback inputs', async () => {
        await login('owner');
        expect(await initial('sdk')).toEqual({ kind: 'initial', rows: [{ path: session, id: sessionId, data: { eventId, homePacketGenerated: false } }] });
        const query = traffic.find(x => typeof x === 'object' && x.from[0].collectionId === 'practiceSessions');
        expect(query.where.fieldFilter).toEqual({ field: { fieldPath: 'eventId' }, op: 'EQUAL', value: { stringValue: eventId } });
        expect(query.limit).toBe(1);
        expect(query.orderBy).toBeUndefined();
        for (const native of [false, true]) {
            await login('owner', native);
            const start = wire.length;
            expect((await initial('rest')).rows[0].id).toBe(sessionId);
            const earlier = sessions + '/p1';
            await store.doc(earlier).create({ eventId, homePacketGenerated: false });
            try {
                expect((await requestRead('auto', { kind: 'recheck', eventId })).rows[0].id).toBe('p1');
                const [first, second] = wire.slice(start);
                expect(first.path).toBe('/' + team + ':runQuery');
                expect(second.query.structuredQuery).toEqual({
                    ...first.query.structuredQuery,
                    select: { fields: ['eventId','homePacketGenerated','homePacketContent'].map(fieldPath => ({ fieldPath })) }
                });
            } finally { await store.doc(earlier).delete(); }
            const alias = { by: 'alias', value: eventId };
            expect((await requestRead('auto', { kind: 'candidates', matches: [alias, { by: 'id', value: sessionId }] })).rows.map(r => r.id)).toEqual([sessionId,'p3']);
            const recurring = (await requestRead('auto', { kind: 'candidates', matches: [{ by: 'recurring', value: eventId }] })).rows;
            expect(recurring.map(r => r.id)).toEqual(['recurring']);
            expect(recurring[0].data.date.nanoseconds).toBe(123456000); // Firestore stores microseconds.
            const standalone = { by: 'id', value: 'standalone' };
            expect((await requestRead('auto', { kind: 'candidates', matches: [standalone] })).rows[0].data).toEqual({ date: '2030-01-01' });
            expect((await requestRead('auto', { kind: 'winner', match: standalone, sessionId: standalone.value })).rows[0].data).toEqual({ homePacketContent: { blocks } });
            expect(wire.at(-1)).toEqual({
                path: '/' + sessions + '/standalone', query: undefined, method: 'GET',
                params: ['eventId','homePacketGenerated','homePacketContent'].map(k => ['mask.fieldPaths', k])
            });
        }
    }, 20_000);

    it('keeps list permission independent of exact ownership and denies unrelated principals', async () => {
        const allow = ['owner','listed','global','parent','unverified','second'];
        for (const role of [...allow, 'player','helper','other-coach','visitor']) {
            await login(role);
            for (const route of ['sdk','rest']) {
                if (allow.includes(role)) {
                    expect((await initial(route)).rows[0].id).toBe(sessionId);
                    const { rows } = await list(route);
                    expect(rows.length).toBe(3);
                    expect(new Set(rows.map(r => r.data.childId))).toEqual(new Set(['a','b']));
                    expect(rows.every(r => !('id' in r.data) && r.path === completions + '/' + r.id)).toBe(true);
                    const owned = await status(route, 'a');
                    expect(owned.rows.length).toBe(['parent','second'].includes(role) ? 1 : 0);
                    if (owned.rows.length) expect(owned.rows[0].id).toBe(uid(role) + '__a');
                } else {
                    await expect(initial(route)).rejects.toThrow(unavailable);
                    await expect(list(route)).rejects.toThrow(unavailable);
                    await expect(status(route, 'a')).rejects.toThrow(unavailable);
                }
                if (['second','global','other-coach'].includes(role)) expect((await initial(route, otherTeamId)).rows).toHaveLength(1);
                else await expect(initial(route, otherTeamId)).rejects.toThrow(unavailable);
            }
        }
        for (const role of ['legacy','missing-owner']) {
            await login(role);
            for (const route of ['sdk','rest']) {
                const result = initial(route, run + '-' + role);
                expect((await result).rows).toEqual([]);
            }
        }
        await login('parent');
        const forbiddenMissing = sdk.doc(binding.db, completions + '/' + uid('parent') + '__none');
        await expect(sdk.getDocFromServer(forbiddenMissing)).rejects.toHaveProperty('code', 'permission-denied');
        expect((await status('sdk','none')).rows).toEqual([]);
        for (const route of ['sdk','rest']) {
            await login('owner');
            expect((await requestRead(route, { kind: 'document', path: team + '/games/optional' })).rows).toEqual([]);
            await expect(requestRead(route, { kind: 'document', path: team + '/players/missing' })).rejects.toThrow(unavailable);
        }
    }, 45_000);

    async function held(write, check) {
        const state = hold = { started: deferred(), release: deferred() };
        const pending = write();
        pending.catch(() => {});
        let timer;
        try {
            await Promise.race([state.started.promise, new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error('Expected SDK write to reach the hold gate')), 6000);
            })]);
            expect(hold).toBe(state);
            await check();
        } finally {
            clearTimeout(timer);
            hold = null;
            state.release.resolve();
            await pending;
        }
    }

    it('holds a real SDK write without blocking sibling readers and rejects a pending-delete overlay', async () => {
        await login('owner');
        await make(owner('b'), finishRow('owner','b'));
        expect((await store.doc(owner('a')).get()).exists).toBe(false);
        ownedPaths.push(owner('a'));
        await held(() => sdk.setDoc(sdk.doc(binding.db, owner('a')), finishRow('owner','a')), async () => {
            expect((await status('sdk','b')).rows[0].path).toBe(owner('b'));
            expect((await status('sdk','c')).rows).toEqual([]);
            expect((await store.doc(owner('a')).get()).exists).toBe(false);
        });
        await held(() => sdk.deleteDoc(sdk.doc(binding.db, owner('b'))), async () => {
            expect((await store.doc(owner('b')).get()).exists).toBe(true);
            await expect(status('sdk','b')).rejects.toThrow(unavailable);
        });
        expect((await status('sdk','b')).rows).toEqual([]);
        expect((await status('sdk','a')).rows[0].path).toBe(owner('a'));
        expect((await store.doc(session).get()).get('id')).toBe('stored-shadow');
        const exactQueries = traffic.filter(x => typeof x === 'object' && x.from[0].collectionId === 'packetCompletions' && x.where);
        expect(exactQueries.at(-1).where.fieldFilter).toEqual({
            field: { fieldPath: '__name__' }, op: 'EQUAL',
            value: { referenceValue: 'projects/demo-allplays/databases/(default)/documents/' + owner('a') }
        });
    }, 25_000);

    it('restores exact completion evidence after a held SDK delete is denied', async () => {
        // This parent can query the team but has no player grant to delete the row.
        await login('parent');
        const path = completions + '/' + uid('parent') + '__a';
        const before = await status('sdk', 'a');
        expect(before.rows.map(row => row.path)).toEqual([path]);
        const stored = await store.doc(path).get();
        await held(
            () => expect(sdk.deleteDoc(sdk.doc(binding.db, path))).rejects.toHaveProperty('code', 'permission-denied'),
            async () => {
                await expect(status('sdk', 'a')).rejects.toThrow(unavailable);
                expect((await store.doc(path).get()).data()).toEqual(stored.data());
            }
        );
        expect(await status('sdk', 'a')).toEqual(before);
        expect((await store.doc(path).get()).updateTime.isEqual(stored.updateTime)).toBe(true);
    }, 25_000);

    it('checks real multipage responses, refuses partial results, then allows a fresh exact read', async () => {
        await login('owner', true);
        for (let i = 0; i < 100; i++) await make(owner('roster-' + i), finishRow('owner','roster-' + i));
        const start = wire.length;
        expect((await list('rest')).rows.length).toBeGreaterThan(100);
        expect(wire.slice(start)).toHaveLength(2);
        expect(wire[start].params).toEqual([['pageSize','100']]);
        for (const breakPage of [
            () => ({ documents: false }),
            () => ({ documents: null }),
            (raw, url) => ({ ...raw, nextPageToken: url.searchParams.get('pageToken') }),
            raw => ({ ...raw, nextPageToken: ' ' }),
            raw => ({ ...raw, documents: [raw.documents[0], ...raw.documents] }),
            raw => ({ ...raw, documents: [{ ...raw.documents[0], name: raw.documents[0].name.replace(teamId, otherTeamId) }] })
        ]) {
            mutate = (raw, url) => url.searchParams.has('pageToken') ? breakPage(raw,url) : raw;
            try {
                await expect(list('rest')).rejects.toThrow(unavailable);
                expect((await status('rest','roster-0')).rows[0].id).toBe(uid('owner') + '__roster-0');
            } finally { mutate = null; }
        }
        expect((await list('rest')).rows.length).toBeGreaterThan(100);
    }, 35_000);

    it('restarts a native read only on an SDK transport failure and does not deliver retired work', async () => {
        await login('owner', true);
        const start = wire.length;
        await sdk.disableNetwork(binding.db);
        try { expect((await initial('auto')).rows[0].id).toBe(sessionId); }
        finally { await sdk.enableNetwork(binding.db); }
        expect(wire.length).toBe(start + 1);
        binding.sdkRead.mockRejectedValueOnce(Object.assign(Error('denied'), { code: 'permission-denied' }));
        await expect(initial('auto')).rejects.toThrow(unavailable);
        expect(wire.length).toBe(start + 1);
        const ready = deferred(), release = deferred(), drained = deferred();
        binding.sdkRead.mockImplementationOnce(async (q, actual) => {
            try {
                const snapshot = await actual(q);
                ready.resolve();
                await release.promise;
                return snapshot;
            } finally { drained.resolve(); }
        });
        const controller = new AbortController();
        const pending = requestRead('auto', { kind: 'owned', childId: 'a', sessionId }, controller);
        const refused = expect(pending).rejects.toThrow(unavailable);
        try {
            await Promise.race([ready.promise, pending]);
            controller.abort();
            await refused;
            expect((await status('auto','b')).rows).toEqual([]);
        } finally { release.resolve(); await drained.promise; }
        expect(wire.length).toBe(start + 1);
    }, 20_000);
    it('restarts an empty native SDK status on retryable count failure only', async () => {
        await login('parent', true);
        const start = wire.length;
        for (const code of ['unavailable', 'deadline-exceeded']) {
            const countCalls = binding.sdkCount.mock.calls.length;
            binding.sdkCount.mockRejectedValueOnce(Object.assign(Error('count transport failed'), { code }));
            expect(await status('auto', 'none')).toEqual({ kind: 'owned', rows: [] });
            expect(binding.sdkCount.mock.calls).toHaveLength(countCalls + 1);
        }
        const exact = {
            path: '/' + session + ':runQuery', params: [], method: 'POST',
            query: { structuredQuery: {
                from: [{ collectionId: 'packetCompletions' }],
                where: { fieldFilter: {
                    field: { fieldPath: '__name__' }, op: 'EQUAL',
                    value: { referenceValue: 'projects/demo-allplays/databases/(default)/documents/' + completions + '/' + uid('parent') + '__none' }
                } }
            } }
        };
        expect(wire.slice(start)).toEqual([exact, exact]);

        // Neither a denied count nor a transport failure after accepting a row can restart.
        for (const [code, child] of [['permission-denied', 'none'], ['unavailable', 'a']]) {
            binding.sdkCount.mockRejectedValueOnce(Object.assign(Error('count failed'), { code }));
            await expect(status('auto', child)).rejects.toThrow(unavailable);
        }
        expect(wire.slice(start)).toEqual([exact, exact]);
        expect((await status('auto', 'a')).rows).toHaveLength(1);
    });

    it('rejects wrong queries, pending metadata and count disagreement in either direction without restarting', async () => {
        await login('parent', true);
        const start = wire.length;
        const wrong = sdk.query(sdk.collection(binding.db, completions), sdk.where(sdk.documentId(), '==', uid('parent') + '__wrong'));
        binding.sdkRead.mockImplementationOnce((_q, actual) => actual(wrong));
        await expect(status('auto','none')).rejects.toThrow(unavailable);
        binding.sdkRead.mockImplementationOnce(async (q, actual) => {
            const snapshot = await actual(q);
            Object.defineProperty(snapshot, 'metadata', { value: { fromCache: false, hasPendingWrites: true } });
            return snapshot;
        });
        await expect(status('auto','a')).rejects.toThrow(unavailable);
        for (const [child, count] of [['a',0],['none',1]]) {
            binding.sdkCount.mockImplementationOnce(q => Promise.resolve({ query: q, data: () => ({ count }) }));
            await expect(status('auto',child)).rejects.toThrow(unavailable);
        }
        binding.sdkCount.mockImplementationOnce((_q, actual) => actual(wrong));
        await expect(status('auto','none')).rejects.toThrow(unavailable);
        expect(wire.length).toBe(start);
        expect((await status('auto','a')).rows).toHaveLength(1);
    });

    it('uses actual loopback Auth credentials on both native-only routes without SDK reads', async () => {
        for (const provider of ['native-plugin', 'rest']) {
            await login('parent');
            const user = binding.auth.currentUser;
            const idToken = await user.getIdToken();
            await authSdk.signOut(binding.auth);
            const browserSdkCalls = binding.sdkRead.mock.calls.length;
            localStorage.setItem(fallbackKey, JSON.stringify({
                uid: user.uid, provider, ...(provider === 'rest' && {
                    idToken, refreshToken: user.refreshToken, expirationTime: Date.now() + 600000
                })
            }));
            binding.native = true;
            const pluginToken = binding.pluginToken.getMockImplementation();
            binding.pluginToken.mockResolvedValue({ token: idToken });
            try {
                expect((await initial('auto')).rows[0].id).toBe(sessionId);
                expect((await status('auto','a')).rows[0].id).toBe(uid('parent') + '__a');
                expect((await list('auto')).rows.length).toBeGreaterThan(1);
                expect(binding.sdkRead.mock.calls.length).toBe(browserSdkCalls);
            } finally {
                binding.pluginToken.mockImplementation(pluginToken);
                binding.native = false;
                localStorage.removeItem(fallbackKey);
            }
        }
    });

});
