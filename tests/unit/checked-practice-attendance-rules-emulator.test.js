import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminStore, Timestamp } from 'firebase-admin/firestore';
import * as apps from '@legacy/vendor/firebase-app.js';
import * as auth from '@legacy/vendor/firebase-auth.js';
import * as store from '@legacy/vendor/firebase-firestore.js';

const binding = vi.hoisted(() => ({ auth: null, db: null, native: false, barriers: 0, holdBarrier: null }));
vi.mock('@legacy/firebase.js', async () => ({
    ...await import('@legacy/vendor/firebase-firestore.js'), get db() { return binding.db; }, get auth() { return binding.auth; }
}));
vi.mock('@legacy/firebase.js?v=4433200', async () => ({
    ...await import('@legacy/vendor/firebase-firestore.js'), get db() { return binding.db; }, get auth() { return binding.auth; }
}));
vi.mock('@legacy/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('../../apps/app/src/lib/firebaseAuthRuntime', async () => ({
    auth: binding.auth, onAuthStateChanged: (await import('@legacy/vendor/firebase-auth.js')).onAuthStateChanged
}));
vi.mock('../../apps/app/src/lib/nativeRuntime', async original => ({ ...await original(), isNativeRuntime: () => binding.native }));
vi.mock('@legacy/vendor/firebase-firestore.js', async original => {
    const sdk = await original();
    return { ...sdk, async waitForPendingWrites(db) {
        expect(db).toBe(binding.db);
        binding.barriers++;
        await binding.holdBarrier?.(binding.barriers);
        return sdk.waitForPendingWrites(db);
    } };
});

// CHECKED_PRACTICE_EMULATOR=1 firebase emulators:exec --only auth,firestore --project demo-allplays
// with an Auth emulator configured, running vitest on this file in isolation.
const projectId = 'demo-allplays';
const { FIREBASE_AUTH_EMULATOR_HOST: authHost, FIRESTORE_EMULATOR_HOST: firestoreHost, FIREBASE_EMULATOR_HUB: hub } = process.env;
const root = `/v1/projects/${projectId}/databases/(default)/documents`;
const sessionKey = 'allplays-native-auth-session';

