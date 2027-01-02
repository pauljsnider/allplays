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

const binding = vi.hoisted(() => ({ paths: [], writes: [], lists: 0, schedule: vi.fn(), detail: vi.fn(), auth: null, db: null, native: false, nativeUid: null, pluginToken: vi.fn(), sdkRead: vi.fn() }));
vi.mock('../../apps/app/src/lib/scheduleService', async original => ({
    ...await original(), loadParentSchedule: binding.schedule, loadParentScheduleEventDetail: binding.detail
}));
vi.mock('@legacy/firebase.js', async () => ({
    ...await import('@legacy/vendor/firebase-firestore.js'), db: binding.db, auth: binding.auth, functions: {}, httpsCallable: vi.fn(), storage: {}, ref: vi.fn(), uploadBytes: vi.fn(), getDownloadURL: vi.fn(), deleteObject: vi.fn()
}));
vi.mock('@legacy/firebase.js?v=4433200', async () => ({
    ...await import('@legacy/vendor/firebase-firestore.js'), db: binding.db, auth: binding.auth, functions: {}, httpsCallable: vi.fn(), storage: {}, ref: vi.fn(), uploadBytes: vi.fn(), getDownloadURL: vi.fn(), deleteObject: vi.fn()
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
        getDoc: async ref => {
            const snapshot = await real.getDoc(ref);
            if (ref.path === binding.cachedPlayer) {
                Object.defineProperty(snapshot, 'metadata', { value: { fromCache: true, hasPendingWrites: false } });
            }
            return snapshot;
        },
        getDocFromServer: async ref => {
            if (binding.forceRest && ref.path.startsWith('users/')) throw Object.assign(Error('Offline'), { code: 'unavailable' });
            if (ref.path.includes('/packetCompletions/')) binding.paths.push(['sdk',ref.path]);
            return binding.sdkRead(ref, real.getDocFromServer);
        },
        getDocs: source => {
            if (source.path?.endsWith('/packetCompletions')) binding.lists++;
            return real.getDocs(source);
        },
        setDoc: (ref, value, options) => {
            if (ref.path.includes('/packetCompletions/')) {
                expect(options).toEqual({ merge: true });
                binding.writes.push(ref.path);
                return binding.dispatch(() => real.setDoc(ref, value, options));
            }
            return real.setDoc(ref, value, options);
        }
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

describe.skipIf(process.env.CHECKED_PRACTICE_EMULATOR !== '1')('practice callers against Auth and Firestore rules', () => {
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
    let app, admin, store, dom, proxy, hold, mutate, service, transport, capture, authWire;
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
        binding.dispatch = send => send();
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
            const path = url.pathname.slice(restRoot.length + 1);
            if (path.includes('/packetCompletions/')) {
                if (init.method === 'PATCH') binding.writes.push(path);
                else binding.paths.push(['rest',path]);
            }
            if (path.endsWith('/packetCompletions')) binding.lists++;
            expect(init.method === 'GET' || init.method === 'PATCH' || (init.method === 'POST' && /:(runQuery|batchGet)$/.test(url.pathname))).toBe(true);
            wire.push({ path: url.pathname.slice(restRoot.length), params: [...url.searchParams], query, method: init.method });
            const send = () => authWire('http://' + storeHost + url.pathname + url.search, init);
            const real = init.method === 'PATCH' ? await binding.dispatch(send) : await send();
            const raw = await real.json();
            const reply = mutate ? await mutate(raw, url, real.status) : raw;
            return Object.defineProperty(new Response(JSON.stringify(reply), { status: real.status }), 'url', { value: url.href });
        });
        transport = await import('../../apps/app/src/lib/parentPacketTransport');
        service = await import('../../apps/app/src/lib/scheduleService');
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
    const current = () => capture(binding.auth.currentUser?.uid ?? binding.nativeUid);
    const status = (route, childId) => transport[route === 'sdk' ? 'sdkPackets' : 'nativePackets']
        .read(current(), { teamId, sessionId, childId });
    const staffEvent = { type: 'practice', teamId, id: 'practice', practiceSessionId: sessionId,
        isTeamAdmin: true, isDbGame: true, date: new Date(), childId: 'a', childName: 'a', location: 'Gym' };
    const published = { ...staffEvent, practiceHomePacketSummary: 'Drill', practiceHomePacket: { blocks } };
    const load = (event = published) => service.loadScopedParentPracticePacket(event, [event], current().uid);
    const link = role => store.doc('users/' + uid(role)).update({
        parentOf: [{ teamId, playerId: 'a' }], parentPlayerKeys: [teamId + '::a']
    });

    it('retains legacy publication selection for stored, recurring, calendar and standalone events', async () => {
        await login('owner');
        const db = await import('../../apps/app/src/lib/adapters/legacyScheduleDb');
        expect(await db.getPracticeSessionByEvent(teamId, eventId)).toMatchObject({ eventId, homePacketGenerated: false });
        expect((await db.getPracticeSession(teamId, 'recurring')).date.nanoseconds).toBe(123456000);
        expect((await db.getPracticeSession(teamId, 'standalone')).homePacketContent).toEqual({ blocks });
        await link('parent');
        for (const native of [false,true]) {
            await login('parent', native);
            binding.forceRest = native;
            try {
                for (const [id, practiceSessionId, sourceType] of [
                    ['practice',sessionId], ['series__2030-05-06','recurring'], ['calendar','p3'], ['standalone',null,'practice-session']
                ]) {
                    const event = { ...published, id, practiceSessionId, sourceType };
                    const packet = await load(event);
                    expect(packet.sessionId).toBe(practiceSessionId ?? id);
                    expect(binding.paths.at(-1)).toEqual([native ? 'rest' : 'sdk',
                        sessions + '/' + packet.sessionId + '/packetCompletions/' + uid('parent') + '__a']);
                }
                const start = binding.paths.length;
                await expect(load({ ...published, practiceSessionId: '' })).rejects.toThrow();
                expect(await load({ ...published, practiceHomePacket: null })).toBeNull();
                expect((await load({ ...published, isLinkedParentChild: false })).children).toEqual([]);
                expect(binding.paths.length).toBe(start);
            } finally { binding.forceRest = false; }
        }
    }, 30000);

    it('opens and reopens a parsed imported practice in Schedule and AI on both transports', async () => {
        await link('parent');
        await login('parent');
        const user = { uid: uid('parent') };
        const ai = await import('../../apps/app/src/lib/privateAiService');
        const db = await import('../../apps/app/src/lib/adapters/legacyScheduleDb');
        const helpers = await import('../../apps/app/src/lib/adapters/legacyScheduleHelpers');
        const { parseICS } = await import('@legacy/utils.js');
        const parsed = parseICS(['BEGIN:VCALENDAR','BEGIN:VEVENT','UID:' + eventId,
            'DTSTART:20300506T180000Z','SUMMARY:Practice','END:VEVENT','END:VCALENDAR'].join('\r\n'));
        const actual = await vi.importActual('../../apps/app/src/lib/scheduleService');
        const spies = [
            vi.spyOn(db, 'getTeam').mockResolvedValue({ name: 'Team', calendarUrls: ['https://example.invalid/team.ics'] }),
            vi.spyOn(db, 'getGames').mockResolvedValue([]),
            vi.spyOn(db, 'getPracticeSessions').mockResolvedValue([{ id: 'p3', eventId, homePacketGenerated: true, homePacketContent: { blocks } }]),
            vi.spyOn(helpers, 'fetchAndParseCalendar').mockResolvedValue(parsed)
        ];
        try {
            const { events } = await actual.loadParentSchedule(user, { hydrateDetails: false, parentScope: {
                profile: {}, staffTeams: [], children: [{ teamId, playerId: 'a', playerName: 'A', isLinkedParentChild: true }]
            } });
            const event = events.find(row => row.id === eventId);
            expect(event).toMatchObject({ isImported: true, sourceType: 'calendar', practiceSessionId: 'p3' });
            binding.schedule.mockResolvedValue({ events });
            binding.detail.mockResolvedValue({ events });
            for (const native of [false,true]) {
                await login('parent', native);
                binding.forceRest = native;
                const start = binding.paths.length;
                for (const practiceSessionId of [null, undefined, '', 'bad/path']) {
                    await expect(load({ ...event, practiceSessionId })).rejects.toThrow();
                }
                await expect(load({ ...event, sourceType: 'db', isImported: false })).rejects.toThrow();
                for (let open = 0; open < 2; open++) {
                    expect(await load(event)).toMatchObject({ eventId, sessionId: 'p3' });
                    expect(await ai.runPrivateAiTool(user, { name: 'get_practice_packet', args: { teamId, eventId } }))
                        .toMatchObject({ ok: true, data: { eventId, sessionId: 'p3' } });
                }
                expect(binding.paths.slice(start)).toEqual(Array(4).fill([native ? 'rest' : 'sdk',
                    sessions + '/p3/packetCompletions/' + user.uid + '__a']));
            }
        } finally {
            binding.forceRest = false;
            spies.forEach(spy => spy.mockRestore());
        }
    }, 30000);

    it('reads only current standalone drills when another calendar fails', async () => {
        await login('parent');
        const ai = await import('../../apps/app/src/lib/privateAiService');
        const user = { uid: uid('parent') };
        const row = { ...published, teamName: 'Team', isDbGame: false, isImported: false, sourceType: 'practice-session' };
        const args = { eventId: row.id, teamId, childId: 'a' };
        binding.schedule.mockResolvedValue({ events: [row] });
        binding.detail.mockResolvedValue({ events: [row], isPartial: true });
        const start = binding.paths.length;
        const read = () => ai.runPrivateAiTool(user, { name: 'get_practice_packet', args });
        expect(await read()).toMatchObject({ ok: true, data: { homePacket: { blocks }, children: [], completions: [], statusUnavailable: true } });
        expect(await ai.runPrivateAiTool(user, { name: 'complete_practice_packet', args })).toMatchObject({ ok: false });
        const other = { ...row, practiceSessionId: 'other' };
        for (const events of [[], [other], [row, other], [published]]) {
            binding.detail.mockResolvedValueOnce({ events, isPartial: true });
            expect(await read()).toMatchObject({ ok: false });
        }
        expect(binding.paths.length).toBe(start);
    });

    it('reads published drills as staff without parent status or preparation', async () => {
        await login('owner');
        const ai = await import('../../apps/app/src/lib/privateAiService');
        const user = { uid: uid('owner') };
        const roster = { ...published, teamName: 'Team', isTeamStaff: true, isLinkedParentChild: false };
        binding.schedule.mockResolvedValue({ events: [roster] });
        binding.detail.mockResolvedValue({ events: [{ ...roster, childId: 'staff-team-' + teamId, isStaffTeamScope: true }] });
        const args = { eventId: roster.id, teamId };
        const start = binding.paths.length;
        expect(await ai.runPrivateAiTool(user, { name: 'get_practice_packet', args })).toMatchObject({
            ok: true, data: { homePacket: { blocks }, children: [], completions: [], unavailableChildIds: [] }
        });
        expect(await ai.runPrivateAiTool(user, { name: 'complete_practice_packet', args })).toMatchObject({ ok: false });
        expect(binding.paths.length).toBe(start);
    });

    it('keeps list permission independent of exact ownership and denies unrelated principals', async () => {
        const allow = ['owner','listed','global','parent','unverified','second'];
        await link('parent');
        await link('second');
        for (const role of [...allow,'player','helper','other-coach','visitor']) {
            await login(role);
            const collection = path => sdk.getDocsFromServer(sdk.collection(binding.db, path));
            if (allow.includes(role)) {
                const docs = (await collection(completions)).docs;
                expect(docs.length).toBe(3);
                expect(new Set(docs.map(r => r.data().childId))).toEqual(new Set(['a','b']));
                expect(docs.every(r => r.ref.path === completions + '/' + r.id)).toBe(true);
            } else await expect(collection(completions)).rejects.toHaveProperty('code','permission-denied');
            const other = collection('teams/' + otherTeamId + '/practiceSessions');
            if (['second','global','other-coach'].includes(role)) expect((await other).size).toBe(1);
            else await expect(other).rejects.toHaveProperty('code','permission-denied');
            for (const route of ['sdk','rest']) {
                if (['parent','second'].includes(role)) {
                    expect(await status(route,'a')).toMatchObject({ id: uid(role) + '__a', childId: 'a' });
                    await expect(status(route,'none')).rejects.toThrow();
                } else if (['owner','global','listed'].includes(role)) {
                    expect(await status(route,'a')).toBeNull();
                } else await expect(status(route,'a')).rejects.toThrow();
                const access = await load().catch(() => null);
                expect(access?.children.length || 0).toBe(['parent','second'].includes(role) ? 1 : 0);
            }
        }
        for (const role of ['legacy','missing-owner']) {
            await login(role);
            expect((await sdk.getDocsFromServer(sdk.collection(binding.db, 'teams/' + run + '-' + role + '/practiceSessions'))).size).toBe(0);
        }
        await login('owner');
        expect((await sdk.getDocFromServer(sdk.doc(binding.db, team + '/games/optional'))).exists()).toBe(false);
        await expect(load()).rejects.toThrow();
        await login(null);
        expect(() => capture(uid('parent'))).toThrow();
    }, 45000);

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
        await held(() => sdk.setDoc(sdk.doc(binding.db, owner('a')), finishRow('owner','a'), { merge: true }), async () => {
            expect((await status('sdk','b')).id).toBe(uid('owner') + '__b');
            expect(await status('sdk','c')).toBeNull();
            expect((await store.doc(owner('a')).get()).exists).toBe(false);
        });
        await held(() => sdk.updateDoc(sdk.doc(binding.db, owner('b')), { childName: 'pending' }), async () => {
            await expect(status('sdk','b')).rejects.toThrow();
            expect((await status('sdk','a')).childId).toBe('a');
        });
        // Only the rules fixture deletes. Keep the old server-count control for
        // that overlay, and independently check the exact REST document.
        await held(() => sdk.deleteDoc(sdk.doc(binding.db, owner('b'))), async () => {
            expect((await store.doc(owner('b')).get()).exists).toBe(true);
            const source = sdk.query(sdk.collection(binding.db, completions), sdk.where(sdk.documentId(), '==', uid('owner') + '__b'));
            expect((await sdk.getDocsFromServer(source)).size).toBe(0);
            expect((await sdk.getCountFromServer(source)).data().count).toBe(1);
            expect((await status('rest','b')).childId).toBe('b');
        });
        expect(await status('sdk','b')).toBeNull();
        expect((await status('sdk','a')).id).toBe(uid('owner') + '__a');
        expect((await store.doc(session).get()).get('id')).toBe('stored-shadow');
        expect(binding.paths.at(-1)).toEqual(['sdk',owner('a')]);
    }, 25000);

    it('restores exact completion evidence after a held SDK write is denied', async () => {
        await login('parent');
        const path = completions + '/' + uid('parent') + '__a';
        const before = await status('sdk','a');
        const stored = await store.doc(path).get();
        await held(
            () => expect(sdk.updateDoc(sdk.doc(binding.db, path), { verifiedPlayback: true })).rejects.toHaveProperty('code', 'permission-denied'),
            async () => {
                await expect(status('sdk','a')).rejects.toThrow();
                expect((await store.doc(path).get()).data()).toEqual(stored.data());
            }
        );
        expect(await status('sdk','a')).toEqual(before);
        expect((await store.doc(path).get()).updateTime.isEqual(stored.updateTime)).toBe(true);
    }, 25000);

    it('checks real multipage responses, refuses partial results, then allows a fresh exact read', async () => {
        await login('other-coach', true);
        const root = 'teams/' + otherTeamId;
        await make(root + '/players/a', { active: true });
        await store.doc(root + '/practiceSessions/' + sessionId).update({ date: Timestamp.now() });
        for (let i = 0; i < 100; i++) await make(root + '/practiceSessions/roster-' + i, { date: Timestamp.now() });
        const inventory = () => transport.readPacketInventory(current(), {
            signal: new AbortController().signal, deadline: Date.now() + 12000, check() {}
        }, 'rest', { teamId: otherTeamId, childIds: ['a'] });
        const start = wire.length;
        expect((await inventory()).sessions).toHaveLength(101);
        const pages = wire.slice(start).filter(w => w.path.endsWith('/practiceSessions'));
        expect(pages).toHaveLength(2);
        expect(pages[0].params).toEqual([['pageSize','100']]);
        for (const breakPage of [
            () => ({ documents: false }), () => ({ documents: null }),
            (raw, url) => ({ ...raw, nextPageToken: url.searchParams.get('pageToken') }),
            raw => ({ ...raw, nextPageToken: ' ' }),
            raw => ({ ...raw, documents: [raw.documents[0], ...raw.documents] }),
            raw => ({ ...raw, documents: [{ ...raw.documents[0], name: raw.documents[0].name.replace(otherTeamId, teamId) }] })
        ]) {
            mutate = (raw, url) => url.searchParams.has('pageToken') ? breakPage(raw,url) : raw;
            try {
                await expect(inventory()).rejects.toThrow(unavailable);
                expect(await transport.nativePackets.read(current(), { teamId: otherTeamId, sessionId, childId: 'a' })).toBeNull();
            } finally { mutate = null; }
        }
        expect((await inventory()).sessions).toHaveLength(101);
    }, 35000);

    it('restarts a native read only on an SDK transport failure and does not deliver retired work', async () => {
        await login('parent', true);
        const start = wire.length;
        await sdk.disableNetwork(binding.db);
        try { expect((await load()).completions[0].childId).toBe('a'); }
        finally { await sdk.enableNetwork(binding.db); }
        expect(wire.length).toBe(start + 2);
        binding.sdkRead.mockRejectedValueOnce(Object.assign(Error('denied'), { code: 'permission-denied' }));
        await expect(load()).rejects.toThrow();
        expect(wire.length).toBe(start + 2);
        const ready = deferred(), release = deferred();
        binding.sdkRead.mockImplementationOnce(async (q, actual) => {
            const snapshot = await actual(q);
            ready.resolve();
            await release.promise;
            return snapshot;
        });
        const pending = status('sdk','a');
        try {
            await Promise.race([ready.promise, pending]);
            await login('parent', true);
        } finally { release.resolve(); }
        await expect(pending).rejects.toThrow();
        expect((await status('sdk','a')).childId).toBe('a');
    }, 25000);

    it('retries a transient profile transport failure once, never a denied or empty status', async () => {
        await login('parent', true);
        for (const code of ['unavailable','permission-denied','unauthenticated','invalid-argument']) {
            const start = wire.length;
            binding.sdkRead.mockRejectedValueOnce(Object.assign(Error('fixture'), { code }));
            if (code === 'unavailable') expect((await load()).completions[0].childId).toBe('a');
            else await expect(load()).rejects.toThrow();
            expect(wire.length - start).toBe(code === 'unavailable' ? 2 : 0);
        }
        await login('owner', true);
        const start = wire.length;
        expect(await status('sdk','none')).toBeNull();
        expect(wire.length).toBe(start);
    });

    it('rejects wrong documents, pending metadata and cached results without restarting', async () => {
        await login('owner', true);
        const start = wire.length;
        binding.sdkRead.mockImplementationOnce((_q, actual) => actual(sdk.doc(binding.db, owner('wrong'))));
        await expect(status('sdk','none')).rejects.toThrow();
        for (const flag of ['hasPendingWrites','fromCache']) {
            for (const child of ['a','none']) {
                binding.sdkRead.mockImplementationOnce(async (q, actual) => {
                    const snapshot = await actual(q);
                    Object.defineProperty(snapshot, 'metadata', { value: { fromCache: false, hasPendingWrites: false, [flag]: true } });
                    return snapshot;
                });
                await expect(status('sdk',child)).rejects.toThrow();
            }
        }
        expect(wire.length).toBe(start);
        expect((await status('sdk','a')).childId).toBe('a');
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
                expect((await load()).completions[0].id).toBe(uid('parent') + '__a');
                expect((await status('rest','a')).id).toBe(uid('parent') + '__a');
                expect(binding.sdkRead.mock.calls.length).toBe(browserSdkCalls);
            } finally {
                binding.pluginToken.mockImplementation(pluginToken);
                binding.native = false;
                localStorage.removeItem(fallbackKey);
            }
        }
    });

    it('keeps staff list, editing and attendance independent of parent status failure', async () => {
        await login('owner');
        const user = { uid: uid('owner') };
        await make('users/' + user.uid, { parentTeamIds: [teamId], parentPlayerKeys: [teamId + '::a'], parentOf: [{ teamId, playerId: 'a' }] });
        const event = { ...published, practiceSessionId: 'staff' };
        await make(sessions + '/staff', { eventId: event.id });
        await make(sessions + '/staff/packetCompletions/' + uid('parent') + '__a', finishRow('parent','a'));
        binding.sdkRead.mockImplementationOnce((q, actual) => actual(q)).mockRejectedValueOnce(Error('Offline'));
        expect(await load(event)).toMatchObject({ unavailableChildIds: ['a'], completions: [] });
        const input = { packetTitle: 'Practice work', blocks: [{ drillTitle: 'Touches', duration: 10 }] };
        const saved = await service.saveStaffPracticePacket(event, user, input, [event]);
        expect(saved.completions).toMatchObject([{ parentUserId: uid('parent') }]);
        await service.saveStaffPracticeAttendance(event, user, {
            rosterSize: 1, players: [{ playerId: 'a', displayName: 'a', status: 'present' }]
        });
        expect(await service.loadStaffPracticePacket(event, [event], user)).toMatchObject({
            packetTitle: input.packetTitle, completions: [{ parentUserId: uid('parent') }]
        });
        expect((await store.doc(sessions + '/staff').get()).get('attendance.players')).toMatchObject([{ playerId: 'a', status: 'present' }]);
        expect(await load(event)).toMatchObject({ completions: [], unavailableChildIds: [] });
    });

    it.each([false,true])('Schedule and persisted AI reviews agree on exact rows (forced REST: %s)', async native => {
        const role = native ? 'second' : 'parent';
        const user = { uid: uid(role), displayName: 'Fixture' };
        await store.doc('users/' + user.uid).update({
            parentOf: ['a','b'].map(playerId => ({ teamId, playerId })),
            parentPlayerKeys: [teamId + '::a', teamId + '::b']
        });
        await login(role, native);
        binding.forceRest = native;
        binding.paths.length = binding.writes.length = binding.lists = 0;
        const ai = await import('../../apps/app/src/lib/privateAiService');
        const mcp = await import('../../apps/app/src/lib/mcpActionReviewService');
        const { ScheduleGameHubSection } = await import('../../apps/app/src/pages/schedule/ScheduleGameHubSection');
        const { createElement: h } = await import('react');
        const { MemoryRouter } = await import('react-router-dom');
        const { render, fireEvent, waitFor, cleanup } = await import('@testing-library/react/pure');
        const row = childId => ({
            teamId, teamName: 'Practice team', id: 'practice', eventKey: 'practice:' + childId, type: 'practice',
            date: new Date(), location: 'Gym', isDbGame: true, isCancelled: false, assignments: [], childId, childName: childId,
            practiceSessionId: sessionId, practiceHomePacketSummary: 'Drill', practiceHomePacket: { blocks }, isLinkedParentChild: true
        });
        const a = { ...row('a'), myRsvp: 'going' }, b = { ...row('b'), myRsvp: 'not_going' };
        const events = [a,b,a,row('other'),{ ...row('c'), teamId: otherTeamId },{ ...row('c'), practiceSessionId: 'p3' }];
        binding.schedule.mockResolvedValue({ events: [a,b] });
        binding.detail.mockResolvedValue({ events });
        const tree = event => h(MemoryRouter, null, h(ScheduleGameHubSection, { auth: { user }, event, childEvents: events }));
        const args = { eventId: a.id, teamId, childId: 'b', sessionId: 'ignore', packetReview: 'ignore' };
        const exact = child => completions + '/' + user.uid + '__' + child;
        const before = await store.doc(exact('a')).get();
        const peer = await store.doc(completions + '/' + uid(native ? 'parent' : 'second') + '__a').get();
        expect((await store.doc(exact('b')).get()).exists).toBe(false);
        ownedPaths.push(exact('b'));
        const counts = (ids = ['a','b']) => {
            expect(binding.paths.splice(0).sort()).toEqual(ids.map(id => [native ? 'rest' : 'sdk',exact(id)]));
            expect(binding.lists).toBe(0);
        };
        const summary = () => ai.runPrivateAiTool(user, { name: 'get_practice_packet', args });
        try {
            // Current detail already supplied the drills. Losing completion evidence
            // must not take them away or invent a child, count or action.
            const profile = store.doc('users/' + user.uid);
            const { parentOf } = (await profile.get()).data();
            await profile.update({ parentOf: null });
            let view;
            try {
                view = render(tree(b));
                await view.findByText('Drill');
                expect(view.getByText('Status unavailable')).toBeTruthy();
                expect(view.queryByText(/^(Complete|Completed|Needs completion|Mark complete:.*)$/)).toBeNull();
                expect(await summary()).toMatchObject({ ok: true, data: {
                    homePacket: { blocks }, children: [], completions: [], statusUnavailable: true
                } });
                expect(await ai.runPrivateAiTool(user, { name: 'mark_practice_packet_complete', args })).toMatchObject({ ok: false });
                counts([]);
                expect(binding.writes).toEqual([]);
            } finally {
                await profile.update({ parentOf });
            }
            fireEvent.click(view.getByText('Retry'));
            await view.findByText('a: Completed');
            expect(view.getByRole('button', { name: 'Mark complete: b' })).toBeTruthy();
            counts();
            view.unmount();
            view = render(tree(b));
            await view.findByText('Status unavailable', {}, { timeout: 8000 });
            expect(view.getByText('a: Completed')).toBeTruthy();
            counts();
            fireEvent.click(view.getByText('Retry'));
            await view.findByText('Status unavailable');
            counts();
            expect(await summary()).toMatchObject({ ok: true, data: { unavailableChildIds: ['b'], completions: [{ childId: 'a' }] } });
            counts();
            // No acknowledgement, no stored row: a read retry cannot replay the write.
            binding.dispatch = async () => { throw Error('Offline'); };
            fireEvent.click(view.getByRole('button', { name: 'Mark complete: b' }));
            await view.findByText('Unable to mark the packet complete.');
            expect(view.queryByText('Packet completed')).toBeNull();
            counts(['b']);
            fireEvent.click(view.getByText('Retry'));
            await view.findByText('Status unavailable');
            counts();
            expect(binding.writes.splice(0)).toEqual([exact('b')]);
            binding.dispatch = send => send();
            const review = { name: 'mark_practice_packet_complete', args };
            for (const caller of ['Schedule', 'AI']) {
                view.unmount();
                view = render(tree(b));
                await view.findByText('Status unavailable');
                counts();
                if (caller === 'AI') {
                    binding.dispatch = async () => { throw Error('Offline'); };
                    const failed = await ai.runPrivateAiTool(user, review);
                    expect((await ai.executeConfirmedPrivateAiAction(user, failed.confirmationId)).ok).toBe(false);
                    expect(binding.writes.splice(0)).toEqual([exact('b')]);
                    counts(['a','a','b','b','b']);
                    binding.dispatch = send => send();
                    const fresh = await ai.runPrivateAiTool(user, review);
                    expect(fresh.confirmationId).not.toBe(failed.confirmationId);
                    expect((await ai.executeConfirmedPrivateAiAction(user, fresh.confirmationId)).ok).toBe(true);
                    counts(['a','a','b','b','b']);
                } else {
                    fireEvent.click(view.getByRole('button', { name: 'Mark complete: b' }));
                    await view.findByText('Packet completed');
                    counts(['b']);
                }
                expect(binding.writes.splice(0)).toEqual([exact('b')]);
                const saved = await store.doc(exact('b')).get();
                expect(saved.data()).toMatchObject({ parentUserId: user.uid, childId: 'b', status: 'completed' });
                await saved.ref.delete();
            }
            const detail = deferred(), started = deferred();
            binding.detail.mockImplementationOnce(() => { started.resolve(); return detail.promise; });
            const stale = summary();
            await Promise.race([started.promise, stale]);
            await login(role, native);
            detail.resolve({ events });
            expect((await stale).ok).toBe(false);
            expect(binding.paths).toEqual([]);
            const expired = 'That AI preview expired. Prepare the change again before confirming.';
            for (const order of [[a,b],[b,a]]) {
                for (const { childId, childName, myRsvp } of order) {
                    binding.detail.mockResolvedValueOnce({ events: order });
                    const staged = await ai.runPrivateAiTool(user, { ...review, args: { ...args, childId } });
                    counts();
                    const pending = await ai.loadPrivateAiPendingAction(user, staged.confirmationId);
                    expect(pending).toMatchObject({ args: { childId, sessionId },
                        previewSummary: { childId, childName, event: { childId, childName, myRsvp } } });
                }
            }
            binding.detail.mockResolvedValueOnce({ events: [a] });
            expect(await ai.runPrivateAiTool(user, review)).toMatchObject({ ok: false });
            counts(['a']);
            for (const reason of ['staff','removed','session','partial','retired','older','runtime']) {
                const staged = await ai.runPrivateAiTool(user, review);
                counts();
                expect(staged.requiresConfirmation).toBe(true);
                ai.resetPrivateAiModel();
                const ref = store.doc('users/' + user.uid + '/privateAiPendingActions/' + staged.confirmationId);
                if (reason === 'staff') binding.detail.mockResolvedValueOnce({ events: [{ ...b, isStaffTeamScope: true, isTeamStaff: true }] });
                if (reason === 'removed') binding.detail.mockResolvedValueOnce({ events: [a] });
                if (reason === 'partial') binding.detail.mockResolvedValueOnce({ events, isPartial: true });
                if (reason === 'session') binding.detail.mockResolvedValueOnce({ events: [{ ...b, practiceSessionId: 'other' }] });
                if (reason === 'retired') await login(role, native);
                if (reason === 'older') await ref.update({ args: { teamId, eventId: 'practice', childId: 'b' } });
                const runtime = reason === 'runtime' ? await import('../../apps/app/src/lib/privateAiService?fresh') : ai;
                expect(await runtime.executeConfirmedPrivateAiAction(user, staged.confirmationId)).toMatchObject({ ok: false, error: expired });
                expect(binding.paths).toEqual([]);
                expect(binding.writes).toEqual([]);
                expect((await store.doc(exact('b')).get()).exists).toBe(false);
            }
            view.unmount();
            const live = render(tree(b));
            await live.findByText('Status unavailable');
            counts();
            for (const mode of ['alias','conversation','mcp']) {
                const requestId = randomUUID();
                if (mode === 'mcp') {
                    await make('users/' + user.uid + '/privateAiPendingActions/mcp_' + requestId, {
                        userId: user.uid, toolName: 'mcp_review_request', requestTool: 'mark_practice_packet_complete',
                        requestDigest: requestId, reviewStatus: 'requested', expiresAt: new Date(Date.now() + 60000).toISOString(),
                        teamId, payloadScope: 'user', args
                    });
                    await mcp.prepareMcpActionReview(user, requestId);
                }
                const staged = mode === 'mcp' ? null : await ai.runPrivateAiTool(user, {
                    name: mode === 'alias' ? 'complete_practice_packet' : 'mark_practice_packet_complete', args
                });
                if (staged) expect(staged, staged.error).toMatchObject({ ok: true, requiresConfirmation: true });
                counts();
                ai.resetPrivateAiModel();
                const pending = staged ? await ai.loadPrivateAiPendingAction(user, staged.confirmationId)
                    : (await mcp.loadMcpActionReview(user, requestId)).pending;
                expect(pending.args).toMatchObject({ teamId, eventId: 'practice', childId: 'b', sessionId });
                expect(pending.args.packetReview).not.toBe('ignore');
                const started = deferred(), release = deferred();
                binding.dispatch = async send => {
                    started.resolve();
                    await release.promise;
                    const value = await send();
                    if (mode === 'conversation') throw Error('Acknowledgement lost');
                    return value;
                };
                const execution = mode === 'mcp' ? mcp.confirmMcpActionReview(user, requestId, pending).then(r => r.result)
                    : mode === 'alias' ? ai.executeConfirmedPrivateAiAction(user, pending.id)
                        : ai.generatePrivateAiAnswer(user, 'confirm ' + pending.id, []).then(r => r.toolResults[0]);
                try {
                    await Promise.race([started.promise, execution]);
                    if (mode === 'alias') {
                        fireEvent.click(live.getByRole('button', { name: 'Mark complete: b' }));
                        await live.findByText('Saving');
                        expect(live.queryByText('Packet completed')).toBeNull();
                        expect((await store.doc(exact('b')).get()).exists).toBe(false);
                    }
                } finally { release.resolve(); }
                const result = await execution;
                expect(result, result.error).toMatchObject({ ok: true, data: { child: { id: 'b' }, packet: {
                    unavailableChildIds: [], completions: [{ childId: 'a' },{ childId: 'b' }]
                } } });
                counts(mode === 'conversation' ? ['a','b','b'] : undefined);
                await waitFor(() => expect(live.getByText('Packet completed')).toBeTruthy());
                if (mode === 'alias') await live.findByText('b marked complete.');
                expect(binding.writes.splice(0)).toEqual([exact('b')]);
                expect((await store.doc(exact('b')).get()).data()).toMatchObject({
                    parentUserId: user.uid, childId: 'b', childName: 'b', parentName: 'Fixture', status: 'completed',
                    completedAt: expect.any(Timestamp), updatedAt: expect.any(Timestamp)
                });
            }
            live.unmount();
            const reopened = render(tree(b));
            await reopened.findByText('Packet completed');
            counts();
            expect((await summary()).data.completions).toMatchObject([{ childId: 'a' },{ childId: 'b' }]);
            counts();
            await store.doc('users/' + user.uid).update({ parentOf: [{ teamId, playerId: 'b', childId: 'a' }] });
            expect((await load(b)).children).toEqual([]);
            expect((await load(a)).children).toEqual([]);
            counts([]);
            const actual = await vi.importActual('../../apps/app/src/lib/scheduleService');
            const player = store.doc(team + '/players/b');
            if (!(await player.get()).exists) {
                for (const name of ['a','b']) await make(team + '/players/' + name, {
                    active: true, name, parents: ['parent','second'].map(role => ({ userId: uid(role) }))
                });
                await make(team + '/games/practice', { type: 'practice', date: Timestamp.now() });
                await store.doc(session).update({ id: sessionId, eventId: 'practice', homePacketGenerated: true, homePacketContent: { blocks } });
            }
            user.parentOf = ['a','b'].map(playerId => ({ teamId, playerId }));
            await profile.set({ parentTeamIds: [teamId], parentPlayerKeys: [teamId + '::a', teamId + '::b'],
                parentOf: [{ teamId, playerId: 'a' }] });
            binding.forceRest = false;
            const family = await actual.loadParentScheduleEventDetail(user, { ...args, hydrateDetails: false });
            binding.forceRest = native;
            const unavailable = team + '/players/b';
            binding.sdkRead.mockImplementation((ref, read) => ref.path === unavailable ? Promise.reject(Error('offline')) : read(ref));
            mutate = (raw, url) => {
                if (url.pathname.endsWith(unavailable)) throw Error('offline');
                return raw;
            };
            try {
                for (const events of [family.events, [...family.events].reverse()]) {
                    binding.schedule.mockResolvedValue({ events });
                    binding.detail.mockResolvedValue({ events });
                    expect((await summary()).data).toMatchObject({ statusUnavailable: true,
                        children: [{ id: 'a' }], completions: [{ childId: 'a' }] });
                    counts(['a']);
                    for (const selection of [{ childId: 'a' }, { childName: 'a' }, { childId: 'b' }, {}]) {
                        const staged = await ai.runPrivateAiTool(user, {
                            name: selection.childName ? 'complete_practice_packet' : 'mark_practice_packet_complete',
                            args: { eventId: a.id, teamId, ...selection }
                        });
                        if (selection.childId === 'a' || selection.childName) {
                            expect(await ai.loadPrivateAiPendingAction(user, staged.confirmationId))
                                .toMatchObject({ args: { childId: 'a' }, previewSummary: { event: { childId: 'a' } } });
                        } else expect(staged.ok).toBe(false);
                        counts(['a']);
                    }
                }
            } finally {
                binding.sdkRead.mockImplementation((ref, read) => read(ref));
                mutate = null;
            }
            for (const shape of [
                { playerId: 'b' }, { childId: 'b' }, { playerId: 'b', childId: 'b' }, { playerId: null, childId: 'b' },
                undefined, null, { playerId: 'other' }, { playerId: '', childId: 'b' }, { playerId: 'b', childId: '' },
                { teamId: ' ' + teamId, playerId: 'b' }, { playerId: ' b' }, { childId: 'b ' }
            ]) {
                const alias = shape && Object.keys(shape).length === 1 && (shape.playerId === 'b' || shape.childId === 'b');
                const sibling = alias ? [{ teamId, [Object.keys(shape)[0]]: 'a' }] : [];
                await profile.set({ parentTeamIds: [teamId], parentPlayerKeys: [teamId + '::a', teamId + '::b'],
                    ...(shape !== undefined && { parentOf: shape ? [...sibling, { teamId, ...shape }] : [] }) });
                binding.forceRest = false;
                const detail = await actual.loadParentScheduleEventDetail(user, { ...args, hydrateDetails: false });
                const linked = detail.events.find(event => event.childId === 'b');
                binding.schedule.mockResolvedValue(detail);
                binding.detail.mockResolvedValue(detail);
                expect(linked).toMatchObject({ isLinkedParentChild: true, practiceSessionId: sessionId });
                binding.forceRest = native;
                const packet = await load(linked);
                expect(packet.completions).toMatchObject([{ childId: 'b' }]);
                expect(packet.children).toMatchObject([{ id: 'b' }]);
                counts(['b']);
                expect((await summary()).data.completions).toMatchObject([{ childId: 'a' },{ childId: 'b' }]);
                counts();
                expect(await ai.runPrivateAiTool(user, review)).toMatchObject({ requiresConfirmation: true });
                counts();
                const previous = await store.doc(exact('b')).get();
                if (!shape) {
                    await profile.update({ parentPlayerKeys: [teamId + '::a'] });
                    await expect(service.markScopedParentPracticePacketComplete(packet, user, packet.children[0])).rejects.toThrow();
                    await profile.update({ parentPlayerKeys: [teamId + '::a', teamId + '::b'] });
                    await player.update({ active: false });
                    await expect(service.markScopedParentPracticePacketComplete(packet, user, packet.children[0])).rejects.toThrow();
                    expect((await previous.ref.get()).updateTime.isEqual(previous.updateTime)).toBe(true);
                    await player.update({ active: true });
                }
                await service.markScopedParentPracticePacketComplete(packet, user, packet.children[0]);
                expect(binding.writes.splice(0)).toEqual([exact('b')]);
                const fresh = await previous.ref.get();
                expect(fresh.updateTime.isEqual(previous.updateTime)).toBe(false);
                expect(fresh.data()).toMatchObject({ childId: 'b', parentUserId: user.uid, status: 'completed' });
            }
            // Exercise the initial hydrated detail separately from later grant checks.
            await profile.update({ parentOf: user.parentOf });
            for (const id of ['a','b']) await store.doc(team + '/players/' + id).update({ name: 'Sam ' + id });
            binding.schedule.mockResolvedValue(family);
            for (const missing of ['b', 'a', null]) {
                binding.forceRest = false;
                binding.cachedPlayer = missing && team + '/players/' + missing;
                const detail = await actual.loadParentScheduleEventDetail(user, { teamId, eventId: a.id });
                binding.cachedPlayer = null;
                binding.forceRest = native;
                binding.detail.mockResolvedValue(detail);
                const ids = ['a','b'].filter(id => id !== missing);
                expect(detail.events.map(row => row.childId).sort()).toEqual(ids);
                expect(detail.isPartial).toBe(false);
                const result = (await summary()).data;
                expect(Boolean(result.statusUnavailable)).toBe(Boolean(missing));
                expect(result.completions.map(row => row.childId).sort()).toEqual(ids);
                counts(ids);
                for (const selection of [{}, { childName: 'Sam' }, { childId: 'a' }, { childId: 'b' }]) {
                    const review = await ai.runPrivateAiTool(user, {
                        name: 'mark_practice_packet_complete', args: { teamId, eventId: a.id, ...selection }
                    });
                    if (ids.includes(selection.childId)) {
                        expect(await ai.loadPrivateAiPendingAction(user, review.confirmationId))
                            .toMatchObject({ args: { childId: selection.childId } });
                    } else expect(review.ok).toBe(false);
                    counts(ids);
                }
                expect(binding.writes).toEqual([]);
            }
            for (const id of ['a','b']) await store.doc(team + '/players/' + id).update({ name: id });
            expect((await before.ref.get()).updateTime.isEqual(before.updateTime)).toBe(true);
            expect((await peer.ref.get()).updateTime.isEqual(peer.updateTime)).toBe(true);
        } finally {
            cleanup();
            binding.dispatch = send => send();
            binding.forceRest = false;
            for (const collection of ['privateAiPendingActions','privateAiActionAudit','privateAiConversations']) {
                const docs = await store.collection('users/' + user.uid + '/' + collection).get();
                for (const doc of docs.docs) if (!ownedPaths.includes(doc.ref.path)) ownedPaths.push(doc.ref.path);
            }
        }
    }, 60000);

});
