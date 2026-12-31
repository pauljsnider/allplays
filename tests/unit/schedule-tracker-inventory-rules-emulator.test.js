import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminStore } from 'firebase-admin/firestore';
import { getStatConfigPresetById } from '@legacy/stat-config-presets.js';
import * as shippedApps from '@legacy/vendor/firebase-app.js';
import * as shippedAuth from '@legacy/vendor/firebase-auth.js';
import * as shippedStore from '@legacy/vendor/firebase-firestore.js';

const binding = vi.hoisted(() => ({ db: null, auth: null, calls: [], afterList: null, beforeBarrier: null, native: false }));
vi.mock('@legacy/firebase.js', async () => ({ ...await import('@legacy/vendor/firebase-firestore.js'), get db() { return binding.db; }, get auth() { return binding.auth; } }));
vi.mock('@legacy/firebase.js?v=4433200', async () => ({ ...await import('@legacy/vendor/firebase-firestore.js'), get db() { return binding.db; }, get auth() { return binding.auth; } }));
vi.mock('@legacy/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('../../apps/app/src/lib/firebaseAuthRuntime', async () => ({
    auth: binding.auth, onAuthStateChanged: (await import('@legacy/vendor/firebase-auth.js')).onAuthStateChanged
}));
vi.mock('../../apps/app/src/lib/nativeRuntime', async original => ({
    ...await original(), isNativeRuntime: () => binding.native
}));
vi.mock('@legacy/vendor/firebase-firestore.js', async original => {
    const sdk = await original();
    return {
        ...sdk,
        async waitForPendingWrites(db) {
            binding.calls.push('barrier');
            if (binding.beforeBarrier) await binding.beforeBarrier(binding.calls.filter(x => x === 'barrier').length);
            return sdk.waitForPendingWrites(db);
        },
        getDocFromServer(ref) {
            binding.calls.push(ref.path);
            return sdk.getDocFromServer(ref);
        },
        async getDocsFromServer(query) {
            binding.calls.push('inventory');
            const snapshot = await sdk.getDocsFromServer(query);
            if (binding.afterList) await binding.afterList(snapshot);
            return snapshot;
        },
        addDoc(collection, data) {
            binding.calls.push('add:' + collection.path);
            return sdk.addDoc(collection, data);
        },
        getCountFromServer(query) {
            binding.calls.push('count');
            return sdk.getCountFromServer(query);
        }
    };
});

// Run under firebase emulators:exec --only auth,firestore --project demo-schedule-tracker-inventory
// with TRACKER_INVENTORY_EMULATOR=1. No production client or shared emulator state is used.
const projectId = 'demo-schedule-tracker-inventory';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const hub = process.env.FIREBASE_EMULATOR_HUB;
const local = /^127\.0\.0\.1:\d+$/;
const unavailable = 'Tracker inventory unavailable.';