describe.skipIf(process.env.CHECKED_PRACTICE_EMULATOR !== '1')('checked practice reader against unchanged rules', () => {
    const run = randomUUID(), teamId = run, eventId = 'past__2020-02-29';
    const team = 'teams/' + teamId, event = team + '/games/' + eventId;
    const sessions = team + '/practiceSessions', roster = team + '/players';
    const paths = [], users = [], calls = [];
    const uid = role => run + '-' + role;
    const password = 'fixture-only-password';
    const email = role => uid(role) + '@practice.invalid';
    const localFetch = globalThis.fetch;
    let app, admin, db, adminAuth, dom, service, captured;
    let intercept, replyStatus;

    async function create(path, value) {
        await db.doc(path).create(value);
        paths.push(path);
    }

    beforeAll(async () => {
        expect([authHost, firestoreHost, hub].every(host => /^127\.0\.0\.1:\d+$/.test(host))).toBe(true);
        expect(process.env.GCLOUD_PROJECT).toBe(projectId);
        const emulators = await (await localFetch('http://' + hub + '/emulators')).json();
        for (const [name, host] of [['auth', authHost], ['firestore', firestoreHost]]) {
            expect(emulators[name].host).toBe('127.0.0.1');
            expect(emulators[name].port).toBe(Number(host.split(':')[1]));
        }
        admin = initializeAdmin({ projectId }, run);
        db = getAdminStore(admin);
        adminAuth = getAdminAuth(admin);
        for (const role of ['owner', 'admin', 'assistant', 'parent', 'other']) {
            await adminAuth.createUser({ uid: uid(role), email: email(role), password, emailVerified: role === 'assistant' });
            users.push(uid(role));
        }
        await create('users/' + uid('admin'), { isAdmin: true });
        await create('users/' + uid('parent'), { parentTeamIds: [teamId] });
        await create(team, { ownerId: uid('owner'), adminEmails: [' ' + email('assistant') + ' '] });
        await create(event, { type: 'practice', date: Timestamp.fromMillis(0), status: 'cancelled' });
        await create(roster + '/a', { number: 0, name: 'Fixture Active' });
        await create(roster + '/z', { name: 'Fixture Archived', archived: true });
        await create(sessions + '/a', { eventId, attendance: { players: [] } });
        await create(sessions + '/z', {
            eventId, attendancePlayers: 1, aiContext: { attendanceSummary: { present: 1 }, presentPlayerIds: ['a'], unrelated: 2 },
            attendance: { rosterSize: 2, players: [
                { playerId: 'a', status: 'late', checkedInAt: 0, note: null,
                    extras: { wide: 9007199254740993n, precise: new Timestamp(1, 123456789), signed: -0 } },
                { playerId: 'z', status: 'absent' }
            ] }, packet: { title: 'Fixture Packet' }
        });
        dom = new JSDOM('', { url: 'http://' + firestoreHost });
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        vi.stubGlobal('XMLHttpRequest', dom.window.XMLHttpRequest);
        app = apps.initializeApp({ projectId, apiKey: 'fixture' }, run);
        binding.auth = auth.initializeAuth(app, { persistence: auth.inMemoryPersistence });
        auth.connectAuthEmulator(binding.auth, 'http://' + authHost, { disableWarnings: true });
        binding.db = store.initializeFirestore(app, { experimentalForceLongPolling: true });
        store.connectFirestoreEmulator(binding.db, '127.0.0.1', Number(firestoreHost.split(':')[1]));
        service = await import('../../apps/app/src/lib/checkedPracticeAttendance');
        ({ capturePacketSession: captured } = await import('../../apps/app/src/lib/authService'));
        vi.stubGlobal('fetch', async (destination, init) => {
            const url = new URL(typeof destination === 'string' || destination instanceof URL ? destination : destination.url);
            // The Auth SDK may refresh its original user through the local Auth emulator.
            if (url.origin === 'http://' + authHost || url.origin === 'http://' + firestoreHost) return localFetch(destination, init);
            expect(url.origin).toBe('https://firestore.googleapis.com');
            expect(url.pathname).toMatch(new RegExp('^' + root.replace(/[()]/g, '\\$&') +
                '(:batchGet|/teams/' + teamId + ':(runQuery|runAggregationQuery))$'));
            expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
            const headers = new Headers(init.headers);
            expect(headers.get('Authorization')).toMatch(/^Bearer [\w.-]+$/);
            const payload = JSON.parse(init.body);
            const response = await localFetch(new URL(url.pathname, 'http://' + firestoreHost), init);
            const call = { url: url.pathname, payload, status: response.status };
            calls.push(call);
            let body = await response.json();
            call.body = body;
            if (intercept) body = await intercept(call);
            return { url: destination, status: replyStatus?.(call) ?? response.status, redirected: false, json: async () => body };
        });
    }, 60000);

    afterEach(async () => {
        intercept = replyStatus = null;
        binding.holdBarrier = null;
        binding.barriers = 0;
        binding.native = false;
        dom?.window.localStorage.removeItem(sessionKey);
        if (binding.auth?.currentUser) await auth.signOut(binding.auth);
        calls.length = 0;
    });

    afterAll(async () => {
        try {
            if (binding.db) await store.terminate(binding.db);
            if (app) await apps.deleteApp(app);
        } finally {
            dom?.window.close();
            vi.unstubAllGlobals();
            try {
                if (paths.length) {
                    const batch = db.batch();
                    for (const path of paths) batch.delete(db.doc(path));
                    await batch.commit();
                }
            } finally {
                if (users.length) await adminAuth.deleteUsers(users);
                if (admin) await deleteAdmin(admin);
            }
        }
    }, 60000);

    async function principal(role, native) {
        const { user } = await auth.signInWithEmailAndPassword(binding.auth, email(role), password);
        if (native) {
            const idToken = await user.getIdToken();
            await auth.signOut(binding.auth);
            binding.native = true;
            dom.window.localStorage.setItem(sessionKey, JSON.stringify({
                uid: uid(role), provider: 'rest', idToken, refreshToken: 'fixture-only', expirationTime: Date.now() + 300000
            }));
        }
        return captured(uid(role));
    }

    const caller = (controller = new AbortController()) => ({ signal: controller.signal, deadline: Date.now() + 14500, isCurrent: () => true });
    const open = (session, selection, request = caller()) => service.openCheckedPracticeAttendance(session, request,
        { teamId, eventId, selection });
    const pinned = { id: 'z', provenance: 'verified' };
    const links = call => call.payload.structuredQuery?.from[0].collectionId === 'practiceSessions';
    const players = call => call.payload.structuredQuery?.from[0].collectionId === 'players';

    it.each([false, true])('keeps the selected nonfirst cancelled practice and verifies live query/count pairs (native=%s)', async (native) => {
        const session = await principal('owner', native);
        const before = await db.doc(sessions + '/z').get();
        let privateBinding;
        const set = WeakMap.prototype.set;
        const instrument = vi.spyOn(WeakMap.prototype, 'set').mockImplementation(function (key, value) {
            if (key?.sessionId === 'z' && value?.baseline?.raw) privateBinding = { key, value };
            return set.call(this, key, value);
        });
        let result;
        try { result = await open(session, pinned); } finally { instrument.mockRestore(); }
        expect(result).toEqual({ status: 'ready', model: { teamId, eventId, sessionId: 'z', rosterSize: 1, checkedInCount: 1,
            players: [{ playerId: 'a', displayName: 'Fixture Active', playerNumber: '0', status: 'late', checkedInAt: 0, note: null }] } });
        expect(Object.isFrozen(result.model.players[0])).toBe(true);
        expect(privateBinding.key).toBe(result.model);
        expect(privateBinding.key).not.toBe({ ...result.model });
        const wire = calls.find(call => call.payload.documents?.[0].endsWith('/practiceSessions/z')).body[0].found;
        expect(privateBinding.value.baseline.raw.attendance).toEqual(wire.fields.attendance);
        const extra = privateBinding.value.baseline.raw.attendance.mapValue.fields.players.arrayValue.values[0]
            .mapValue.fields.extras.mapValue.fields;
        expect(extra.wide).toEqual({ integerValue: '9007199254740993' });
        expect(extra.precise).toEqual({ timestampValue: '1970-01-01T00:00:01.123456Z' });
        expect(Object.isFrozen(extra)).toBe(true);
        expect(JSON.stringify(result)).not.toContain('extras');
        expect((await db.doc(sessions + '/z').get()).updateTime.isEqual(before.updateTime)).toBe(true);
        expect(binding.barriers).toBe(native ? 0 : 2);
        await expect(open(session)).resolves.toMatchObject({ status: 'ready', model: { sessionId: 'a' } });
        for (const [i, call] of calls.entries()) if (call.url.endsWith(':runQuery')) {
            const count = calls[i + 1], query = call.payload.structuredQuery;
            expect(query.orderBy).toEqual([{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }]);
            expect(query.limit).toBeUndefined();
            expect(count.payload).toEqual({ readTime: call.body.filter(frame => frame.readTime).at(-1).readTime,
                structuredAggregationQuery: { structuredQuery: query, aggregations: [{ alias: 'total', count: {} }] } });
            expect(count.status).toBe(200);
        }
        for (const incomplete of [players, links]) {
            intercept = call => incomplete(call) ? call.body.filter(frame => frame.document).slice(0, -1) : call.body;
            await expect(open(session)).resolves.toEqual({ status: 'unavailable' });
        }
    }, 30000);

    const masterPath = team + '/games/past';
    const recurringPractice = { type: 'practice', isSeriesMaster: true,
        date: new Date(2020, 1, 28, 12), recurrence: { freq: 'daily' } };

    it.each([false, true])('rejects shared markers on exact practices and recurring masters (native=%s)', async (native) => {
        const session = await principal('owner', native);
        const single = { type: 'practice', date: Timestamp.fromMillis(0), status: 'cancelled' };
        const exactRef = db.doc(event), masterRef = db.doc(masterPath);
        const markers = {
            sharedGameId: 'mirror', sharedGamePath: 'mirror', _sharedGamePath: 'mirror',
            sharedScheduleSourceTeamId: 'mirror', sharedScheduleOpponentTeamId: 'mirror',
            sharedScheduleOpponentGameId: 'mirror', sharedScheduleId: 'mirror', isSharedGame: true
        };
        try {
            for (const [ref, base] of [[exactRef, single], [masterRef, recurringPractice]]) {
                if (ref === masterRef) await exactRef.delete();
                for (const [key, value] of Object.entries(markers)) {
                    await ref.set({ ...base, [key]: value });
                    await expect(open(session, pinned), key).resolves.toEqual({ status: 'conflict' });
                }
                await ref.set({ ...base, sharedGameId: '', sharedScheduleId: null, isSharedGame: false });
                await expect(open(session, pinned)).resolves.toMatchObject({ status: 'ready', model: { sessionId: 'z' } });
            }
        } finally {
            await exactRef.set(single);
            await masterRef.delete();
        }
    }, 30000);

    it.each([false, true])('requires a well-formed exclusion list when present on a recurring master (native=%s)', async (native) => {
        const session = await principal('owner', native);
        const exactRef = db.doc(event), masterRef = db.doc(masterPath);
        const single = (await exactRef.get()).data();
        try {
            await exactRef.delete();
            for (const exDates of ['', false, 0, null, ['2020-02-28', 0], {}]) {
                await masterRef.set({ ...recurringPractice, exDates });
                await expect(open(session, pinned), JSON.stringify(exDates)).resolves.toEqual({ status: 'unavailable' });
            }
            for (const fields of [{}, { exDates: [] }, { exDates: ['2020-02-28'] }]) {
                await masterRef.set({ ...recurringPractice, ...fields });
                await expect(open(session, pinned)).resolves.toMatchObject({ status: 'ready', model: { sessionId: 'z' } });
            }
            await masterRef.set({ ...recurringPractice, exDates: ['2020-02-29'] });
            await expect(open(session, pinned)).resolves.toEqual({ status: 'conflict' });
        } finally {
            await exactRef.set(single);
            await masterRef.delete();
        }
    }, 30000);

    it.each([false, true])('keeps family read access separate from staff and refuses demoted admin (native=%s)', async (native) => {
        const admin = await principal('admin', native);
        await expect(service.proveCheckedPracticeManager(admin, caller(), teamId)).resolves.toEqual({ status: 'ready' });
        await db.doc('users/' + uid('admin')).update({ isAdmin: false });
        try {
            calls.length = 0;
            expect((await open(admin)).status).toMatch(/^(not-manager|unavailable)$/);
            expect(calls.every(call => call.payload.documents?.every(name => !name.includes('/games/')))).toBe(true);
        } finally {
            await db.doc('users/' + uid('admin')).update({ isAdmin: true });
        }
        binding.native = false;
        dom.window.localStorage.removeItem(sessionKey);
        const parent = await principal('parent', native);
        await expect(open(parent)).resolves.toEqual({ status: 'not-manager' });
    }, 30000);

    it.each([false, true])('distinguishes verified zero, unique aliases, and conflicting links (native=%s)', async (native) => {
        const session = await principal('owner', native);
        const aliasEventId = 'alias-event-' + randomUUID(), alias = 'fixture-alias-' + randomUUID();
        const aliasPath = team + '/games/' + aliasEventId;
        const main = native ? 'n-alias' : 'alias', other = native ? 'n-alias-other' : 'alias-other';
        await create(aliasPath, { type: 'practice', eventId: alias });
        const read = selection => service.openCheckedPracticeAttendance(session, caller(), { teamId, eventId: aliasEventId, selection });
        await expect(read()).resolves.toEqual({ status: 'unlinked' });
        expect(calls.filter(call => call.payload.structuredAggregationQuery).some(call =>
            call.body.some(frame => frame.result?.aggregateFields.total.integerValue === '0'))).toBe(true);
        await create(sessions + (native ? '/n-alias' : '/alias'), { eventId: alias });
        await expect(read()).resolves.toMatchObject({ status: 'ready', model: { sessionId: main } });
        await expect(read({ id: main, provenance: 'stale' })).resolves.toEqual({ status: 'conflict' });
        await expect(read(pinned)).resolves.toEqual({ status: 'conflict' });
        await create(sessions + (native ? '/n-alias-other' : '/alias-other'), { eventId: alias });
        await expect(read()).resolves.toEqual({ status: 'conflict' });
        await db.doc(aliasPath).update({ practiceSessionId: other });
        await expect(read()).resolves.toMatchObject({ status: 'ready', model: { sessionId: other } });
        await expect(read({ id: main, provenance: 'explicit' })).resolves.toEqual({ status: 'conflict' });
        await db.doc(sessions + (native ? '/n-alias-other' : '/alias-other')).update({ attendance: { players: null } });
        await expect(read()).resolves.toEqual({ status: 'unavailable' });
    }, 30000);

    it.each([false, true])('requires matching full-precision counts and exact timed envelopes (native=%s)', async (native) => {
        const session = await principal('owner', native);
        intercept = call => call.body.map(({ done: _done, ...frame }) => frame)
            .filter(frame => Object.keys(frame).length);
        await expect(open(session, pinned)).resolves.toMatchObject({ status: 'ready' });
        for (const change of [
            frames => frames.map(frame => ({ ...frame, readTime: frame.readTime.replace(/Z$/, '001Z') })),
            frames => frames.map(({ result: _result, ...frame }) => frame),
            frames => [...frames, frames[0]],
            frames => frames.map(frame => ({ ...frame, result: { aggregateFields: { total: { integerValue: '02' } } } }))
        ]) {
            intercept = call => call.payload.structuredAggregationQuery ? change(call.body) : call.body;
            await expect(open(session, pinned)).resolves.toEqual({ status: 'unavailable' });
        }
        // A missing exact event is not equivalent to a found but malformed response.
        intercept = call => call.payload.documents?.[0].endsWith('/games/' + eventId) ?
            call.body.map(frame => ({ ...frame, found: { ...frame.found, fields: null } })) : call.body;
        await expect(open(session, pinned)).resolves.toEqual({ status: 'unavailable' });
        intercept = call => players(call) ? [{}] : call.body;
        await expect(open(session, pinned)).resolves.toEqual({ status: 'unavailable' });
    }, 30000);

    it('pins its count to the actual read instant, then independently checks fresh roster IDs on SDK', async () => {
        const sdk = await principal('owner', false);
        let inserted = false;
        const path = roster + '/inserted';
        intercept = async call => {
            if (players(call) && !inserted) {
                inserted = true;
                await create(path, { name: 'Fixture Inserted' });
            }
            return call.body;
        };
        try {
            await expect(open(sdk, pinned)).resolves.toEqual({ status: 'unavailable' });
            const counts = calls.filter(call => call.payload.structuredAggregationQuery).map(call =>
                call.body.find(frame => frame.result).result.aggregateFields.total.integerValue);
            expect(counts).toEqual(['2', '3']);
            intercept = null;
            await expect(open(sdk, pinned)).resolves.toMatchObject({ status: 'ready', model: { rosterSize: 2 } });

            binding.barriers = 0;
            binding.holdBarrier = async barrier => {
                if (barrier !== 2) return;
                await db.doc(path).delete();
                await create(roster + '/replacement', { name: 'Fixture Inserted' });
            };
            await expect(open(sdk, pinned)).resolves.toEqual({ status: 'unavailable' });
        } finally {
            await db.doc(path).delete();
            await db.doc(roster + '/replacement').delete();
        }
    }, 30000);

    it.each([true, false])('waits for an actual offline SDK delete to settle (allowed=%s)', async allowed => {
        const sdk = await principal('owner', false);
        const path = allowed ? roster + '/pending-delete' : 'users/' + uid('parent');
        if (allowed) await create(path, { name: 'Fixture Delete' });
        await store.disableNetwork(binding.db);
        const deletion = store.deleteDoc(store.doc(binding.db, path)).then(() => 'committed', error => error.code);
        const pending = open(sdk, pinned);
        try {
            await vi.waitFor(() => expect(binding.barriers).toBe(1));
            expect(calls).toHaveLength(0);
        } finally {
            await store.enableNetwork(binding.db);
        }
        expect(await deletion).toBe(allowed ? 'committed' : 'permission-denied');
        await expect(pending).resolves.toMatchObject({ status: 'ready', model: { rosterSize: 1 } });
    }, 30000);

    it('refreshes an unchanged SDK principal on one read 401, and never falls back', async () => {
        const sdk = await principal('assistant', false);
        const refresh = vi.spyOn(sdk.sdk, 'getIdToken');
        try {
            replyStatus = () => calls.length === 1 ? 401 : undefined;
            await expect(open(sdk, pinned)).resolves.toMatchObject({ status: 'ready' });
            expect(calls[0].payload).toEqual(calls[1].payload);
            expect(refresh.mock.calls.filter(([force]) => force)).toHaveLength(1);
            calls.length = 0;
            refresh.mockClear();
            replyStatus = () => 401;
            await expect(open(sdk, pinned)).resolves.toEqual({ status: 'unavailable' });
            expect(calls).toHaveLength(2);
            expect(refresh.mock.calls.filter(([force]) => force)).toHaveLength(1);
        } finally {
            refresh.mockRestore();
        }
    }, 30000);

    it.each([false, true])('stops dispatch when an exact response settles after retirement (native=%s)', async (native) => {
        const session = await principal('owner', native);
        const controller = new AbortController();
        let release, notify;
        const paused = new Promise(resolve => { release = resolve; });
        const started = new Promise(resolve => { notify = resolve; });
        intercept = async call => {
            if (call.payload.documents?.[0].endsWith('/games/' + eventId)) {
                notify();
                await paused;
            }
            return call.body;
        };
        const retired = open(session, pinned, caller(controller));
        try {
            expect(await Promise.race([started.then(() => 'started'), retired])).toBe('started');
            const count = calls.length;
            controller.abort();
            await expect(retired).resolves.toBeUndefined();
            release();
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(calls).toHaveLength(count);
        } finally {
            release();
        }
        intercept = null;
        await expect(open(session, pinned)).resolves.toMatchObject({ status: 'ready' });
    }, 30000);
});
