import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import * as shippedApps from '../../js/vendor/firebase-app.js';
import * as shippedAuth from '../../js/vendor/firebase-auth.js';
import * as shippedFunctions from '../../js/vendor/firebase-functions.js';
import * as shippedStore from '../../js/vendor/firebase-firestore.js';
import * as store from 'firebase/firestore';
import { resolveGameDayEntry } from '../../js/game-day-entry-resolver.js';
import { createGameDayEntryReads } from '../../js/game-day-entry-reads.js';

const classicBinding = vi.hoisted(() => ({ current: null }));
vi.mock('../../js/firebase.js?v=4433200', async () => ({
    ...await import('../../js/vendor/firebase-firestore.js'),
    db: null, functions: null, auth: { get currentUser() { return classicBinding.current?.auth?.currentUser; } },
    ...Object.fromEntries(['httpsCallable', 'collection', 'collectionGroup', 'doc', 'query',
        'orderBy', 'where', 'getDocs', 'getDoc', 'updateDoc', 'deleteDoc', 'setDoc'].map(name => [name, (...args) => classicBinding.current[name](...args)]))
}));
vi.mock('../../js/firebase-images.js?v=18', () => ({ imageStorage: null, ensureImageAuth: () => {}, requireImageAuth: () => {} }));
vi.mock('../../js/firebase-app-check-rest.js?v=2', () => ({ getPrimaryAppCheckHeaders: () => ({}) }));
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer, getFirestore } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { getGames, getGameDayTeamContext, updateGame, submitRsvpForPlayer } from '../../js/db.js';
import { buildLineupDraftPayload } from '../../js/game-day-lineup-publish.js';
import { readRequestedGame, shouldRecoverGame, readSharedGames, remergeWithRecoveredGame } from '../../js/game-day-requested-game.js';
import { pickBestGameId, normalizeGameDayUrl } from '../../js/game-day-entry.js';

const requireFunctions = createRequire(new URL('../../functions/package.json', import.meta.url));
const projectId = 'demo-game-day-candidates';
const team = 'teams/private-team';
const password = 'emulator-only-password';
const selected = (memberIds) => ({ mode: 'selected', memberIds });
const confirmed = { mode: 'all_confirmed' };
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const hub = process.env.FIREBASE_EMULATOR_HUB;
const loopback = /^(?:127\.0\.0\.1|localhost):\d+$/;