describe.skipIf(process.env.TRACKER_INVENTORY_EMULATOR !== '1')('schedule inventory using shipped Auth and Firestore', () => {
    const runId = randomUUID(), password = 'fixture-only-password';
    const uid = role => runId + '-' + role;
    const email = role => uid(role) + '@inventory.invalid';
    const teamId = role => runId + '-' + role;
    const team = role => 'teams/' + teamId(role);
    const profile = role => 'users/' + uid(role);
    const configs = role => team(role) + '/statTrackerConfigs';
    const targets = ['main', 'legacy-absent', 'legacy-empty', 'zero', 'one', '99', '100', '101', 'name-index'];
    const allowed = ['owner', 'assistant', 'legacy-absent', 'legacy-empty', 'admin'];
    const parents = ['parent', 'second-parent', 'unverified', 'admin'];
    const denied = ['other-coach', 'player', 'volunteer', 'scorer', 'official', 'newcomer'];
    const paths = new Set(), users = new Set(), priorGlobals = new Map();
    let app, adminApp, adminStore, adminAuth, load, scorekeeper, dom;
    let localFetch;

    async function create(path, data) {
        await adminStore.doc(path).create(data);
        paths.add(path);
    }

    beforeAll(async () => {
        expect([authHost, firestoreHost, hub].every(host => local.test(host))).toBe(true);
        expect(process.env.GCLOUD_PROJECT).toBe(projectId);
        localFetch = globalThis.fetch;
        const emulator = await (await localFetch('http://' + hub + '/emulators')).json();
        expect(emulator.auth.port).toBe(Number(authHost.split(':')[1]));
        expect(emulator.firestore.port).toBe(Number(firestoreHost.split(':')[1]));

        adminApp = initializeAdmin({ projectId }, runId);
        adminStore = getAdminStore(adminApp);
        adminAuth = getAdminAuth(adminApp);
        for (const role of new Set([...allowed, ...parents, ...denied])) {
            await adminAuth.createUser({
                uid: uid(role), email: email(role), password,
                emailVerified: ['assistant', 'legacy-absent', 'legacy-empty'].includes(role)
            });
            users.add(uid(role));
        }
        for (const role of parents) await create(profile(role), {
            parentTeamIds: [teamId('main'), teamId('other')],
            ...(role === 'admin' ? { isAdmin: true } : {}),
            ...(role === 'second-parent' ? { coachOf: [teamId('other')] } : {})
        });
        await create(team('other'), { ownerId: uid('other-coach') });
        for (const role of targets) await create(team(role), {
            sport: ' BaSkEtBaLl ',
            ...(role === 'legacy-absent' ? { ownerEmail: email(role).toUpperCase() } :
                role === 'legacy-empty' ? { ownerId: '', ownerEmailLower: email(role) } : { ownerId: uid('owner') }),
            ...(role === 'main' ? { adminEmails: [' ' + email('assistant') + ' ', email('unverified')] } : {})
        });
        await create(configs('main') + '/0', getStatConfigPresetById('basketball'));
        await create(configs('main') + '/named', { name: 'Z fixture' });
        await create(configs('one') + '/0', { name: 'Solo' });
        await create(configs('name-index') + '/named', { name: 'Fixture Soccer', baseType: 'soccer', columns: ['G'] });
        await create(configs('name-index') + '/unnamed', { label: 'Fixture basketball', baseType: 'basketball', columns: ['PTS'] });
        for (const target of ['99', '100', '101']) {
            const ids = Array.from({ length: Number(target) - 4 }, (_, i) => String(i).padStart(3, '0'))
                .concat(['z', 'é', '\uE000', '\u{10000}']);
            const batch = adminStore.batch();
            for (const id of ids) batch.create(adminStore.doc(configs(target) + '/' + id), {
                name: 'Same', ...(target === '101' && id === '\u{10000}' && { columns: ['PTS'], baseType: 'basketball' })
            });
            await batch.commit();
            for (const id of ids) paths.add(configs(target) + '/' + id);
        }

        dom = new JSDOM('', { url: 'http://' + firestoreHost });
        for (const key of ['window', 'document', 'XMLHttpRequest']) {
            priorGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] });
        }
        app = shippedApps.initializeApp({ projectId, apiKey: 'fixture' }, runId);
        binding.auth = shippedAuth.initializeAuth(app, { persistence: shippedAuth.inMemoryPersistence });
        shippedAuth.connectAuthEmulator(binding.auth, 'http://' + authHost, { disableWarnings: true });
        binding.db = shippedStore.initializeFirestore(app, { experimentalForceLongPolling: true });
        shippedStore.connectFirestoreEmulator(binding.db, '127.0.0.1', Number(firestoreHost.split(':')[1]));
        ({ loadScheduleStatTrackerConfigsForApp: load, loadScorekeeperStatTrackerConfigsForApp: scorekeeper } =
            await import('../../apps/app/src/lib/scheduleService'));
    }, 60_000);

    afterAll(async () => {
        try {
            try { if (binding.db) await shippedStore.terminate(binding.db); }
            finally { if (app) await shippedApps.deleteApp(app); }
        } finally {
            dom?.window.close();
            for (const [key, descriptor] of priorGlobals) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else delete globalThis[key];
            }
            try {
                if (paths.size) {
                    const batch = adminStore.batch();
                    for (const path of paths) batch.delete(adminStore.doc(path));
                    await batch.commit();
                }
            } finally {
                try { if (users.size) await adminAuth.deleteUsers([...users]); }
                finally { if (adminApp) await deleteAdmin(adminApp); }
            }
        }
    }, 60_000);

    beforeEach(() => {
        binding.calls.length = 0;
        binding.afterList = null;
        binding.beforeBarrier = null;
    });

    async function login(role) {
        if (!role) return shippedAuth.signOut(binding.auth);
        return shippedAuth.signInWithEmailAndPassword(binding.auth, email(role), password);
    }

    const ref = p => shippedStore.doc(binding.db, p);
    const collection = p => shippedStore.collection(binding.db, p);
    const inventory = (actor, target = 'main') => load(teamId(target), actor ? {
        uid: uid(actor), isAdmin: !allowed.includes(actor), coachOf: [teamId(target)], emailVerified: actor === 'unverified'
    } : null, { purpose: 'single-create', isCurrent: () => true });

    it('admits only current staff, separately from canonical get, public list, and game creation', async () => {
        for (const role of allowed) {
            await login(role);
            const target = role.startsWith('legacy-') ? role : 'main';
            const canonical = team(target);
            const proof = role === 'admin' ? [canonical, profile(role)] : [canonical];
            binding.calls.length = 0;
            await expect(inventory(role, target)).resolves.toMatchObject({ sport: 'BaSkEtBaLl', capped: false });
            expect(binding.calls).toEqual(['barrier', ...proof, 'barrier', 'inventory', 'barrier', 'count', ...proof]);
        }
        for (const role of [...parents.filter(r => r !== 'admin'), ...denied, null]) {
            await login(role);
            const canonicalRead = shippedStore.getDocFromServer(ref(team('main')));
            if (parents.includes(role)) await expect(canonicalRead).resolves.toMatchObject({ id: teamId('main') });
            else await expect(canonicalRead).rejects.toMatchObject({ code: 'permission-denied' });
            await expect(shippedStore.getDocsFromServer(collection(configs('main')))).resolves.toMatchObject({ size: 2 });
            await expect(shippedStore.setDoc(ref(team('main') + '/games/denied-' + (role || 'visitor')), { type: 'game' })).rejects
                .toMatchObject({ code: 'permission-denied' });
            binding.calls.length = 0;
            await expect(inventory(role)).rejects.toThrow(unavailable);
            expect(binding.calls).toEqual(!role ? [] : parents.includes(role) ?
                ['barrier', team('main'), profile(role)] : ['barrier', team('main')]);
        }
    }, 60_000);

    it('gates the rendered create, persists the capped ID or None, and cannot opt out of staff authorization', async () => {
        const { createElement } = await import('react');
        const { act, render, fireEvent, waitFor, within } = await import('@testing-library/react/pure');
        const { ScheduleStaffTools } = await import('../../apps/app/src/components/schedule/ScheduleStaffTools');
        const { mapScheduleEventRecord } = await import('../../apps/app/src/lib/firestore/mappers');
        const { updateScheduledGameForApp } = await import('../../apps/app/src/lib/scheduleService');
        const games = target => adminStore.collection(team(target) + '/games');
        function tools(actor, target) {
            const status = vi.fn();
            const user = { uid: uid(actor), email: email(actor), coachOf: [teamId(target)] };
            const view = render(createElement(ScheduleStaffTools, {
                auth: { user }, selectedTeamId: teamId(target), open: true,
                manageableTeamOptions: [{ teamId: teamId(target), teamName: 'Fixture team' }],
                onRefresh: async () => {}, onStatusMessage: status, onClearError: vi.fn()
            }));
            const region = view.getByRole('region', { name: 'Create game' });
            const panel = within(region);
            fireEvent.change(panel.getByLabelText('Opponent'), { target: { value: 'Fixture opponents' } });
            return { ...view, panel, user, status, submit: () => fireEvent.submit(region.querySelector('form')) };
        }

        await login('owner');
        const target = '101', assigned = '000';
        // Make this ID present in the ID-ordered window but absent from the ordinary name window.
        const config = adminStore.doc(configs(target) + '/' + assigned);
        const previous = (await config.get()).data();
        await config.update({ name: 'ZZZ fixture' });
        let release = () => {};
        let held = false;
        binding.afterList = () => new Promise(resolve => { release = resolve; held = true; });
        const owner = tools('owner', target);
        try {
            await waitFor(() => expect(held).toBe(true), { timeout: 7000 });
            owner.submit();
            expect((await games(target).get()).size).toBe(0);
            binding.afterList = null;
            await act(async () => release());
            await owner.panel.findByRole('option', { name: 'ZZZ fixture' });
            const tracker = owner.panel.getByLabelText('Tracker config');
            const ordinary = await load(teamId(target), owner.user);
            expect(Array.from(tracker.options, option => option.value)).toEqual(
                expect.arrayContaining(ordinary.map(option => option.id))
            );
            owner.submit();
            expect((await games(target).get()).size).toBe(0);
            fireEvent.change(tracker, { target: { value: assigned } });
            owner.submit();
            await waitFor(async () => expect((await games(target).get()).size).toBe(1), { timeout: 7000 });
            const [game] = (await games(target).get()).docs;
            paths.add(game.ref.path);
            const stored = game.data();
            expect(mapScheduleEventRecord(stored, game.id).statTrackerConfigId).toBe(assigned);
            expect(ordinary.some(option => option.id === assigned)).toBe(false);
            const edit = { opponent: stored.opponent, startDate: stored.date.toDate(), location: 'Fixture court' };
            await updateScheduledGameForApp(teamId(target), game.id, { ...edit, statTrackerConfigId: assigned }, owner.user);
            expect((await game.ref.get()).data().statTrackerConfigId).toBe(assigned);
            await updateScheduledGameForApp(teamId(target), game.id, { ...edit, statTrackerConfigId: '' }, owner.user);
            expect((await game.ref.get()).data().statTrackerConfigId).toBeNull();

            await owner.panel.findByRole('option', { name: 'ZZZ fixture' });
            fireEvent.change(owner.panel.getByLabelText('Opponent'), { target: { value: 'Fixture None' } });
            fireEvent.change(tracker, { target: { value: '' } });
            owner.submit();
            await waitFor(async () => expect((await games(target).get()).size).toBe(2), { timeout: 7000 });
            const none = (await games(target).get()).docs.find(row => row.id !== game.id);
            paths.add(none.ref.path);
            expect(none.data().statTrackerConfigId).toBeNull();

            await owner.panel.findByRole('option', { name: 'ZZZ fixture' });
            fireEvent.change(owner.panel.getByLabelText('Opponent'), { target: { value: 'Fixture name window' } });
            fireEvent.change(tracker, { target: { value: '\u{10000}' } });
            owner.submit();
            await waitFor(async () => expect((await games(target).get()).size).toBe(3), { timeout: 7000 });
            const named = (await games(target).get()).docs.find(row => row.data().opponent === 'Fixture name window');
            expect(named.data().statTrackerConfigId).toBe('\u{10000}');
        } finally {
            binding.afterList = null;
            release();
            owner.unmount();
            await config.set(previous);
            for (const game of (await games(target).get()).docs) paths.add(game.ref.path);
        }

        const legacy = tools('owner', 'name-index');
        try {
            await legacy.panel.findByRole('option', { name: 'Fixture Soccer' });
            const tracker = legacy.panel.getByLabelText('Tracker config');
            const ordinary = await load(teamId('name-index'), legacy.user);
            expect(ordinary.map(option => option.id)).toEqual(['named']);
            expect(Array.from(tracker.options, option => option.value)).toContain('named');
            expect(tracker.value).not.toBe('');
            fireEvent.change(tracker, { target: { value: 'named' } });
            legacy.submit();
            await waitFor(async () => expect((await games('name-index').get()).size).toBe(1), { timeout: 7000 });
            expect((await games('name-index').get()).docs[0].data().statTrackerConfigId).toBe('named');
        } finally {
            legacy.unmount();
            for (const game of (await games('name-index').get()).docs) paths.add(game.ref.path);
        }

        await login('unverified');
        const denied = tools('unverified', 'main');
        try {
            await denied.panel.findByText('Could not load tracker configs.');
            fireEvent.click(denied.panel.getByRole('button', { name: 'Use no tracker config' }));
            denied.submit();
            await waitFor(() => expect(denied.panel.getByRole('button', { name: 'Create game' }).disabled).toBe(false), { timeout: 7000 });
            expect(binding.calls).toContain('add:' + team('main') + '/games');
            expect((await games('main').get()).size).toBe(0);
            expect(denied.status).not.toHaveBeenCalledWith('Game created and schedule refreshed.');
        } finally {
            denied.unmount();
            for (const game of (await games('main').get()).docs) paths.add(game.ref.path);
        }
    }, 30_000);

    it('agrees with current rules on generated canonical/legacy staff combinations', async () => {
        const { trackerCredential, trackerDirectStaff } = await import('../../apps/app/src/lib/scheduleTrackerInventory');
        await login('assistant');
        const token = await binding.auth.currentUser.getIdToken();
        const facts = trackerCredential(token, uid('assistant'), projectId);
        const address = email('assistant'), wrong = email('other-coach');
        const combinations = [];
        for (const ownerId of [undefined, '', uid('assistant'), uid('owner')])
            for (const ownerEmail of [undefined, '', address.toUpperCase(), wrong])
                for (const ownerEmailLower of [undefined, address, wrong])
                    for (const adminEmails of [undefined, [], [address], [' ' + address + ' '], ['  ' + address]]) {
                        combinations.push(Object.fromEntries(Object.entries({ ownerId, ownerEmail, ownerEmailLower, adminEmails })
                            .filter(([, value]) => value !== undefined)));
                    }
        const matrixPaths = combinations.map((_, index) => team('role-matrix-' + index));
        const batch = adminStore.batch();
        for (const [index, row] of combinations.entries()) batch.create(adminStore.doc(matrixPaths[index]), row);
        await batch.commit();
        try {
            for (let start = 0; start < combinations.length; start += 20) {
                await Promise.all(combinations.slice(start, start + 20).map(async (row, index) => {
                    const actual = await shippedStore.getDocFromServer(ref(matrixPaths[start + index])).then(snapshot => snapshot.exists(), error => {
                        expect(error.code).toBe('permission-denied');
                        return false;
                    });
                    expect(trackerDirectStaff(row, uid('assistant'), facts), 'staff matrix case ' + (start + index)).toBe(actual);
                }));
            }
        } finally {
            const cleanup = adminStore.batch();
            for (const path of matrixPaths) cleanup.delete(adminStore.doc(path));
            await cleanup.commit();
        }
    }, 60_000);

    it.each(['admin', 'assistant'])('rechecks staff who lose authority but retain parent access: %s', async actor => {
        if (actor === 'assistant') await create(profile(actor), { parentTeamIds: [teamId('main')] });
        await login(actor);
        const changed = adminStore.doc(actor === 'admin' ? profile(actor) : team('main'));
        const original = (await changed.get()).data();
        binding.afterList = async () => { await changed.update(actor === 'admin' ? { isAdmin: false } : { adminEmails: [] }); };
        try {
            await expect(inventory(actor)).rejects.toThrow(unavailable);
            expect(binding.calls.filter(x => x === team('main'))).toHaveLength(2);
            expect(binding.calls.at(-1)).toBe(profile(actor));
            await expect(shippedStore.getDocFromServer(ref(team('main')))).resolves.toMatchObject({ id: teamId('main') });
        } finally {
            binding.afterList = null;
            await changed.set(original);
        }
    }, 30_000);

    it('returns the exact ID window, including tied Unicode IDs at the cap and fresh sparse data', async () => {
        await login('owner');
        for (const [target, size, tail] of [
            ['zero', 0, []], ['one', 1, ['0']], ['99', 99, ['z', 'é', '\uE000', '\u{10000}']],
            ['100', 100, ['z', 'é', '\uE000', '\u{10000}']], ['101', 101, ['z', 'é', '\uE000']]
        ]) {
            const result = await inventory('owner', target);
            expect(result).toMatchObject({ sport: 'BaSkEtBaLl', capped: size >= 100 });
            expect(result.options).toHaveLength(Math.min(size, 100));
            if (tail.length) expect(result.options.slice(-tail.length).map(row => row.id)).toEqual(tail);
        }
        const singleton = adminStore.doc(configs('one') + '/0');
        await singleton.update({ name: 'Updated by observer' });
        try {
            await expect(inventory('owner', 'one')).resolves.toMatchObject({ options: [{ id: '0', name: 'Updated by observer', columns: [] }] });
            await shippedStore.disableNetwork(binding.db);
            await expect(inventory('owner', 'one')).rejects.toThrow(unavailable);
        } finally {
            await shippedStore.enableNetwork(binding.db);
            await singleton.update({ name: 'Solo' });
        }
    }, 40_000);

    it('shows why name ordering is incomplete and rejects rather than filtering an invalid row', async () => {
        await login('owner');
        const target = 'name-index';
        const by = key => shippedStore.getDocsFromServer(shippedStore.query(collection(configs(target)), shippedStore.orderBy(key)));
        expect((await by('name')).docs.map(row => row.id)).toEqual(['named']);
        expect((await by(shippedStore.documentId())).docs.map(row => row.id)).toEqual(['named', 'unnamed']);
        await expect(inventory('owner', target)).rejects.toThrow(unavailable);
        expect(binding.calls.filter(x => x === team(target))).toHaveLength(1);
    }, 30_000);

    it('does not turn an empty name window into verified empty inventory', async () => {
        await login('owner');
        const path = configs('zero') + '/label-only';
        await create(path, { label: 'Unnamed fixture' });
        try {
            await expect(load(teamId('zero'), { uid: uid('owner') }, {
                purpose: 'single-create', isCurrent: () => true, includeNameWindow: true
            })).rejects.toThrow(unavailable);
        } finally {
            await adminStore.doc(path).delete();
            paths.delete(path);
        }
    });

    it('keeps existing staff arrays and the assigned scorekeeper lookup beyond the bounded window', async () => {
        await login('owner');
        const actor = { uid: uid('owner') };
        const ordinary = await load(teamId('101'), actor);
        expect(Array.isArray(ordinary)).toBe(true);
        expect(ordinary).toHaveLength(100);
        await login('scorer');
        binding.calls.length = 0;
        const assigned = await scorekeeper(teamId('101'), { uid: uid('scorer') }, {
            teamId: teamId('101'), type: 'game', isDbGame: true, canUpdateScore: true
        });
        expect(assigned).toHaveLength(101);
        expect(assigned.find(option => option.id === '\u{10000}')).toMatchObject({ id: '\u{10000}', columns: ['PTS'] });
        expect(binding.calls).not.toContain(team('101'));
    }, 30_000);

    it('matches the SDK cap with a real REST continuation on the native route', async () => {
        await login('owner');
        const sdkWindow = await inventory('owner', '101');
        const token = await binding.auth.currentUser.getIdToken();
        await login(null);
        const sessionKey = 'allplays-native-auth-session';
        binding.native = true;
        window.localStorage.setItem(sessionKey, JSON.stringify({
            uid: uid('owner'), provider: 'rest', idToken: token, refreshToken: 'test-only',
            expirationTime: Date.now() + 300000
        }));
        const root = `/v1/projects/${projectId}/databases/(default)/documents/`;
        const calls = [];
        let tokenFromFirstPage;
        vi.stubGlobal('fetch', async (destination, init) => {
            const url = new URL(destination);
            expect(url.origin).toBe('https://firestore.googleapis.com');
            expect(url.pathname.startsWith(root)).toBe(true);
            expect(init.method).toBe(url.pathname.endsWith(':runQuery') ? 'POST' : 'GET');
            calls.push(url);
            const loopback = new URL(url.pathname + url.search, 'http://' + firestoreHost);
            if (url.pathname === root + configs('101') && !url.searchParams.has('pageToken')) {
                // Drive a real short first page so the overload must continue.
                expect(url.searchParams.get('pageSize')).toBe('100');
                loopback.searchParams.set('pageSize', '98');
            }
            const response = await localFetch(loopback, init);
            expect(response.status).toBe(200);
            const body = await response.json();
            if (loopback.searchParams.get('pageSize') === '98') {
                expect(body.documents).toHaveLength(98);
                tokenFromFirstPage = body.nextPageToken;
                expect(typeof tokenFromFirstPage).toBe('string');
            }
            return { url: destination, status: response.status, redirected: false, json: async () => body };
        });
        try {
            await expect(inventory('owner', '101')).resolves.toEqual(sdkWindow);
            expect(calls.map(url => url.pathname.slice(root.length))).toEqual([
                team('101'), configs('101'), configs('101'), team('101')
            ]);
            expect(Object.fromEntries(calls[2].searchParams)).toEqual({ pageSize: '2', pageToken: tokenFromFirstPage });
            const readSingle = target => load(teamId(target), { uid: uid('owner') }, {
                purpose: 'single-create', isCurrent: () => true, includeNameWindow: true
            });
            await expect(readSingle('101')).resolves.toMatchObject({ capped: true, nameWindowOnly: false });
            await expect(readSingle('name-index')).resolves.toMatchObject({
                capped: false, nameWindowOnly: true, options: [{ id: 'named', name: 'Fixture Soccer' }]
            });
            expect(calls.filter(url => url.pathname.endsWith(':runQuery')).map(url => url.pathname.slice(root.length)))
                .toEqual([team('101') + ':runQuery', team('name-index') + ':runQuery']);

        } finally {
            window.localStorage.removeItem(sessionKey);
            binding.native = false;
            vi.unstubAllGlobals();
        }
    }, 30_000);

    it('rejects a shifted capped window after the omitted row is restored before counting', async () => {
        await login('owner');
        const target = '101', path = configs(target) + '/000';
        const record = adminStore.doc(path), stored = (await record.get()).data();
        let removed = false;
        binding.beforeBarrier = async n => {
            if (n === 2) { await record.delete(); removed = true; }
        };
        binding.afterList = async snapshot => {
            expect(snapshot.metadata.fromCache).toBe(false);
            expect(snapshot.metadata.hasPendingWrites).toBe(false);
            expect(snapshot.size).toBe(100);
            expect(snapshot.docs.at(-1)?.id).toBe('\u{10000}');
            await record.create(stored);
            removed = false;
        };
        try {
            await expect(inventory('owner', target)).rejects.toThrow(unavailable);
            expect(binding.calls).toEqual(['barrier', team(target), 'barrier', 'inventory', 'barrier', 'count']);
        } finally {
            binding.beforeBarrier = binding.afterList = null;
            if (removed) await record.create(stored);
        }
        await expect(inventory('owner', target)).resolves.toMatchObject({
            capped: true, options: expect.arrayContaining([{ id: '000', name: 'Same', columns: [], baseType: null }])
        });
    }, 30_000);

    it.each(['owner', 'parent'])('blocks a queued local delete until settlement then reads the authoritative window: %s', async actor => {
        await login(actor);
        const target = actor === 'owner' ? '101' : 'main';
        const id = actor === 'owner' ? '000' : '0';
        const path = configs(target) + '/' + id;
        const stored = (await adminStore.doc(path).get()).data();
        let write;
        await shippedStore.disableNetwork(binding.db);
        try {
            write = shippedStore.deleteDoc(ref(path)).then(() => 'confirmed', error => error.code);
            await expect(inventory(actor, target)).rejects.toThrow(unavailable);
            expect(binding.calls).toEqual(['barrier']);
            await shippedStore.enableNetwork(binding.db);
            expect(await write).toBe(actor === 'owner' ? 'confirmed' : 'permission-denied');
            await login('owner');
            const result = await inventory('owner', target);
            expect(result.options.some(row => row.id === id)).toBe(actor === 'parent');
            if (actor === 'owner') {
                expect(result.capped).toBe(true);
                expect(result.options.at(-1)?.id).toBe('\u{10000}');
            }
        } finally {
            await shippedStore.enableNetwork(binding.db);
            if (await write === 'confirmed') await adminStore.doc(path).create(stored);
        }
    }, 40_000);
});