describe.skipIf(process.env.GAME_DAY_CANDIDATES_EMULATOR !== '1')('Game Day callable and scoped Firestore rules', () => {
    const apps = [];
    let appNumber = 0;
    let adminApp, db, functionsPort;
    const email = uid => `${uid}@fixture.invalid`;

    beforeAll(async () => {
        // Never run the fixture against anything but the isolated demo suite.
        expect([authHost, firestoreHost, hub].every(host => loopback.test(host))).toBe(true);
        expect(process.env.GCLOUD_PROJECT).toBe(projectId);
        const response = await fetch(`http://${hub}/emulators`);
        const emulators = await response.json();
        expect(loopback.test(`${emulators.functions.host}:${emulators.functions.port}`)).toBe(true);
        functionsPort = emulators.functions.port;
        const admin = requireFunctions('firebase-admin');
        adminApp = admin.initializeApp({ projectId }, projectId);
        db = adminApp.firestore();

        await Promise.all(['owner', 'score', 'stream', 'video', 'legacy', 'unverified', 'parent',
            'confirmed-video', 'other', 'legacy-admin', 'verified-admin', 'flag', 'new', 'assistant', 'media'].map(uid => adminApp.auth().createUser({
            uid, email: email(uid), password, emailVerified: ['legacy', 'legacy-admin', 'verified-admin'].includes(uid)
        })));
        const docs = {
            [team]: {
                ownerId: 'owner', isPublic: false, streamAccessMode: 'selected_volunteers',
                streamVolunteerEmails: [email('legacy'), email('unverified')],
                adminEmails: [` ${email('legacy-admin')} `],
                teamPermissions: {
                    scorekeeping: confirmed, streaming: selected(['stream']), videography: selected(['video'])
                }
            },
            [`${team}/games/a`]: { type: 'game', liveStatus: 'live', date: 0 },
            [`${team}/games/b`]: { id: 'stored-id', type: 'game', date: 1000, sharedGameId: 'other-game', extra: 'private' },
            [`${team}/games/practice`]: { type: 'practice' },
            [`${team}/games/shared::synthetic`]: { type: 'game' },
            [`${team}/games/deleted`]: { status: 'deleted', liveStatus: 'live' },
            [`${team}/players/player`]: { name: 'fixture' },
            [`${team}/games/b/coachNotes/main`]: { text: 'private fixture' },
            [`${team}/games/a/rsvps/score`]: { response: '', status: 'yes' },
            [`${team}/games/b/rsvps/score`]: { status: 'attending', note: 'private fixture' },
            [`${team}/games/b/rsvps/parent`]: { response: 'going' },
            'users/parent': { parentTeamIds: ['private-team'] },
            'teams/other': { ownerId: 'other', teamPermissions: { videography: confirmed } },
            'teams/other/games/game': { type: 'game' },
            'teams/other/games/game/rsvps/confirmed-video': { response: 'confirmed' }
        };
        const batch = db.batch();
        for (const [path, value] of Object.entries(docs)) batch.set(db.doc(path), value);
        await batch.commit();
    }, 60_000);

    afterAll(async () => {
        await Promise.all(apps.map(deleteApp));
        if (adminApp) await adminApp.delete();
    });

    async function client(uid = 'signed-out') {
        const app = initializeApp({ projectId, apiKey: 'emulator-only' }, `client-${++appNumber}`);
        apps.push(app);
        const auth = getAuth(app);
        connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
        if (uid !== 'signed-out') await signInWithEmailAndPassword(auth, email(uid), password);
        const firestore = getFirestore(app);
        connectFirestoreEmulator(firestore, '127.0.0.1', Number(firestoreHost.split(':')[1]));
        const functions = getFunctions(app);
        connectFunctionsEmulator(functions, '127.0.0.1', functionsPort);
        const callable = httpsCallable(functions, 'listGameDayCandidates');
        return {
            reads: createGameDayEntryReads({ ...store, db: firestore, functions, httpsCallable }),
            sharedQuery: (field, teamId) => getDocsFromServer(store.query(store.collectionGroup(firestore, 'sharedGames'), store.where(field, '==', teamId))),
            entry: async (data = { teamId: 'entry-team' }) => (await httpsCallable(functions, 'getGameDayEntryContext')(data)).data,
            general: async data => (await httpsCallable(functions, 'getDelegatedTeamContext')(data)).data.item,
            list: async (teamId = 'private-team') => (await callable({ teamId })).data.items,
            read: path => getDocFromServer(doc(firestore, path)),
            listGames: (path = team) => getDocsFromServer(collection(firestore, `${path}/games`))
        };
    }

    it('uses exact scoped grants and leaves private reads protected', async () => {
        for (const uid of ['owner', 'stream', 'video', 'legacy', 'legacy-admin']) {
            const actor = await client(uid);
            const items = await actor.list();
            expect(await actor.reads.candidates('private-team')).toEqual({ items });
            expect((await actor.reads.context('private-team')).item.id).toBe('private-team');
            expect(await actor.reads.detail('private-team', { kind: 'ordinary', id: 'b' })).toMatchObject({ id: 'b', teamId: 'private-team' });
            expect(items).toEqual([
                { id: 'a', type: 'game', date: 0, status: 'scheduled', liveStatus: 'live' },
                { id: 'b', type: 'game', date: 1000, status: 'scheduled', liveStatus: '' }
            ]);
            for (const item of items) expect((await actor.read(`${team}/games/${item.id}`)).exists()).toBe(true);
        }
        const score = await client('score');
        const parent = await client('parent');
        expect((await parent.read(`${team}/games/a`)).exists()).toBe(true);
        for (const actor of [score, parent]) {
            const items = await actor.list();
            expect(items.map(({ id }) => id)).toEqual(['b']);
            expect(pickBestGameId(items, null, new Date(0))).toBe('b');
            expect(pickBestGameId(items, 'a', new Date(0))).toBe('b');
            expect((await actor.read(`${team}/games/b`)).exists()).toBe(true);
        }
        for (const path of [`${team}/games/a`, `${team}/players/player`,
            `${team}/games/b/coachNotes/main`, 'teams/other/games/game']) {
            await expect(score.read(path)).rejects.toMatchObject({ code: 'permission-denied' });
        }
        await expect(score.listGames()).rejects.toMatchObject({ code: 'permission-denied' });

        const video = await client('confirmed-video');
        expect((await video.read('teams/other/games/game')).exists()).toBe(true);
        await expect(video.list('other')).rejects.toMatchObject({ code: 'functions/permission-denied' });
        for (const uid of ['other', 'unverified']) {
            const actor = await client(uid);
            await expect(actor.read(`${team}/games/b`)).rejects.toMatchObject({ code: 'permission-denied' });
            await expect(actor.list()).rejects.toMatchObject({ code: 'functions/permission-denied' });
        }
        await expect((await client()).list()).rejects.toMatchObject({ code: 'functions/unauthenticated' });

        await db.doc(`${team}/games/b/rsvps/score`).delete();
        await expect(score.list()).rejects.toMatchObject({ code: 'functions/permission-denied' });
    }, 90_000);

    it('keeps entry grants separate from general context and server reads through revocation', async () => {
        const root = 'teams/entry-team';
        const scope = { teamId: 'entry-team', gameId: 'game' };
        const game = `${root}/games/game`;
        const note = `${game}/coachNotes/main`;
        const notAllowed = { code: 'functions/permission-denied', message: expect.stringMatching(/^No current Game Day access was found\.(?: \[403\])?$/) };
        const deniedRead = { code: 'permission-denied' };
        const permissions = { scorekeeping: confirmed, streaming: selected(['stream']), videography: selected(['legacy-admin', 'video']) };
        const teamFixture = { ownerId: 'owner', adminEmails: [` ${email('legacy-admin')} `, email('verified-admin')],
            streamAccessMode: 'selected_volunteers', streamVolunteerEmails: [email('legacy'), email('unverified')],
            teamPermissions: { ...permissions, teamMediaManagement: selected(['media']) }, assistantCoachIds: ['assistant'], privateField: 'sentinel' };
        const fixtures = {
            [root]: teamFixture,
            [game]: { date: 10, id: 'not-the-path', sharedGameId: 'legacy-link', privateField: 'sentinel' },
            [note]: { text: 'sentinel' },
            [`${root}/games/empty-mask`]: { date: null, privateField: 'sentinel' },
            [`${root}/games/practice`]: { type: 'practice' },
            [`${game}/rsvps/video`]: { status: 'attending', privateField: 'sentinel' },
            [`${game}/rsvps/score`]: { response: 'confirmed' },
            'users/other': { isAdmin: true },
            'users/flag': { isPlatformAdmin: true },
            'users/media': { parentTeamIds: [scope.teamId] },
            'users/assistant': { coachTeamIds: [scope.teamId] },
            'leagues/home/sharedGames/same': { id: 'stored', homeTeamId: scope.teamId, awayTeamId: 'private-team', awayTeamName: 'Away' },
            'leagues/away/sharedGames/same': { homeTeamId: 'private-team', awayTeamId: scope.teamId, homeTeamName: 'Home' },
            'users/legacy-admin': { parentTeamIds: [scope.teamId], isPlatformAdmin: true },
            'users/score': { parentTeamIds: [scope.teamId] },
            'users/parent': { parentTeamIds: ['private-team', scope.teamId] },
            'teams/entry-legacy-owner': { ownerId: '', ownerEmail: email('legacy') },
            'teams/entry-legacy-owner/games/game': { type: 'game' },
            'teams/entry-legacy-owner/games/game/coachNotes/main': { text: 'sentinel' }
        };
        const batch = db.batch();
        for (const [path, value] of Object.entries(fixtures)) batch.set(db.doc(path), value);
        await batch.commit();

        const manager = await client('legacy-admin');
        const global = await client('other');
        const owner = await client('owner');
        const legacy = await client('legacy');
        for (const [actor, path] of [[owner, root], [manager, root], [global, root], [legacy, 'teams/entry-legacy-owner']]) {
            const scoped = { ...scope, teamId: path.split('/')[1] };
            const { item } = await actor.entry(scoped);
            expect(item.delegatedAccess).toMatchObject({ full: true,
                modes: { scorekeeping: 'full', streaming: 'full', videography: 'full', media: 'full' } });
            expect(item).not.toHaveProperty('privateField');
            expect((await actor.listGames(path)).size).toBeGreaterThan(0);
            expect((await actor.read(`${path}/games/game`)).exists()).toBe(true);
            expect((await actor.read(`${path}/games/game/coachNotes/main`)).exists()).toBe(true);
        }
        for (const actor of [owner, manager, global, await client('verified-admin')]) {
            const { item } = await actor.reads.context(scope.teamId);
            expect(item.delegatedAccess.full).toBe(true);
            expect((await actor.reads.managerGames(scope.teamId)).map(row => row.id)).toEqual(['empty-mask', 'game']);
            expect(await actor.reads.detail(scope.teamId, { kind: 'ordinary', id: 'practice' })).toMatchObject({ id: 'practice' });
        }
        for (const uid of ['flag', 'new', 'assistant', 'media', 'signed-out']) {
            const actor = await client(uid);
            const code = uid === 'signed-out' ? 'functions/unauthenticated' : notAllowed.code;
            await expect(actor.reads.context(scope.teamId)).rejects.toMatchObject({ code });
            await expect(actor.reads.candidates(scope.teamId)).rejects.toMatchObject({ code });
            if (uid === 'media') expect((await actor.reads.managerGames(scope.teamId)).map(row => row.id)).toContain('game');
            else await expect(actor.reads.managerGames(scope.teamId)).rejects.toMatchObject(deniedRead);
        }
        expect((await owner.entry({ ...scope, gameId: 'empty-mask' })).item.id).toBe(scope.teamId);
        await expect(owner.entry({ ...scope, gameId: 'missing' })).rejects.toMatchObject({ code: 'functions/not-found', message: expect.stringMatching(/^Game not found\.(?: \[404\])?$/) });
        await expect(owner.entry({ teamId: 'missing' })).rejects.toMatchObject({ code: 'functions/not-found', message: expect.stringMatching(/^Team not found\.(?: \[404\])?$/) });
        await expect(owner.entry({ ...scope, gameId: 'practice' })).rejects.toMatchObject(notAllowed);
        await expect(owner.entry({ ...scope, gameId: 'shared::game' })).rejects.toMatchObject({ code: 'functions/invalid-argument' });
        await expect((await client()).entry()).rejects.toMatchObject({ code: 'functions/unauthenticated' });

        for (const [uid, key] of [['stream', 'streaming'], ['legacy', 'streaming'], ['video', 'videography']]) {
            const actor = await client(uid);
            expect((await actor.entry()).item.teamPermissions).toEqual({ [key]: selected([uid]) });
            expect((await actor.read(game)).exists()).toBe(true);
            await expect(actor.read(note)).rejects.toMatchObject(deniedRead);
            if (uid === 'video') expect((await actor.entry(scope)).item.teamPermissions).toEqual({
                videography: selected([uid]), scorekeeping: { ...confirmed, memberIds: [] }
            });
        }
        const unverified = await client('unverified');
        await expect(unverified.entry(scope)).rejects.toMatchObject(notAllowed);
        await expect(unverified.read(game)).rejects.toMatchObject(deniedRead);
        const videoOnly = await client('confirmed-video');
        await expect(videoOnly.entry({ teamId: 'other', gameId: 'game' })).rejects.toMatchObject(notAllowed);
        expect((await videoOnly.read('teams/other/games/game')).exists()).toBe(true);

        const expectReader = async actor => {
            expect((await actor.listGames(root)).size).toBeGreaterThan(0);
            expect((await actor.read(game)).exists()).toBe(true);
            await expect(actor.read(note)).rejects.toMatchObject(deniedRead);
        };
        const parent = await client('parent');
        await expectReader(parent);
        await expect(parent.entry(scope)).rejects.toMatchObject(notAllowed);
        await expect(parent.reads.context(scope.teamId)).rejects.toMatchObject(notAllowed);
        expect((await parent.reads.managerGames(scope.teamId)).map(row => row.id)).toContain('game');
        const stream = await client('stream');
        expect(await stream.reads.sharedGames(scope.teamId)).toEqual([]);
        for (const field of ['homeTeamId', 'awayTeamId']) await expect(stream.sharedQuery(field, scope.teamId)).rejects.toMatchObject(deniedRead);
        const shared = await parent.reads.sharedGames(scope.teamId);
        expect(shared.map(row => row.sharedGamePath)).toEqual(['leagues/home/sharedGames/same', 'leagues/away/sharedGames/same']);
        for (const [i, row] of shared.entries()) {
            expect((await parent.read(row.sharedGamePath)).exists()).toBe(true);
            await expect(stream.read(row.sharedGamePath)).rejects.toMatchObject(deniedRead);
            expect(await parent.reads.detail(scope.teamId, { kind: 'shared', row })).toMatchObject({
                id: 'shared_' + encodeURIComponent(row.sharedGamePath), sharedGameId: 'same', opponent: i ? 'Home' : 'Away'
            });
        }

        await db.doc(root).update({ adminEmails: [] });
        const { item } = await manager.entry(scope);
        expect(item.delegatedAccess).toMatchObject({ full: false, parent: true, modes: { videography: 'selected' } });
        expect(item.teamPermissions).toEqual({ videography: selected(['legacy-admin']) });
        await expectReader(manager);
        await db.doc(root).update({ 'teamPermissions.videography': selected(['video']) });
        await expect(manager.entry(scope)).rejects.toMatchObject(notAllowed);
        await expectReader(manager);
        expect((await manager.general(scope)).delegatedAccess.full).toBe(true);
        await expect(manager.list(scope.teamId)).rejects.toMatchObject(notAllowed);

        const score = await client('score');
        await expect(score.entry({ ...scope, gameId: 'empty-mask' })).rejects.toMatchObject(notAllowed);
        expect((await score.entry(scope)).item.teamPermissions).toEqual({ scorekeeping: { ...confirmed, memberIds: [] } });
        expect((await score.list(scope.teamId)).map(({ id }) => id)).toEqual(['game']);
        expect((await score.reads.context(scope.teamId, scope.gameId)).item.delegatedAccess.modes.scorekeeping).toBe('all_confirmed');
        await db.doc(`${game}/rsvps/score`).delete();
        await expect(score.reads.context(scope.teamId, scope.gameId)).rejects.toMatchObject(notAllowed);
        await expect(score.reads.candidates(scope.teamId)).rejects.toMatchObject(notAllowed);
        await expect(score.entry(scope)).rejects.toMatchObject(notAllowed);
        await expectReader(score);
        await db.doc(`${game}/rsvps/score__player`).set({
            userId: 'score', playerIds: ['player'], playerId: 'player', childId: 'player', response: 'going'
        });
        await expect(score.entry(scope)).rejects.toMatchObject(notAllowed);
        await db.doc('users/score').set({ parentTeamIds: [] });
        await db.doc(`${game}/rsvps/score`).set({ response: 'going' });
        expect((await score.entry(scope)).item.delegatedAccess.modes).toEqual({ scorekeeping: 'all_confirmed' });
        expect((await score.read(game)).exists()).toBe(true);
        expect((await score.reads.context(scope.teamId, scope.gameId)).item.delegatedAccess.modes.scorekeeping).toBe('all_confirmed');
        await db.doc(`${game}/rsvps/score`).delete();
        await expect(score.reads.context(scope.teamId, scope.gameId)).rejects.toMatchObject(notAllowed);
        await expect(score.reads.candidates(scope.teamId)).rejects.toMatchObject(notAllowed);
        await expect(score.entry(scope)).rejects.toMatchObject(notAllowed);
        await expect(score.read(game)).rejects.toMatchObject(deniedRead);
        await expect(score.listGames(root)).rejects.toMatchObject(deniedRead);
    }, 90_000);

    it('checks entry ownership between the real game read, SDK update and linked follow-ups', async () => {
        const teamId = 'entry-' + randomUUID();
        const root = 'teams/' + teamId;
        const path = root + '/games/b';
        const other = root + '/games/a';
        const linked = { sharedScheduleId: 'linked', sharedScheduleOpponentTeamId: 'opponent', sharedScheduleOpponentGameId: 'match' };
        try {
            await db.doc(root).create({ ownerId: 'owner' });
            await db.doc(path).create(linked);
            await db.doc(other).create({ homeScore: 0 });
            await shipped('owner', async (_, sdk) => {
                let current = true;
                const active = () => current;
                const read = () => sdk.getDocFromServer(sdk.doc(sdk.db, path)).then(snap => snap.data());
                const writes = vi.fn(async (ref, data) => {
                    await sdk.updateDoc(ref, data);
                    current = false;
                });
                classicBinding.current = {
                    doc: (_db, ...args) => sdk.doc(sdk.db, ...args),
                    getDoc: async ref => {
                        const snap = await sdk.getDocFromServer(ref);
                        current = false;
                        return snap;
                    },
                    updateDoc: writes
                };
                await expect(updateGame(teamId, 'b', { homeScore: 1 }, active)).rejects.toThrow('Sign-in changed');
                expect(writes).not.toHaveBeenCalled();
                expect(await read()).toEqual(linked);
                current = true;
                classicBinding.current.getDoc = sdk.getDocFromServer;
                await updateGame(teamId, 'b', { homeScore: 2, scoreUpdatedBy: 'owner' }, active);
                expect(writes.mock.calls.map(([ref]) => ref.path)).toEqual([path]);
                expect(await read()).toEqual({ ...linked, homeScore: 2, scoreUpdatedBy: 'owner' });
                expect((await sdk.getDocFromServer(sdk.doc(sdk.db, other))).data()).toEqual({ homeScore: 0 });
            });
        } finally {
            classicBinding.current = null;
            await Promise.all([other, path, root].map(id => db.doc(id).delete()));
        }
    }, 90_000);

    it('stops linked dispatch after a team read, mirror acknowledgement or delete; keeps default sync', async () => {
        const id = 'source-' + randomUUID(), opponent = 'away-' + randomUUID();
        const path = 'teams/' + id + '/games/b', mirror = 'teams/' + opponent + '/games/a';
        const source = { opponentTeamId: opponent, sharedScheduleId: 'pair',
            sharedScheduleOpponentTeamId: opponent, sharedScheduleOpponentGameId: 'a' };
        try {
            for (const teamId of [id, opponent]) await db.doc('teams/' + teamId).create({ ownerId: 'owner' });
            await db.doc(path).create(source);
            await db.doc(mirror).create({ status: 'scheduled' });
            await shipped('owner', async (_, sdk) => {
                const read = async target => (await sdk.getDocFromServer(sdk.doc(sdk.db, target))).data();
                let current = true, stop;
                const calls = [];
                const dispatch = name => async (ref, ...args) => {
                    const key = name + ':' + ref.path;
                    calls.push(key);
                    const result = await sdk[name](ref, ...args);
                    if (key === stop) current = false;
                    return result;
                };
                classicBinding.current = {
                    doc: (_db, ...args) => sdk.doc(sdk.db, ...args),
                    getDoc: dispatch('getDocFromServer'), updateDoc: dispatch('updateDoc'), deleteDoc: dispatch('deleteDoc')
                };
                for (stop of ['getDocFromServer:teams/' + id, 'updateDoc:' + mirror, null, 'deleteDoc:' + mirror]) {
                    current = true;
                    calls.length = 0;
                    const detach = stop === 'deleteDoc:' + mirror;
                    await updateGame(id, 'b', detach ? { opponentTeamId: null } : { status: 'live' }, stop ? () => current : undefined);
                    expect(calls.at(-1)).toBe(stop || 'updateDoc:' + path);
                    expect((await read(path)).sharedScheduleId).toBe('pair');
                    expect((await read(mirror))?.status).toBe(detach ? undefined : stop?.startsWith('get') ? 'scheduled' : 'live');
                }
            });
        } finally {
            classicBinding.current = null;
            await Promise.all([path, mirror, 'teams/' + id, 'teams/' + opponent].map(key => db.doc(key).delete()));
        }
    }, 90_000);

    it('keeps the original player response but starts no note or summary after ownership changes', async () => {
        const id = 'availability-' + randomUUID();
        const root = 'teams/' + id, path = root + '/games/b';
        const record = path + '/rsvps/legacy__p';
        try {
            await db.doc(root).create({ ownerId: 'legacy' });
            await db.doc(path).create({ status: 'scheduled' });
            await shipped('legacy', async (_, sdk) => {
                let current = true;
                const write = vi.fn(async (ref, value) => {
                    await sdk.setDoc(ref, value);
                    current = false;
                });
                classicBinding.current = { auth: sdk.auth, doc: (_db, ...args) => sdk.doc(sdk.db, ...args), setDoc: write };
                await expect(submitRsvpForPlayer(id, 'b', 'legacy', {
                    playerId: 'p', response: 'maybe', skipAvailabilityCutoff: true, active: () => current
                })).rejects.toThrow('Sign-in changed');
                expect(write.mock.calls.map(([ref]) => ref.path)).toEqual([record]);
                expect((await sdk.getDocFromServer(sdk.doc(sdk.db, record))).data())
                    .toMatchObject({ userId: 'legacy', response: 'maybe', playerId: 'p' });
                expect((await db.doc(path + '/rsvpNotes/legacy__p').get()).exists).toBe(false);
            });
        } finally {
            classicBinding.current = null;
            await Promise.all([path + '/rsvpNotes/legacy__p', record, path, root].map(key => db.doc(key).delete()));
        }
    }, 90_000);

    async function shipped(uid, run) {
        const names = () => shippedApps.getApps().map(app => app.name);
        const baseline = names(), xhr = 'XMLHttpRequest';
        const prior = Object.getOwnPropertyDescriptor(globalThis, xhr);
        const dom = new JSDOM('', { url: `http://${firestoreHost}` });
        let app, firestore;
        try {
            Object.defineProperty(globalThis, xhr, { configurable: true, value: dom.window.XMLHttpRequest });
            app = shippedApps.initializeApp({ projectId, apiKey: 'emulator-only' }, `shipped-${++appNumber}`);
            const auth = shippedAuth.initializeAuth(app, { persistence: shippedAuth.inMemoryPersistence });
            shippedAuth.connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
            await shippedAuth.signInWithEmailAndPassword(auth, email(uid), password);
            firestore = shippedStore.initializeFirestore(app, { experimentalForceLongPolling: true });
            shippedStore.connectFirestoreEmulator(firestore, '127.0.0.1', Number(firestoreHost.split(':')[1]));
            const functions = shippedFunctions.getFunctions(app);
            shippedFunctions.connectFunctionsEmulator(functions, '127.0.0.1', functionsPort);
            const sdk = { ...shippedStore, db: firestore, auth, functions, httpsCallable: shippedFunctions.httpsCallable };
            return await run(createGameDayEntryReads(sdk), sdk);
        } finally {
            try {
                try { if (firestore) await shippedStore.terminate(firestore); }
                finally { if (app) await shippedApps.deleteApp(app); }
            } finally {
                dom.window.close();
                if (prior) Object.defineProperty(globalThis, xhr, prior);
                else delete globalThis[xhr];
            }
            expect(names()).toEqual(baseline);
            expect(Object.getOwnPropertyDescriptor(globalThis, xhr)).toEqual(prior);
        }
    }

    it.each([
        ['omitted', false], ['omitted', true], ['null', false], ['null', true]
    ])('keeps an owner on a %s-date game (dated neighbor: %s) through real inventory, callable and draft write', async (shape, withNeighbor) => {
        const teamId = 'recovery-' + randomUUID();
        const root = `teams/${teamId}`;
        const gamePath = `${root}/games/linked`;
        const neighborPath = `${root}/games/dated`;
        const initial = { opponent: 'Linked opponent', status: 'scheduled', ...(shape === 'null' ? { date: null } : {}) };
        const neighbor = { opponent: 'Dated opponent', status: 'scheduled', date: new Date('2040-01-01T00:00:00Z'), gamePlan: { formationId: 'soccer-9v9' } };
        const created = [];
        try {
            const fixtures = [[root, { ownerId: 'owner' }], [gamePath, initial]];
            if (withNeighbor) fixtures.push([neighborPath, neighbor]);
            for (const [path, data] of fixtures) {
                const ref = db.doc(path);
                await ref.create(data);
                created.push(ref);
            }
            await shipped('owner', async (_reads, sdk) => {
                classicBinding.current = { ...sdk, doc: (_db, ...args) => sdk.doc(sdk.db, ...args),
                    collection: (_db, ...args) => sdk.collection(sdk.db, ...args),
                    collectionGroup: (_db, ...args) => sdk.collectionGroup(sdk.db, ...args),
                    httpsCallable: (_functions, ...args) => sdk.httpsCallable(sdk.functions, ...args) };
                const context = await getGameDayTeamContext(teamId, 'linked');
                expect(context).toMatchObject({ id: teamId, delegatedAccess: { full: true, classicStatsManager: true } });
                const original = await getGames(teamId);
                expect(original.some(row => row.id === 'linked')).toBe(shape === 'null');
                const exactRead = vi.fn(sdk.getDocFromServer);
                const recover = shouldRecoverGame(context, teamId, 'linked', original);
                const detail = recover ? await readRequestedGame({ ...sdk, getDoc: exactRead }, teamId, 'linked') : null;
                const inventory = detail ? [...original, detail] : original;
                expect(inventory.filter(row => row.id === 'linked')).toHaveLength(1);
                expect(exactRead).toHaveBeenCalledTimes(shape === 'null' ? 0 : 1);
                const winner = pickBestGameId(inventory, 'linked');
                expect(winner).toBe('linked');
                const replaceState = vi.fn();
                normalizeGameDayUrl(teamId, winner, { location: { pathname: '/game-day.html', search: withNeighbor ? `?teamId=${teamId}&gameId=dated` : '' }, history: { replaceState } });
                expect(replaceState).toHaveBeenCalledWith({}, '', `game-day.html?teamId=${teamId}&gameId=linked`);

                const scopedExact = vi.fn(sdk.getDocFromServer);
                const reads = createGameDayEntryReads({ ...sdk, getDoc: scopedExact });
                const scoped = await reads.managerGames(teamId, 'linked');
                expect(scoped.filter(row => row.id === 'linked')).toHaveLength(1);
                expect(scopedExact).toHaveBeenCalledTimes(shape === 'null' ? 0 : 1);
                scopedExact.mockClear();
                const scopedContext = vi.spyOn(reads, 'context');
                const result = await resolveGameDayEntry({ teamId, requestedGameId: 'linked' }, reads);
                expect(result).toMatchObject({ kind: 'ready', gameId: 'linked', game: { id: 'linked', opponent: initial.opponent }, grants: { full: true } });
                expect(scopedExact.mock.calls.map(([ref]) => ref.path)).toEqual(Array(shape === 'null' ? 1 : 2).fill(gamePath));
                expect(scopedContext.mock.calls).toEqual([[teamId, null], [teamId, 'linked']]);
                const shared = await readSharedGames({ ...sdk, getDocs: sdk.getDocsFromServer }, teamId, true);
                expect(shared).toEqual([]);

                const gamePlan = buildLineupDraftPayload({ formationId: 'basketball-5v5', numPeriods: 2 });
                await updateGame(teamId, winner, { gamePlan });
                const saved = (await sdk.getDocFromServer(sdk.doc(sdk.db, gamePath))).data();
                expect(saved).toEqual({ ...initial, gamePlan });
                expect(Object.hasOwn(saved, 'date')).toBe(shape === 'null');
                const control = await sdk.getDocFromServer(sdk.doc(sdk.db, neighborPath));
                if (withNeighbor) {
                    expect(control.data()).toMatchObject({ opponent: neighbor.opponent, gamePlan: neighbor.gamePlan });
                } else expect(control.exists()).toBe(false);
            });
        } finally {
            classicBinding.current = null;
            await Promise.all(created.reverse().map(ref => ref.delete()));
        }
    }, 90_000);

    it('requires both real shared queries to suppress an owner mirror and denies an outsider', async () => {
        const key = 'shared-recovery-' + randomUUID();
        const home = key + '-home', away = key + '-away';
        const sharedPath = `leagues/${key}/sharedGames/projected`;
        const created = [];
        try {
            for (const [path, data] of [
                [`teams/${home}`, { ownerId: 'owner' }],
                [`teams/${away}`, { ownerId: 'owner' }],
                [`teams/${home}/games/linked`, { status: 'scheduled', sharedGameId: 'projected' }],
                [`teams/${away}/games/linked`, { status: 'scheduled', sharedGameId: 'projected' }],
                [sharedPath, { homeTeamId: home, awayTeamId: away, homeTeamName: 'Home', awayTeamName: 'Away' }]
            ]) {
                const ref = db.doc(path);
                await ref.create(data);
                created.push(ref);
            }
            await shipped('owner', async (reads, sdk) => {
                for (const [teamId, opponent] of [[home, 'Away'], [away, 'Home']]) {
                    const getDocs = vi.fn(sdk.getDocsFromServer);
                    const strict = await readSharedGames({ ...sdk, getDocs }, teamId, true);
                    expect(getDocs).toHaveBeenCalledTimes(2);
                    expect(strict).toMatchObject([{ id: 'projected', sharedGamePath: sharedPath }]);
                    const candidate = await readRequestedGame({ ...sdk, getDoc: sdk.getDocFromServer }, teamId, 'linked');
                    const merged = remergeWithRecoveredGame([], candidate, strict, teamId);
                    expect(merged).toMatchObject([{ isSharedGame: true, opponent, sharedGamePath: sharedPath }]);
                    expect((await reads.managerGames(teamId, 'linked'))[0]).toMatchObject({ id: 'linked' });
                    expect(await resolveGameDayEntry({ teamId, requestedGameId: 'linked' }, reads)).toMatchObject({
                        kind: 'ready', gameId: 'shared_' + encodeURIComponent(sharedPath), game: { opponent }
                    });
                }
            });
            await shipped('new', async (_reads, sdk) => {
                const getDocs = vi.fn(sdk.getDocsFromServer);
                await expect(readSharedGames({ ...sdk, getDocs }, home, true)).rejects.toMatchObject({ code: 'permission-denied' });
                expect(getDocs).toHaveBeenCalledTimes(2);
                const branchResults = await Promise.allSettled(getDocs.mock.results.map(({ value }) => value));
                expect(branchResults).toMatchObject(Array(2).fill({ status: 'rejected', reason: { code: 'permission-denied' } }));
                await expect(readRequestedGame({ ...sdk, getDoc: sdk.getDocFromServer }, home, 'linked')).rejects.toMatchObject({ code: 'permission-denied' });
            });
        } finally {
            await Promise.all(created.reverse().map(ref => ref.delete()));
        }
    }, 90_000);

    it('uses the shipped SDK for scoped limited-role detail and cleans up after both success and rejection', async () => {
        const control = await client('owner');
        const exact = async reads => {
            expect((await reads.context('private-team')).item.teamPermissions).toEqual({ streaming: selected(['stream']) });
            const { items } = await reads.candidates('private-team');
            const item = items.find(({ id }) => id === 'b');
            expect(item).toEqual({ id: 'b', type: 'game', date: 1000, status: 'scheduled', liveStatus: '' });
            expect(await reads.detail('private-team', { kind: 'ordinary', id: item.id })).toMatchObject({ id: 'b', teamId: 'private-team' });
            for (const [requestedGameId, gameId] of [['b', 'b'], [undefined, 'a']]) {
                expect(await resolveGameDayEntry({ teamId: 'private-team', requestedGameId, now: new Date(0) }, reads))
                    .toMatchObject({ kind: 'ready', gameId, game: { id: gameId, teamId: 'private-team' },
                        grants: { full: false, streaming: true, modes: { streaming: 'selected' } } });
            }
        };
        await shipped('stream', exact);
        await expect(shipped('stream', reads => reads.detail('other', { kind: 'ordinary', id: 'game' }))).rejects.toMatchObject({ code: 'permission-denied' });
        await shipped('stream', exact);
        expect((await control.read(`${team}/games/b`)).exists()).toBe(true);
    }, 90_000);
});
