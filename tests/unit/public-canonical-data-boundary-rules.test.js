import { readCorrection } from '../../js/classic-correction-evidence.js';
import { buildCompletedGamePlayerStatsPayload, verifiedPlayerSplit, resolvePostGameStatFields } from "../../js/post-game-stat-editor.js";
import { projectVolleyballView } from '../../apps/app/src/lib/adapters/liveVolleyballView';
import { browserSpecifier } from '../helpers/browser-release.js';
import { readFileSync } from 'node:fs';
import {
    classicBroadcast, ids, resetClassicGame, stored, watchClassicGame, watchTargets, withClassicEmulator, withClassicProducer
} from './helpers/classic-volleyball-emulator.js';
import * as classicAuth from '../../js/vendor/firebase-auth.js';
import * as classicStore from '../../js/vendor/firebase-firestore.js';
import { openLegacyLivePlays } from '../../apps/app/src/lib/adapters/legacyLivePlays';
import { initializeAuth, inMemoryPersistence } from '../../js/vendor/firebase-auth.js';
import { bindOwner } from './livePlaysFixture';
import { preflightLegacyLivePlays, admitLegacyLivePlays, finishLegacyLivePlays, sameLegacyLivePlaysBaseline }
    from '../../apps/app/src/lib/adapters/legacyLivePlaysEvidence';
import { getApps } from '../../js/vendor/firebase-app.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import * as firestoreSdk from 'firebase/firestore';
import {
    disableNetwork,
    enableNetwork,
    collection,
    deleteDoc,
    deleteField,
    doc,
    getDoc,
    getDocFromServer,
    getDocs,
    getDocsFromServer,
    limit,
    orderBy,
    query,
    runTransaction,
    serverTimestamp,
    Timestamp,
    setDoc,
    updateDoc,
    where,
    writeBatch
} from 'firebase/firestore';

import { commitStandardTrackerFinishData, resetStandardTrackerData } from '../../js/track-finish.js';

import { persistLiveAggregateSnapshot, persistLiveEpochWrites } from '../../js/live-aggregate-persistence.js';
import { buildResumeLogFromLiveEvents } from '../../js/live-tracker-resume.js';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');

// Bind the actual readers to one rules-context client and this suite's modular SDK.
async function bindCanonicalReaders(db, uid, sdk = firestoreSdk) {
    vi.resetModules();
    vi.doMock('../../js/firebase.js?v=4433200', () => ({
        ...sdk, db, auth: { currentUser: uid ? { uid } : null }, storage: {}, functions: {},
        httpsCallable: (_functions, name) => { throw new Error(`Unexpected callable: ${name}`); },
        ref: () => {}, uploadBytes: () => {}, getDownloadURL: () => {}, deleteObject: () => {}
    }));
    vi.doMock('../../js/firebase-images.js?v=18', () => ({
        imageStorage: {}, ensureImageAuth: () => {}, requireImageAuth: () => {}
    }));
    try {
        return await import(browserSpecifier('js/db.js', '../../'));
    } finally {
        vi.doUnmock('../../js/firebase.js?v=4433200');
        vi.doUnmock('../../js/firebase-images.js?v=18');
        vi.resetModules();
    }
}

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('public canonical Firestore data boundary', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: `allplays-public-boundary-${Date.now()}`,
            firestore: { rules }
        });
    }, 30_000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const firestore = context.firestore();
            await setDoc(doc(firestore, 'teams/public-team'), {
                name: 'Public Falcons',
                isPublic: true,
                active: true,
                ownerId: 'owner-1',
                ownerEmail: 'owner@example.com',
                adminEmails: ['owner@example.com', 'team-admin@example.com'],
                notificationEmail: 'private-notifications@example.com',
                streamAccessMode: 'selected_volunteers',
                streamVolunteerEmails: ['legacy-streamer@example.com'],
                teamPermissions: {
                    scorekeeping: { mode: 'selected', memberIds: ['scorekeeper-1', 'scorekeeper-2'] },
                    videography: { mode: 'selected', memberIds: ['videographer-1'] },
                    streaming: { mode: 'selected', memberIds: ['streamer-1'] },
                    teamMediaManagement: { mode: 'selected', memberIds: ['media-1'] }
                }
            });
            await setDoc(doc(firestore, 'teams/public-team/games/game-1'), {
                type: 'game',
                visibility: 'public',
                status: 'scheduled',
                liveStatus: 'scheduled',
                notes: 'private coach notes',
                assignments: [{ email: 'volunteer@example.com' }],
                officiatingAuthorizedUserIds: ['official-1'],
                officiatingAuthorizedEmails: ['official@example.com']
            });
            await setDoc(doc(firestore, 'teams/public-team/games/game-2'), {
                type: 'game',
                visibility: 'public',
                status: 'scheduled',
                liveStatus: 'scheduled'
            });
            await setDoc(doc(firestore, 'teams/public-team/games/private-officiating-game'), {
                type: 'game',
                visibility: 'private',
                status: 'scheduled',
                liveStatus: 'scheduled',
                officiatingAuthorizedUserIds: ['official-1'],
                officiatingAuthorizedEmails: ['official@example.com']
            });
            await setDoc(doc(firestore, 'teams/public-team/games/game-2/rsvps/confirmed-scorekeeper'), {
                response: 'confirmed'
            });
            await setDoc(doc(firestore, 'teams/public-team/games/game-1/liveEvents/event-1'), {
                type: 'score',
                points: 1
            });
            await setDoc(doc(
                firestore,
                'teams/public-team/games/private-officiating-game/events/private-event-1'
            ), {
                type: 'score',
                points: 1
            });
            await setDoc(doc(firestore, 'teams/public-team/officiatingNotifications/notification-1'), {
                recipientOfficialUserId: 'official-1',
                recipientOfficialEmail: 'official@example.com',
                type: 'officiating_assignment'
            });
            await setDoc(doc(firestore, 'tournaments/tournament-1/sharedGames/shared-1'), {
                type: 'game',
                visibility: 'public',
                status: 'scheduled',
                liveStatus: 'scheduled',
                homeTeamId: 'public-team',
                awayTeamId: 'other-team',
                notes: 'private shared notes'
            });
            await setDoc(doc(firestore, 'tournaments/tournament-1/sharedGames/shared-1/liveEvents/event-1'), {
                type: 'score',
                points: 1
            });
            await setDoc(doc(firestore, 'users/parent-1'), {
                parentTeamIds: ['public-team'],
                parentPlayerKeys: ['public-team::player-1']
            });
            for (const uid of [
                'owner-1',
                'team-admin-1',
                'scorekeeper-1',
                'scorekeeper-2',
                'videographer-1',
                'streamer-1',
                'media-1',
                'official-1',
                'legacy-streamer',
                'confirmed-scorekeeper',
                'admin-1',
                'unrelated-1'
            ]) {
                await setDoc(doc(firestore, `users/${uid}`), {
                    isAdmin: uid === 'admin-1',
                    parentTeamIds: [],
                    parentPlayerKeys: []
                });
            }
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    function fixtureEmail(uid) {
        return `${uid}@example.com`;
    }

    function authedDb(uid, email = fixtureEmail(uid), emailVerified = true) {
        return testEnv.authenticatedContext(uid, {
            email,
            email_verified: emailVerified
        }).firestore();
    }

    it('reports real SDK evidence across online, cached and reconnected canonical reads', async () => {
        const client = authedDb('owner-1');
        const independent = await bindCanonicalReaders(authedDb('owner-1'));
        const { getTeam, getGame, getUserProfile } = await bindCanonicalReaders(client);
        const gamePath = 'teams/public-team/games/game-1';
        const coldPath = 'teams/public-team/games/cold-game';
        const inputs = (readers) => [
            ['teams/public-team', readers.getTeam, ['public-team'], 'name', 'Public Falcons', 'New label'],
            [gamePath, readers.getGame, ['public-team', 'game-1'], 'status', 'scheduled', 'completed'],
            ['users/owner-1', readers.getUserProfile, ['owner-1'], 'isAdmin', false, true]
        ];
        async function check(readers, advanced, fromCache) {
            for (const [path, read, args, key, original, updated] of inputs(readers)) {
                const onCanonicalRead = vi.fn();
                expect(await read(...args, { onCanonicalRead })).toMatchObject({ [key]: advanced ? updated : original });
                expect(onCanonicalRead).toHaveBeenCalledExactlyOnceWith({
                    path, metadata: { fromCache, hasPendingWrites: false }
                });
            }
        }
        const primary = { getTeam, getGame, getUserProfile };
        await check(primary, false, false);
        try {
            await disableNetwork(client);
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const writer = context.firestore();
                for (const [path, , , key, , value] of inputs(primary)) {
                    await updateDoc(doc(writer, path), { [key]: value });
                }
            });
            await check(primary, false, true);
            const onCanonicalRead = vi.fn();
            await expect(getGame('public-team', 'cold-game', { onCanonicalRead })).rejects.toMatchObject({ code: 'unavailable' });
            expect(onCanonicalRead).not.toHaveBeenCalled();
            await check(independent, true, false);
        } finally {
            await enableNetwork(client);
        }
        await check(primary, true, false);
        const onCanonicalRead = vi.fn();
        await expect(getGame('public-team', 'cold-game', { onCanonicalRead })).resolves.toBeNull();
        expect(onCanonicalRead).not.toHaveBeenCalled();
        await testEnv.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), coldPath), { status: 'scheduled' }));
        await expect(getGame('public-team', 'cold-game', { onCanonicalRead })).resolves.toMatchObject({ status: 'scheduled' });
        expect(onCanonicalRead).toHaveBeenCalledExactlyOnceWith({
            path: coldPath, metadata: { fromCache: false, hasPendingWrites: false }
        });
    }, 30_000);

    it('confirms Classic corrections and requires a refreshed pair across two shipped SDK sessions', async () => {
        const teamId = 'classic-pair', gameId = 'final', uid = 'owner-1', playerId = 'p1';
        const teamPath = 'teams/' + teamId, gamePath = teamPath + '/games/' + gameId;
        const publicPath = gamePath + '/aggregatedStats/p1', privatePath = gamePath + '/privatePlayerStats/p1';
        await testEnv.withSecurityRulesDisabled(async context => {
            const db = context.firestore();
            await setDoc(doc(db, teamPath), { ownerId: uid, sport: 'Basketball', active: true });
            await setDoc(doc(db, gamePath), { status: 'completed' });
            for (const sport of ['Basketball', 'Soccer']) {
                await setDoc(doc(db, teamPath + '/statTrackerConfigs/' + sport), {
                    name: sport, baseType: sport, columns: ['PTS'],
                    statDefinitions: [{ id: 'effort', scope: 'player', visibility: 'private' }]
                });
            }
        });
        await withClassicEmulator(testEnv, {}, scope => scope.withClient({ uid, name: 'first' }, async first =>
            scope.withClient({ uid, name: 'second' }, async second => {
                async function open({ db, sdk }) {
                    const target = { teamId, gameId, playerId, uid, current: () => true };
                    const review = await readCorrection({ ...target, db, sdk });
                    expect(review.binding.selected).toBe(teamPath + '/statTrackerConfigs/Basketball');
                    const api = await bindCanonicalReaders(db, uid, sdk);
                    return pts => api.setCompletedGamePlayerStats(teamId, gameId, playerId,
                        { stats: { pts, effort: 0 }, expectedEpoch: '', statTrackerConfig: review.binding.config },
                        { ...target, binding: review.binding, pair: review.pair(playerId) });
                }
                const save = await open(first), other = await open(second);
                const read = async (client, path) => (await client.sdk.getDocFromServer(client.sdk.doc(client.db, path))).data();
                const expected = await save(5);
                await expect(other(9)).rejects.toThrow('changed');
                expect(await Promise.all([publicPath, privatePath].map(path => read(second, path)))).toEqual(expected);
                const corrected = await (await open(second))(11);
                expect(corrected.map(row => row.stats)).toEqual([{ pts: 11 }, { effort: 0 }]);
                expect(await Promise.all([publicPath, privatePath].map(path => read(first, path)))).toEqual(corrected);
            })));
    }, 30000);

    it.each([['UID owner', { ownerId: 'owner-1' }, 'owner-1', false],
        ['absent owner ID', {}, 'legacy-manager', true],
        ['empty owner ID', { ownerId: '' }, 'legacy-manager', true],
        ['verified admin', { ownerId: 'owner-1', adminEmails: [' legacy-manager@example.com '] }, 'listed-manager', true],
        ['strict admin', { ownerId: 'owner-1' }, 'admin-1', false]
    ])('persists Classic Final corrections through the actual SDK for %s', async (_label, owner, uid, verified) => {
        const teamId = 'classic-correction';
        const gameId = 'final';
        const teamPath = `teams/${teamId}`;
        const gamePath = `${teamPath}/games/${gameId}`;
        const publicPath = `${gamePath}/aggregatedStats/p1`;
        const privatePath = `${gamePath}/privatePlayerStats/p1`;
        const totalsPath = `${gamePath}/teamStats/team`;
        const email = 'legacy-manager@example.com';
        const config = {
            name: 'A Classic tracker', columns: ['PTS'],
            statDefinitions: [
                { id: 'pts', scope: 'player', visibility: 'public' },
                { id: 'effort', scope: 'player', visibility: 'private' }
            ]
        };
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, teamPath), { ...owner, ownerEmail: email, ownerEmailLower: email, active: true });
            await setDoc(doc(db, gamePath), { status: 'completed', liveStatus: 'completed', visibility: 'public' });
            await setDoc(doc(db, `${teamPath}/statTrackerConfigs/catalog`), config);
        });
        const db = authedDb(uid, email, verified);
        const api = await bindCanonicalReaders(db, uid);
        async function save(payload) {
            const scope = { db, sdk: firestoreSdk, uid, teamId, gameId, playerId: 'p1', current: () => true };
            const review = await readCorrection(scope);
            return api.setCompletedGamePlayerStats(teamId, gameId, 'p1',
                { ...payload, statTrackerConfig: review.binding.config },
                { ...scope, binding: review.binding, pair: review.pair('p1') });
        }
        const receipt = vi.fn();
        await expect(api.getTeam(teamId, { onCanonicalRead: receipt })).resolves.toMatchObject({ id: teamId });
        expect(receipt).toHaveBeenCalledWith({ path: teamPath, metadata: { fromCache: false, hasPendingWrites: false } });
        receipt.mockClear();
        await expect(api.getGame(teamId, gameId, { onCanonicalRead: receipt })).resolves.toMatchObject({ id: gameId });
        expect(receipt).toHaveBeenCalledWith({ path: gamePath, metadata: { fromCache: false, hasPendingWrites: false } });
        const catalog = await getDocsFromServer(query(collection(db, `${teamPath}/statTrackerConfigs`), orderBy('name')));
        expect(catalog.docs.map(entry => entry.id)).toEqual(['catalog']);
        const payload = { expectedEpoch: '', statTrackerConfig: catalog.docs[0].data(), timeMs: 500, stats: { pts: 14, effort: 0 } };
        const read = path => getDocFromServer(doc(db, path)).then(snap => snap.data());
        expect(await read(publicPath)).toBeUndefined();
        expect(await read(privatePath)).toBeUndefined();
        expect((await api.getTeamStatsForGameSnapshot(teamId, gameId)).exists()).toBe(false);
        await save(payload);
        expect(await read(publicPath)).toMatchObject({ stats: { pts: 14 }, timeMs: 500, participated: true });
        expect(await read(privatePath)).toMatchObject({ stats: { effort: 0 } });
        expect(await read(publicPath)).not.toHaveProperty('stats.effort');
        await api.setCompletedGameTeamStats(teamId, gameId, { stats: { rebounds: 3, turnovers: 8 } });
        await testEnv.withSecurityRulesDisabled(async (context) => {
            await updateDoc(doc(context.firestore(), totalsPath), { marker: 'kept' });
        });
        await api.setCompletedGameTeamStats(teamId, gameId, { stats: { turnovers: 5 } });
        const totals = { stats: { rebounds: 3, turnovers: 5 }, marker: 'kept', updatedAt: expect.any(Timestamp) };
        expect(await read(totalsPath)).toMatchObject(totals);
        await save({ ...payload, didNotPlay: true, stats: { pts: 0, effort: 0 }, timeMs: 0 });
        expect(await read(publicPath)).toMatchObject({ stats: { pts: 0 }, timeMs: 0, participated: false, didNotPlay: true });
        expect(await read(privatePath)).toMatchObject({ stats: { effort: 0 }, didNotPlay: true });
        for (const pts of [11, 12]) {
            await save({ ...payload, stats: { pts } });
            expect(await read(publicPath)).toMatchObject({ stats: { pts }, timeMs: 500 });
            expect(await read(privatePath)).toBeUndefined();
        }
        expect(await read(totalsPath)).toMatchObject(totals);
        await expect(save({ ...payload, expectedEpoch: 'older' }))
            .rejects.toThrow('Tracking reset changed');
        expect(await read(publicPath)).toMatchObject({ stats: { pts: 12 } });
        expect(await read(privatePath)).toBeUndefined();
        const resolvedConfig = { ...payload.statTrackerConfig, columns: ['PTS'] };
        await testEnv.withSecurityRulesDisabled(context =>
            setDoc(doc(context.firestore(), teamPath + '/statTrackerConfigs/catalog'), resolvedConfig));
        const statFields = resolvePostGameStatFields({ resolvedConfig });
        for (const retired_count of [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
            await testEnv.withSecurityRulesDisabled(async context => {
                await updateDoc(doc(context.firestore(), publicPath), { 'stats.retired_count': retired_count });
            });
            const savedStats = (await read(publicPath)).stats;
            const edit = buildCompletedGamePlayerStatsPayload({ savedStats, statFields, values: { pts: 13 } });
            const split = verifiedPlayerSplit({ publicRow: savedStats, privateRow: {}, resolvedConfig,
                rawDefinitions: config.statDefinitions, statFields, proposed: edit.stats });
            if (Number.isSafeInteger(retired_count)) {
                expect(split.publicStats).toEqual({ pts: 13, retired_count, fouls: 0 });
                await save({ ...payload, ...edit, statTrackerConfig: resolvedConfig });
            } else {
                expect(split).toBeNull();
            }
            expect((await read(publicPath)).stats).toEqual({ pts: 13, retired_count, fouls: 0 });
        }
        await testEnv.withSecurityRulesDisabled(async (context) => {
            await updateDoc(doc(context.firestore(), gamePath), { badgeScoreControl: true });
        });
        await assertFails(save(payload));
        await assertFails(api.setCompletedGameTeamStats(teamId, gameId, { stats: { turnovers: 9 } }));
        expect(await read(totalsPath)).toMatchObject(totals);
    });

    it('keeps canonical profile reads scoped to the subject and global admin', async () => {
        const path = 'users/unrelated-1';
        await assertSucceeds(getDoc(doc(authedDb('unrelated-1'), path)));
        await assertSucceeds(getDoc(doc(authedDb('admin-1'), path)));
        await assertFails(getDoc(doc(authedDb('owner-1'), path)));
        await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), path)));
    });

    describe('Classic volleyball emulator producer', () => {
        const uid = 'classic-owner', teamId = 'classic-private';
        const claims = { email: fixtureEmail(uid), email_verified: false };
        const owner = { uid, claims };
        const outsider = { uid: 'unrelated-1', claims: { email: fixtureEmail('unrelated-1'), email_verified: false } };
        const teamPath = `teams/${teamId}`, userPath = `users/${uid}`;
        const configPath = `${teamPath}/statTrackerConfigs/volleyball`;
        const game = { type: 'game', visibility: 'private', status: 'scheduled', liveStatus: 'live',
            sport: 'volleyball', statTrackerConfigId: 'volleyball', opponent: 'Synthetic Away',
            date: Timestamp.now(), homeScore: 1, awayScore: 0, servingTeam: 'home', period: 'Set 1', liveHasData: true };
        const marker = { type: 'reset', eventId: 'classic-reset', createdBy: uid, description: 'Game reset' };
        const gamePathFor = id => `${teamPath}/games/${id}`;
        const samplePair = async (pair, predicate, pageIds) => {
            const [first, second] = await Promise.all(pair.map(watch => watch.sample(predicate)));
            for (const key of Object.keys(first)) expect(stored(first[key]), key).toEqual(stored(second[key]));
            expect(ids(first.page)).toEqual(pageIds);
            expect(ids(first.membership)).toEqual([...pageIds].sort());
            return first;
        };

        async function seed(gameId, withRows = true) {
            const gamePath = gamePathFor(gameId);
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                const batch = writeBatch(db);
                batch.set(doc(db, teamPath), { ownerId: uid, active: true, isPublic: false, sport: 'volleyball' });
                batch.set(doc(db, userPath), { isAdmin: false });
                batch.set(doc(db, configPath), { baseType: 'Volleyball', columns: [] });
                batch.set(doc(db, gamePath), game);
                for (const id of withRows ? ['seed-a', 'seed-b'] : []) {
                    batch.set(doc(db, gamePath, 'liveEvents', id), {
                        type: 'volleyball', createdBy: uid, createdAt: new Timestamp(1000, 123456000)
                    });
                }
                await batch.commit();
            });
            const db = authedDb(uid, claims.email, false);
            return { db, gamePath, ref: doc(db, gamePath), paths: { userPath, teamPath, configPath, gamePath } };
        }

        async function withReader(client, identity, gameId, exercise, deliver = (_target, snapshot, next) => next(snapshot)) {
            client.app.options.apiKey = 'synthetic';
            const auth = initializeAuth(client.app, { persistence: inMemoryPersistence });
            await auth.authStateReady();
            const { uid, claims } = identity;
            const user = { uid, email: claims.email ?? null, emailVerified: claims.email_verified };
            Object.defineProperty(auth, 'currentUser', { configurable: true, value: user });
            const originalListen = classicStore.onSnapshot;
            const active = new Map();
            const listen = vi.spyOn(classicStore, 'onSnapshot').mockImplementation((target, metadata, next, fail) => {
                const stop = originalListen(target, metadata, snapshot => deliver(target, snapshot, next), fail);
                expect(active.has(target)).toBe(false);
                active.set(target, stop);
                return () => { expect(active.delete(target)).toBe(true); stop(); };
            });
            const get = vi.spyOn(classicStore, 'getDocsFromServer');
            const token = vi.spyOn(classicAuth, 'getIdTokenResult').mockImplementation(async (current, force) => {
                expect(current).toBe(user);
                expect(force).toBe(false);
                return { claims: { sub: uid, ...claims }, expirationTime: new Date(Date.now() + 60_000).toISOString() };
            });
            const tokenListener = vi.spyOn(auth, 'onIdTokenChanged').mockImplementation(next => {
                queueMicrotask(() => next(user));
                return () => {};
            });
            const binding = bindOwner(client.db, auth);
            const states = [];
            const open = () => openLegacyLivePlays({
                scope: { uid, teamId, gameId, configId: 'volleyball' },
                getBindings: () => binding.bindings,
                capturePacketSession: () => ({ uid, sdk: user }),
                assertPacketSession: (session, requireSdk) => {
                    expect(requireSdk).toBe(true);
                    expect(session.sdk).toBe(auth.currentUser);
                },
                subscribeScopeLoss: () => () => {},
                isCurrent: () => true,
                emit: state => states.push(state)
            });
            let reader = open();
            const reopen = () => {
                const retired = reader;
                retired.close();
                expect(active.size).toBe(0);
                states.length = 0;
                reader = open();
                return retired;
            };
            const evidenceContext = () => ({
                scope: states[0].scope, getBindings: () => binding.bindings, now: Date.now(),
                session: { uid, email: user.email, emailVerified: user.emailVerified }
            });
            const state = () => states.at(-1);
            const check = (expected, start = 0) => vi.waitFor(() => {
                expect(states.length).toBeGreaterThan(start);
                expect(state()).toMatchObject(expected);
            }, { timeout: 9000 });
            try {
                return await exercise({ states, state, check, reader, active, listen, get, reopen, evidenceContext });
            } finally {
                reader.close();
                expect(active.size).toBe(0);
                binding.restore();
                tokenListener.mockRestore();
                token.mockRestore();
                listen.mockRestore();
                get.mockRestore();
                delete client.app.options.apiKey;
            }
        }

        async function webEmulator(run) {
            const web = Object.assign(new EventTarget(), { location: { protocol: 'http:', hostname: 'fixture' } });
            vi.stubGlobal('window', web);
            vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
            vi.stubGlobal('navigator', { onLine: true });
            try { await withClassicEmulator(testEnv, {}, run); }
            finally { vi.unstubAllGlobals(); }
        }

        it.each([true, false])('projects saved Classic rallies into Standard venue order (isHome=%s)', async isHome => {
            const gameId = isHome ? 'classic-venue-home' : 'classic-venue-away';
            const { db, ref, paths } = await seed(gameId, false);
            const started = { ...game, isHome, homeScore: 0, awayScore: 0, liveStartedAt: Timestamp.now() };
            await setDoc(ref, started);
            const publish = classicBroadcast(db);
            await webEmulator(scope => scope.withClient(owner, async client => {
                await withClassicProducer({ db, teamId, gameId, uid, game: started }, async producer => {
                    for (const outcome of ['home_point', 'away_point', 'home_point']) {
                        const rally = await producer.prepare('rally', outcome);
                        await rally.flushScore();
                        await rally.release(publish);
                    }
                });

                const wire = watchClassicGame(client, paths);
                try {
                    const saved = await wire.sample();
                    expect(saved.game.data()).toMatchObject({
                        homeScore: 2, awayScore: 1, scoreOrientation: 'team-opponent', liveStartedAt: expect.anything()
                    });
                    const rallies = saved.page.docs;
                    expect(rallies).toHaveLength(3);
                    for (const rally of rallies) expect(rally.data()).not.toHaveProperty('scoreOrientation');
                    const projected = reader => projectVolleyballView(reader.state().evidence, () => ({ effectiveClockMs: 0 }));
                    await withReader(client, owner, gameId, async reader => {
                        await reader.check({ kind: 'evidence', evidence: { complete: true, rows: Array(3).fill(expect.anything()) } });
                        const managed = isHome ? 'Home' : 'Away';
                        const opponent = isHome ? 'Away' : 'Home';
                        expect(projected(reader)).toMatchObject({
                            home: isHome ? 2 : 1, away: isHome ? 1 : 2, yourTeam: managed, set: 'Set 1', serve: managed,
                            plays: [...rallies].reverse().map(({ id }, i) => ({
                                id, label: `${i === 1 ? opponent : managed} point`
                            }))
                        });

                        const count = reader.states.length;
                        await updateDoc(ref, { homeScore: 3 });
                        await reader.check({ kind: 'evidence', evidence: { game: { homeScore: { value: 3 } } } }, count);
                        expect(projected(reader)).toBeNull();

                        const beforeReset = reader.states.length;
                        await resetClassicGame(ref, started, payload => publish(teamId, gameId, payload), {
                            ...marker, homeScore: 0, awayScore: 0, gameClockMs: 0, period: 'Set 1'
                        });
                        await reader.check({ kind: 'evidence', evidence: {
                            complete: true, game: { liveResetEventId: { value: marker.eventId } },
                            rows: [...Array(3).fill(expect.anything()), expect.objectContaining({ id: marker.eventId })]
                        } }, beforeReset);
                        expect(projected(reader)).toBe('empty');

                        const resetActivity = reader.states.length;
                        await updateDoc(ref, { opponentStats: { o1: { dig: 1 } }, liveStartedAt: serverTimestamp() });
                        await reader.check({ kind: 'evidence', evidence: { game: { opponentStatsPresent: true } } }, resetActivity);
                        expect(projected(reader)).toBe('empty');
                    });
                } finally {
                    wire.dispose();
                }
            }));
        }, 30_000);

        it('separates Classic manager admission from exact Firestore access and recovers after a terminal denial', async () => {
            const gameId = 'reader-role-table', gamePath = gamePathFor(gameId);
            const config = { baseType: 'Volleyball' };
            const adminWrite = work => testEnv.withSecurityRulesDisabled(context => work(context.firestore()));
            await webEmulator(scope => scope.withClient({ ...owner, name: 'reader-control' }, async observer => {
                for (const [role, team, profile, verified, allowed, readable] of [
                    ['owner', {}, undefined, false, true, true],
                    ['legacy', { ownerId: undefined, ownerEmail: 'identityEmail', ownerEmailLower: 'identityEmail' }, undefined, true, true, true],
                    ['empty-owner', { ownerId: '', ownerEmail: 'identityEmail' }, undefined, true, true, true],
                    ['coach', { adminEmails: ['identityEmail'] }, undefined, true, true, true],
                    ['assistant', { adminEmails: [' lowerEmail '] }, undefined, true, true, true],
                    ['admin', {}, { isAdmin: true }, false, true, true],
                    ['title-only', {}, { role: 'coach' }, true, false, false],
                    ['scorekeeper', { teamPermissions: { scorekeeping: { mode: 'selected', memberIds: ['scorekeeper'] } } }, undefined, true, false, true],
                    ['confirmed', { teamPermissions: { scorekeeping: { mode: 'all_confirmed' } } }, undefined, true, false, true],
                    ['video-helper', { teamPermissions: { videography: { mode: 'selected', memberIds: ['video-helper'] } } }, undefined, true, false, true],
                    ['parent', {}, { parentTeamIds: [teamId] }, true, false, true],
                    ['second-parent', {}, { parentTeamIds: [teamId] }, true, false, true],
                    ['player', {}, {}, true, false, false],
                    ['visitor', {}, undefined, false, false, false],
                    ['newcomer', {}, {}, true, false, false],
                    ['other-coach', {}, { role: 'coach', coachOf: ['other-team'] }, true, false, false],
                    ['unverified', { ownerId: '', ownerEmail: 'identityEmail' }, undefined, false, false, false],
                    ['profile-email', { adminEmails: ['identityEmail'] }, { email: 'identityEmail' }, false, false, false],
                    ['nonboolean', {}, { isAdmin: 'true' }, true, false, false],
                    ['wrong-case', { adminEmails: ['upperEmail'] }, undefined, true, false, false],
                    ['two-spaces', { adminEmails: ['  identityEmail '] }, undefined, true, false, false],
                    ['tab', { adminEmails: ['	identityEmail'] }, undefined, true, false, false],
                    ['aliases', { ownerId: '', ownerEmail: 'identityEmail', ownerEmailLower: 'otherAlias' }, undefined, true, false, false],
                    ['replaced', { ownerEmail: 'identityEmail' }, undefined, true, false, false]
                ]) {
                    const roleUid = role === 'owner' ? uid : role;
                    const email = fixtureEmail(role.toUpperCase()[0] + role.slice(1));
                    const expand = text => typeof text === 'string' ? text.replace('identityEmail', email)
                        .replace('lowerEmail', email.toLowerCase()).replace('upperEmail', email.toUpperCase()) : text;
                    const fields = Object.fromEntries(Object.entries({ ownerId: uid, isPublic: false, ...team })
                        .filter(([, value]) => value !== undefined)
                        .map(([key, value]) => [key, Array.isArray(value) ? value.map(expand) : expand(value)]));
                    await adminWrite(async db => {
                        const batch = writeBatch(db);
                        batch.set(doc(db, teamPath), fields);
                        batch.set(doc(db, configPath), config);
                        batch.set(doc(db, gamePath), game);
                        if (profile) batch.set(doc(db, 'users', roleUid), { ...profile, ...('email' in profile ? { email } : {}) });
                        if (role === 'confirmed') batch.set(doc(db, gamePath, 'rsvps', roleUid), { response: 'confirmed' });
                        await batch.commit();
                    });
                    const identity = { uid: roleUid, claims: { email, email_verified: verified } };
                    await scope.withClient(identity, client => withReader(client, identity, gameId, async reader => {
                        const expected = allowed ? { kind: 'evidence', evidence: { rows: [], complete: true } } : { kind: 'unavailable' };
                        await reader.check(expected);
                        const events = client.sdk.collection(client.db, gamePath, 'liveEvents');
                        if (allowed) {
                            expect(reader.active.size).toBe(6);
                            expect(reader.get).toHaveBeenCalledTimes(2);
                        } else {
                            expect(reader.listen.mock.calls.every(([target]) => target.type === 'document')).toBe(true);
                            expect(reader.get).not.toHaveBeenCalled();
                        }
                        const exactGame = client.sdk.getDocFromServer(client.sdk.doc(client.db, gamePath));
                        if (readable) await exactGame.catch(error => { throw new Error(`Exact game denied for ${role}`, { cause: error }); });
                        else await expect(exactGame, role).rejects.toMatchObject({ code: "permission-denied" });
                        if (role === 'parent') expect((await exactGame).exists()).toBe(true);
                        if (role === 'visitor') {
                            await adminWrite(db => updateDoc(doc(db, configPath), { isPublic: true }));
                            await assertSucceeds(client.sdk.getDocFromServer(client.sdk.doc(client.db, configPath)));
                            await assertFails(client.sdk.getDocsFromServer(client.sdk.query(events, client.sdk.limit(20))));
                        }
                        if (role === 'coach') {
                            const marker = reader.states.length;
                            const oldCount = reader.listen.mock.calls.length;
                            await adminWrite(db => updateDoc(doc(db, teamPath), { adminEmails: [] }));
                            await reader.check({ kind: 'unavailable' }, marker);
                            expect([...reader.active.keys()].every(target => target.type === 'document')).toBe(true);
                            await adminWrite(db => updateDoc(doc(db, teamPath), { adminEmails: [email] }));
                            reader.reader.reload();
                            await reader.check(expected, marker + 1);
                            expect(reader.listen.mock.calls.length).toBeGreaterThan(oldCount);
                        }
                        if (role === 'owner') {
                            const watch = watchTargets(observer, { game: observer.sdk.doc(observer.db, gamePath) });
                            try {
                                await watch.sample();
                                reader.reader.close();
                                expect(reader.active.size).toBe(1); // Only the separate observer remains.
                                await adminWrite(db => updateDoc(doc(db, gamePath), { homeScore: 5 }));
                                await watch.sample(snapshot => snapshot.game.data().homeScore === 5);
                            } finally {
                                watch.dispose();
                            }
                        }
                    }));
                }
            }));
        }, 120_000);

        it('evaluates exact independent confirmed Classic reads without activating a reader', async () => {
            const gameId = 'evaluator', configId = 'volleyball';
            const gamePath = gamePathFor(gameId);
            const paths = { userPath, teamPath, configPath, gamePath };
            const adminWrite = work => testEnv.withSecurityRulesDisabled(context => work(context.firestore()));
            await adminWrite(async db => {
                const batch = writeBatch(db);
                batch.set(doc(db, teamPath), { ownerId: uid, active: true, isPublic: false });
                batch.set(doc(db, configPath), { baseType: 'volleyball' });
                batch.set(doc(db, gamePath), game);
                await batch.commit();
            });
            await withClassicEmulator(testEnv, {}, scope => scope.withClient(owner, async client => {
                // The isolated fixture has no key by default. Auth uses this
                // synthetic option only to initialize in-memory persistence.
                client.app.options.apiKey = 'synthetic';
                const auth = initializeAuth(client.app, { persistence: inMemoryPersistence });
                const binding = bindOwner(client.db, auth);
                const context = {
                    getBindings: () => binding.bindings, now: game.date.toMillis(),
                    scope: { uid, teamId, gameId, configId },
                    session: { uid, email: claims.email, emailVerified: false }
                };
                const watch = watchClassicGame(client, paths);
                const server = async () => Object.fromEntries(await Promise.all(Object.entries(watch.targets)
                    .map(async ([key, target]) => [key, await (target.type === 'document'
                        ? client.sdk.getDocFromServer(target) : client.sdk.getDocsFromServer(target))])));
                const rowId = i => `r${String(i).padStart(2, '0')}`;
                const writeRows = (first, last) => adminWrite(async db => {
                    const batch = writeBatch(db);
                    for (let i = first; i <= last; i++) {
                        batch.set(doc(db, gamePath, 'liveEvents', rowId(i)), {
                            createdAt: new Timestamp(1000, 123456000), id: 'shared-payload-id', type: 'volleyball',
                            description: 'private-sentinel'
                        });
                    }
                    await batch.commit();
                });
                try {
                    const beforeWatch = await watch.sample();
                    const handle = preflightLegacyLivePlays(context);
                    const admitted = admitLegacyLivePlays(handle, context, await server(), beforeWatch);
                    expect(admitted).not.toBeNull();
                    expect(admitLegacyLivePlays(handle,
                        { ...context, scope: { ...context.scope, gameId: 'other-game' } }, await server(), beforeWatch)).toBeNull();
                    const evaluate = async predicate => {
                        const currentWatch = await watch.sample(predicate);
                        return finishLegacyLivePlays(admitted.handle, context, await server(), currentWatch);
                    };
                    const empty = await evaluate();
                    expect(empty).toMatchObject({ rows: [], complete: true });
                    await writeRows(1, 19);
                    const short = await evaluate(s => s.page.size === 19 && s.membership.size === 19);
                    expect(short.complete).toBe(true);
                    expect(short.rows.map(row => row.id)).toEqual(Array.from({ length: 19 }, (_, i) => rowId(i + 1)));
                    expect(short.rows.every(row => row.origin === 'unproven' && !('description' in row))).toBe(true);
                    expect(sameLegacyLivePlaysBaseline(empty.baseline, short.baseline)).toBe(true);
                    await writeRows(20, 20);
                    const full = await evaluate(s => s.page.docs[0]?.id === 'r20' && s.membership.size === 20);
                    expect(full.complete).toBe(false);
                    expect(full.rows.map(row => row.id)).toEqual(Array.from({ length: 20 }, (_, i) => rowId(i + 1)));
                    await writeRows(21, 21);
                    const truncated = await evaluate(s => s.page.docs[0]?.id === 'r21');
                    expect(truncated.complete).toBe(false);
                    expect(truncated.rows.map(row => row.id)).toEqual(Array.from({ length: 20 }, (_, i) => rowId(i + 2)));
                    expect(await evaluate()).toMatchObject({ rows: truncated.rows, complete: false });
                    const events = client.sdk.collection(client.db, gamePath, 'liveEvents');
                    const order = client.sdk.orderBy('createdAt', 'desc');
                    await assertFails(client.sdk.getDocsFromServer(client.sdk.query(events, order, client.sdk.limit(21))));
                    await assertFails(client.sdk.getDocsFromServer(client.sdk.query(events, order)));
                    await adminWrite(async db => {
                        const batch = writeBatch(db);
                        for (const id of ['r20', 'r21']) batch.delete(doc(db, gamePath, 'liveEvents', id));
                        batch.set(doc(db, gamePath, 'liveEvents', 'untimed'), { type: 'reset', description: 'private-sentinel' });
                        await batch.commit();
                    });
                    expect(await evaluate(s => s.page.size === 19 && s.membership.docs.some(d => d.id === 'untimed'))).toBeNull();
                    await adminWrite(db => updateDoc(doc(db, configPath), { columns: ['private-config-edit'] }));
                    const changed = await watch.sample(s => s.config.data().columns?.length === 1);
                    const fresh = await server();
                    expect(finishLegacyLivePlays(admitted.handle, context, fresh, changed)).toBeNull();
                    expect(admitLegacyLivePlays(handle, context, fresh, beforeWatch)).toBeNull();
                } finally {
                    watch.dispose();
                    binding.restore();
                    delete client.app.options.apiKey;
                }
            }));
        }, 60_000);

        it.each([
            ['Away point', 'rally', false], ['Undo last', 'undo', false], ['denied Undo last', 'undo-denied', true]
        ])('confirms Classic %s across reset with independent clients', async (_, gameId, denied) => {
            const { db, paths, ref } = await seed(gameId);
            const trace = [];
            const publish = classicBroadcast(db, trace);
            const undo = gameId.startsWith('undo');
            const score = { homeScore: 1, awayScore: undo ? 0 : 1, servingTeam: undo ? 'home' : 'away' };
            const exactPatch = { ...score, scoreOrientation: 'team-opponent' };
            const both = (snap, id) => [snap.page, snap.membership].every(query => ids(query).includes(id));
            await withClassicEmulator(testEnv, {}, scope =>
                scope.withClient({ ...owner, name: 'classic-observer' }, observer =>
                    scope.withClient(owner, client =>
                        withClassicProducer({ db, teamId, gameId, uid, game }, async producer => {
                            const pair = [watchClassicGame(client, paths), watchClassicGame(observer, paths)];
                            const priorIds = ['seed-b', 'seed-a'];
                            const initial = await samplePair(pair, undefined, priorIds);
                            for (const key of ['user', 'team', 'config', 'game']) expect(initial[key].exists()).toBe(true);
                            expect(initial.page.docs[0].data().createdAt.nanoseconds).toBe(123456000);
                            expect((await getDocFromServer(ref)).data()).toEqual(game);

                            if (undo) {
                                const rally = await producer.prepare('rally');
                                expect(await rally.flushScore()).toEqual({
                                    homeScore: 1, awayScore: 1, servingTeam: 'away', scoreOrientation: 'team-opponent'
                                });
                                const result = await rally.release(publish);
                                expect(trace.splice(0).map(op => op.kind)).toEqual(['add']);
                                priorIds.unshift(result.id);
                                await samplePair(pair, snap => both(snap, result.id), priorIds);
                            }
                            const held = await producer.prepare(undo ? 'undo' : 'rally');
                            expect(await held.flushScore()).toEqual(exactPatch);
                            await samplePair(pair, snap => snap.game.data().servingTeam === score.servingTeam
                                && snap.game.data().awayScore === score.awayScore, priorIds);
                            expect((await getDocFromServer(ref)).data()).toMatchObject(exactPatch);
                            expect(trace).toEqual([]);

                            await resetClassicGame(ref, game, payload => publish(teamId, gameId, payload), marker);
                            priorIds.unshift(marker.eventId);
                            const reset = await samplePair(pair, snap =>
                                snap.game.data().liveHasData === false && both(snap, marker.eventId), priorIds);
                            expect(reset.game.data()).toMatchObject({
                                homeScore: 0, awayScore: 0, servingTeam: 'home', period: 'Set 1',
                                liveResetEventId: marker.eventId, liveResetAt: expect.any(client.sdk.Timestamp)
                            });
                            expect(trace.splice(0).map(op => op.kind)).toEqual(['set']);
                            await updateDoc(ref, { ...exactPatch, liveHasData: true, liveStatus: 'live', period: 'Set 1' });
                            const before = await samplePair(pair, snap => snap.game.data().liveHasData === true, priorIds);
                            expect(before.game.data()).toMatchObject({ ...score, period: 'Set 1' });
                            const rootBefore = (await getDocFromServer(ref)).data();

                            if (denied) {
                                const reject = classicBroadcast(authedDb(outsider.uid, outsider.claims.email, false), trace);
                                const error = await assertFails(held.release(reject));
                                expect(error.code).toBe('permission-denied');
                                expect(error).toBe(trace[0]?.error);
                                expect(trace.map(op => op.kind)).toEqual(['add']);
                                const after = await samplePair(pair, undefined, priorIds);
                                expect(stored(after.page)).toEqual(stored(before.page));
                            } else {
                                const row = await held.release(publish);
                                expect(trace.map(op => op.kind)).toEqual(['add']);
                                expect(row).toBe(trace[0].result);
                                expect(row.parent.path).toBe(`${paths.gamePath}/liveEvents`);
                                const after = await samplePair(pair, snap => both(snap, row.id), [row.id, ...priorIds]);
                                expect(stored(after.page).slice(1)).toEqual(stored(before.page));
                                expect(stored(after.game)).toEqual(stored(before.game));
                                const event = after.page.docs[0].data();
                                expect(event).toMatchObject({ ...score, period: 'Set 1', createdBy: uid, gameClockMs: 1000,
                                    ...(undo ? { type: 'undo', sport: 'volleyball' }
                                        : { type: 'volleyball', outcome: 'away_point', pointWinner: 'away', sideOut: true })
                                });
                                for (const tag of ['eventId', 'liveStatsEpoch', 'liveStatsVersion']) expect(event).not.toHaveProperty(tag);
                                expect(event.createdAt.valueOf() > before.game.data().liveResetAt.valueOf()).toBe(true);
                            }
                            expect((await getDocFromServer(ref)).data()).toEqual(rootBefore);
                        }))));
        }, 30_000);

        it.each([
            ['rally', 'game-first'], ['rally', 'feed-first'],
            ['undo', 'game-first'], ['undo', 'feed-first'],
            ['denied-undo', 'game-first']
        ])('confirms only unproven evidence when a genuine Classic %s settles after reset (%s)', async (action, order) => {
            const gameId = `reader-${action}-${order}`;
            const { db, paths, ref } = await seed(gameId, false);
            const trace = [], publish = classicBroadcast(db, trace);
            const undo = action.includes('undo');
            const denied = action.startsWith('denied');
            await webEmulator(scope => scope.withClient({ ...owner, name: 'reader-independent' }, observer =>
                scope.withClient(owner, client => withClassicProducer({ db, teamId, gameId, uid, game }, async producer => {
                    if (undo) {
                        const rally = await producer.prepare('rally');
                        await rally.flushScore();
                        await rally.release(publish);
                    }
                    const held = await producer.prepare(undo ? 'undo' : 'rally');
                    const matching = await held.flushScore();
                    const wire = watchClassicGame(observer, paths);
                    const pending = new Map(), paused = new Set();
                    const channel = target => target.type === 'query' ? 'feed' : target.path === paths.gamePath ? 'game' : undefined;
                    const deliver = (target, snapshot, next) => {
                        if (paused.has(channel(target))) pending.set(target, { snapshot, next });
                        else next(snapshot);
                    };
                    const release = (reader, name) => {
                        paused.delete(name);
                        for (const [target, { snapshot, next }] of pending) {
                            if (channel(target) !== name) continue;
                            pending.delete(target);
                            if (reader.active.has(target)) next(snapshot);
                        }
                    };
                    try {
                        const before = await wire.sample();
                        await withReader(client, owner, gameId, async reader => {
                            async function checkExact(watched, start = 0) {
                                const { sdk, db } = client;
                                const events = sdk.collection(db, paths.gamePath, 'liveEvents');
                                const read = path => sdk.getDocFromServer(sdk.doc(db, path));
                                const [user, team, config, game, page, membership] = await Promise.all([
                                    read(paths.userPath), read(paths.teamPath), read(paths.configPath), read(paths.gamePath),
                                    sdk.getDocsFromServer(sdk.query(events,
                                        sdk.orderBy('createdAt', 'desc'), sdk.orderBy(sdk.documentId(), 'desc'), sdk.limit(20))),
                                    sdk.getDocsFromServer(sdk.query(events, sdk.orderBy(sdk.documentId()), sdk.limit(20)))
                                ]);
                                const exact = { user, team, config, game, page, membership };
                                for (const [key, value] of Object.entries(exact)) expect(stored(value), key).toEqual(stored(watched[key]));
                                const context = reader.evidenceContext();
                                const admitted = admitLegacyLivePlays(preflightLegacyLivePlays(context), context, exact, exact);
                                expect(admitted).not.toBeNull();
                                const expected = finishLegacyLivePlays(admitted.handle, context, exact, exact);
                                expect(expected).not.toBeNull();
                                await reader.check({ kind: 'evidence', evidence: { rows: expected.rows } }, start);
                                const { baseline, ...data } = reader.state().evidence;
                                const { baseline: expectedBaseline, ...expectedData } = expected;
                                expect(sameLegacyLivePlaysBaseline(baseline, expectedBaseline)).toBe(true);
                                expect(data).toEqual(expectedData);
                                expect(data.rows.map(row => row.id)).toEqual(ids(watched.page).reverse());
                                expect(data.rows.every(row => row.origin === 'unproven' && !('description' in row))).toBe(true);
                                if (data.rows.some(row => row.type.value === 'reset') && exact.game.data().liveHasData === true) {
                                    expect(projectVolleyballView(reader.state().evidence, () => ({ effectiveClockMs: 0 }))).toBe('empty');
                                }
                                return data.rows;
                            }

                            await checkExact(before);
                            if (!undo) expect(reader.state().evidence).toMatchObject({ complete: true, rows: [] });
                            paused.add('game').add('feed');
                            const count = reader.states.length;
                            await resetClassicGame(ref, game, payload => publish(teamId, gameId, payload), marker);
                            await updateDoc(ref, { ...matching, liveHasData: true, liveStatus: 'live', period: 'Set 1' });
                            const afterReset = await wire.sample(s => s.game.data().liveHasData === true
                                && s.game.data().liveResetEventId === marker.eventId && ids(s.page).includes(marker.eventId));

                            let genuine;
                            if (denied) {
                                const reject = classicBroadcast(authedDb(outsider.uid, outsider.claims.email, false), []);
                                await expect(held.release(reject)).rejects.toMatchObject({ code: 'permission-denied' });
                                expect(stored((await wire.sample()).page)).toEqual(stored(afterReset.page));
                            } else {
                                genuine = await held.release(publish);
                                const observed = await wire.sample(s => ids(s.page).includes(genuine.id) && ids(s.membership).includes(genuine.id));
                                const raw = observed.page.docs.find(row => row.id === genuine.id).data();
                                expect(raw).toMatchObject({ homeScore: matching.homeScore, awayScore: matching.awayScore,
                                    servingTeam: matching.servingTeam, period: 'Set 1' });
                                expect(raw).not.toHaveProperty('liveStatsEpoch');
                                expect(stored(observed.game)).toEqual(stored(afterReset.game));
                            }

                            // Contradictory tags are separate controlled rows, never edits of the real Classic write.
                            const epoch = `id:${marker.eventId}`;
                            await testEnv.withSecurityRulesDisabled(async context => {
                                const store = context.firestore(), batch = writeBatch(store);
                                for (const [id, tag] of [['copied', epoch], ['mixed', 'id:older-reset']]) {
                                    batch.set(doc(store, paths.gamePath, 'liveEvents', id), {
                                        ...matching, type: 'volleyball', period: 'Set 1', createdAt: serverTimestamp(),
                                        liveStatsEpoch: tag, liveStatsVersion: 1, description: 'private-control'
                                    });
                                }
                                batch.update(doc(store, paths.gamePath), { liveStatsEpoch: epoch, liveStatsVersion: 1 });
                                await batch.commit();
                            });
                            const after = await wire.sample(s => s.game.data().liveStatsEpoch === epoch &&
                                ['copied', 'mixed'].every(id => ids(s.page).includes(id) && ids(s.membership).includes(id)));
                            const waiting = target => pending.get(target)?.snapshot;
                            const deliveredFinal = name => {
                                const targets = [...reader.active.keys()].filter(target => channel(target) === name);
                                expect(targets).toHaveLength(name === 'game' ? 1 : 2);
                                for (const target of targets) {
                                    const snapshot = waiting(target);
                                    expect(snapshot?.metadata.fromCache).toBe(false);
                                    expect(snapshot?.metadata.hasPendingWrites).toBe(false);
                                    if (name === 'game') expect(stored(snapshot)).toEqual(stored(after.game));
                                    else expect(ids(snapshot)).toContain('mixed');
                                }
                            };
                            await vi.waitFor(() => { deliveredFinal('game'); deliveredFinal('feed'); }, { timeout: 9000 });
                            expect(reader.states).toHaveLength(count);
                            const first = order === 'game-first' ? 'game' : 'feed';
                            release(reader, first);
                            expect(reader.state()).toEqual({ kind: 'loading', scope: reader.state().scope, revision: count + 1 });
                            if (first === 'game') {
                                // The authority change retires old feed handles synchronously. Wait
                                // for the first fresh, still-gated registration before releasing them.
                                expect([...reader.active.keys()].every(target => target.type === 'document')).toBe(true);
                                await vi.waitFor(() => expect([...reader.active.keys()].some(target => channel(target) === 'feed')).toBe(true),
                                    { timeout: 9000 });
                                expect(reader.state().kind).toBe('loading');
                                release(reader, 'feed');
                            } else {
                                // A changed feed cannot pair with the retained pre-reset game.
                                await reader.check({ kind: 'unavailable' }, count);
                                release(reader, 'game');
                            }
                            const rows = await checkExact(after, count + 1);
                            expect(reader.states.slice(count).map(state => state.kind)).toEqual(first === 'game'
                                ? ['loading', 'evidence'] : ['loading', 'unavailable', 'loading', 'evidence']);
                            expect(rows.find(row => row.id === 'copied').liveStatsEpoch).toEqual({ kind: 'value', value: epoch });
                            expect(rows.find(row => row.id === 'mixed').liveStatsEpoch).toEqual({ kind: 'value', value: 'id:older-reset' });
                            if (genuine) expect(rows.find(row => row.id === genuine.id).liveStatsEpoch).toEqual({ kind: 'missing' });

                            const retired = reader.reopen();
                            retired.reload();
                            expect(reader.state()).toMatchObject({ kind: 'loading', revision: 1 });
                            await checkExact(await wire.sample());
                            expect(reader.states.map(state => state.kind)).toEqual(['loading', 'evidence']);
                            expect(reader.active.size).toBe(6);
                        }, deliver);
                    } finally {
                        wire.dispose();
                    }
                }))));
        }, 60_000);

        it('recovers only matching explicit IDs; preserves immutable rows and original denials', async () => {
            const gameId = 'explicit-marker';
            const { db, gamePath } = await seed(gameId);
            const events = collection(db, gamePath, 'liveEvents');
            const snapshot = () => getDocsFromServer(query(events, limit(20)));
            const trace = [], publish = classicBroadcast(db, trace);
            const ref = await publish(teamId, gameId, marker);
            expect(ref.path).toBe(doc(events, marker.eventId).path);
            expect(trace.splice(0).map(op => op.kind)).toEqual(['set']);
            // An authenticated owner can create a row whose stored eventId differs from its path.
            await setDoc(doc(events, 'conflict'), { ...marker, eventId: 'different', createdAt: serverTimestamp() });
            const before = await snapshot();
            expect(ids(before)).toEqual(['classic-reset', 'conflict', 'seed-a', 'seed-b']);
            const retry = await publish(teamId, gameId, { ...marker, description: 'Changed marker' });
            expect(retry.path).toBe(ref.path);
            expect(trace.map(op => [op.kind, op.path])).toEqual(['set', 'get'].map(kind => [kind, ref.path]));
            const [deniedSet, matching] = trace.splice(0);
            expect(deniedSet.error.code).toBe('permission-denied');
            expect(matching.result.data().eventId).toBe(marker.eventId);

            for (const denied of [false, true]) {
                const writer = denied ? authedDb(outsider.uid, outsider.claims.email, false) : db;
                const eventId = denied ? marker.eventId : 'conflict';
                const error = await assertFails(classicBroadcast(writer, trace)(teamId, gameId, { ...marker, eventId }));
                expect(trace.map(op => [op.kind, op.path])).toEqual(['set', 'get'].map(kind => [kind, doc(events, eventId).path]));
                const [set, get] = trace.splice(0);
                expect(error).toBe(set.error);
                expect(error.code).toBe('permission-denied');
                if (denied) expect(get.error.code).toBe('permission-denied');
                else expect(get.result.data().eventId).toBe('different');
                expect(stored(await snapshot())).toEqual(stored(before));
            }
        }, 30_000);

        it.each([true, false])('isolates lifecycle and preserves prior XMLHttpRequest (present: %s)', async present => {
            const { paths, ref } = await seed('lifecycle');
            const key = 'XMLHttpRequest', original = Object.getOwnPropertyDescriptor(globalThis, key);
            if (present) Object.defineProperty(globalThis, key, { configurable: true, value: class PriorXHR {} });
            else delete globalThis[key];
            const prior = Object.getOwnPropertyDescriptor(globalThis, key);
            const baseline = getApps();
            try {
                for (const options of [{ endpoint: '' }, { endpoint: 'example.invalid:8080' }, { projectId: 'demo-allplays' }]) {
                    await expect(withClassicEmulator(testEnv, options, () => expect.unreachable())).rejects.toThrow('loopback');
                    expect(getApps()).toEqual(baseline);
                    expect(Object.getOwnPropertyDescriptor(globalThis, key)).toEqual(prior);
                }
                await withClassicEmulator(testEnv, {}, scope => scope.withClient({ ...owner, name: 'classic-unrelated' }, async observer => {
                    const independent = watchClassicGame(observer, paths);
                    await independent.sample();
                    const failure = new Error('callback rejected');
                    const retired = [];
                    let revision = 0;
                    await expect(scope.withClient({ uid: '' }, () => expect.unreachable())).rejects.toThrow('mockUserToken');
                    expect(scope.activeClients()).toBe(1);
                    for (const exit of ['success', 'early', 'callback', 'denied', 'reopen']) {
                        let client;
                        const attempt = scope.withClient(exit === 'denied' ? outsider : owner, async current => {
                            client = current;
                            if (exit === 'early') throw failure;
                            await expect(scope.withClient(owner, () => expect.unreachable())).rejects.toThrow('already exists');
                            const watch = exit === 'denied'
                                ? watchTargets(client, { game: client.sdk.doc(client.db, paths.gamePath) })
                                : watchClassicGame(client, paths);
                            retired.push(watch);
                            await watch.sample();
                            expect(client.activeWatches()).toBe(6);
                            if (exit === 'callback') throw failure;
                        });
                        if (exit === 'denied') await expect(attempt).rejects.toMatchObject({ code: 'permission-denied' });
                        else if (exit === 'early' || exit === 'callback') await expect(attempt).rejects.toBe(failure);
                        else await attempt;
                        expect(client.activeWatches()).toBe(0);
                        await expect((async () => client.sdk.getDocFromServer(client.sdk.doc(client.db, paths.gamePath)))())
                            .rejects.toMatchObject({ code: 'failed-precondition' });
                        expect(scope.activeClients()).toBe(1);
                        expect(scope.appNames()).toEqual([...baseline.map(app => app.name), 'classic-unrelated'].sort());
                        const deliveries = retired.map(watch => watch.deliveries());
                        await updateDoc(ref, { homeScore: ++revision });
                        await independent.sample(snap => snap.game.data().homeScore === revision);
                        expect(retired.map(watch => watch.deliveries())).toEqual(deliveries);
                    }
                }));
                expect(getApps()).toEqual(baseline);
                expect(Object.getOwnPropertyDescriptor(globalThis, key)).toEqual(prior);
            } finally {
                if (original) Object.defineProperty(globalThis, key, original);
                else delete globalThis[key];
            }
        }, 30_000);
    });

    describe('private legacy basketball scoring', () => {
        const teamA = 'basketball-a';
        const teamB = 'basketball-b';
        const teamPath = team => `teams/${team}`;
        const gamePath = (team = teamA, game = 'active') => `${teamPath(team)}/games/${game}`;
        const rsvpPath = `${gamePath(teamB)}/rsvps/rsvp-helper`;
        const seedIds = Array.from({ length: 21 }, (_, index) => `seed-${index}`).reverse();
        const stat = { type: 'stat', playerId: 'fixture-player', statKey: 'pts', value: 2,
            timestamp: Timestamp.fromMillis(1000) };
        const score = uid => ({
            type: 'score_update', homeScore: 2, awayScore: 0, createdBy: uid, actorUid: uid
        });
        const play = (db, path, id) => doc(db, `${path}/liveEvents/${id}`);
        const event = (db, path, id) => doc(db, `${path}/events/${id}`);
        const privileged = action => testEnv.withSecurityRulesDisabled(context => action(context.firestore()));
        const selectedDb = () => authedDb('uid-helper', fixtureEmail('uid-helper'), false);
        const feed = (db, path, cap = 20) => getDocsFromServer(query(
            collection(db, `${path}/liveEvents`), orderBy('createdAt', 'desc'),
            ...(cap === null ? [] : [limit(cap)])
        ));
        const denied = async operation => {
            const error = await assertFails(operation);
            expect(error.code).toBe('permission-denied');
            expect(error.message).not.toMatch(/maximum.*(expressions|calls)|evaluation.*(limit|budget)/i);
        };
        const ids = snapshot => snapshot.docs.map(entry => entry.id);

        async function seedBasketball() {
            await privileged(async db => {
                const team = { active: true, isPublic: false, sport: 'basketball' };
                await setDoc(doc(db, teamPath(teamA)), {
                    ...team, ownerId: 'basketball-owner',
                    adminEmails: ['listed-admin', 'listed-coach'].map(fixtureEmail),
                    teamPermissions: {
                        scorekeeping: { mode: 'selected', memberIds: ['uid-helper'] },
                        videography: { mode: 'selected', memberIds: ['video-only'] }
                    }
                });
                await setDoc(doc(db, teamPath(teamB)), {
                    ...team, ownerId: 'other-basketball-owner', adminEmails: [fixtureEmail('other-coach')],
                    teamPermissions: { scorekeeping: { mode: 'all_confirmed', memberIds: [] } }
                });
                for (const [uid, parentTeamIds] of [
                    ['uid-helper', []], ['rsvp-helper', []], ['basketball-owner', []],
                    ['listed-admin', []], ['listed-coach', []], ['other-coach', []],
                    ['global-basketball-admin', []], ['video-only', []], ['newcomer', []],
                    ['one-team-parent', [teamA]], ['two-team-parent', [teamA, teamB]],
                    ['unassigned-player', []], ['email-only-admin', []]
                ]) {
                    await setDoc(doc(db, `users/${uid}`), {
                        isAdmin: uid === 'global-basketball-admin', parentTeamIds, parentPlayerKeys: []
                    });
                }
                await setDoc(doc(db, `${teamPath(teamA)}/players/unassigned-player`), {
                    userId: 'unassigned-player'
                });
                const game = { type: 'game', visibility: 'private', status: 'scheduled', liveStatus: 'scheduled' };
                for (const [path, overrides] of [
                    [gamePath(), {}], [gamePath(teamB), {}],
                    [gamePath(teamA, 'cancelled'), { status: 'cancelled' }],
                    [gamePath(teamA, 'deleted'), { liveStatus: 'deleted' }],
                    [gamePath(teamA, 'badge'), { badgeScoreControl: true }],
                    [gamePath(teamA, 'diamond'), { trackingEngine: 'diamond-v2' }]
                ]) {
                    await setDoc(doc(db, path), { ...game, ...overrides });
                    await setDoc(event(db, path, 'existing'), stat);
                }
                for (const path of [gamePath(), gamePath(teamB)]) {
                    const batch = writeBatch(db);
                    for (const [index, id] of seedIds.entries()) {
                        batch.set(play(db, path, id), {
                            ...score('basketball-owner'), createdAt: Timestamp.fromMillis(1000 - index)
                        });
                    }
                    await batch.commit();
                }
            });
        }

        async function publishAndCorrect(db, path, uid) {
            const live = play(db, path, uid);
            const statRef = event(db, path, uid);
            await assertSucceeds(setDoc(live, { ...score(uid), createdAt: serverTimestamp() }));
            await assertSucceeds(setDoc(statRef, stat));
            await assertSucceeds(updateDoc(statRef, { value: 3 }));
            const latest = (await assertSucceeds(feed(db, path))).docs.filter(entry => entry.id === live.id);
            expect(latest).toHaveLength(1);
            expect(latest[0].data()).toMatchObject(score(uid));
            expect(latest[0].data().createdAt).toBeInstanceOf(Timestamp);
            const corrected = await assertSucceeds(getDocFromServer(statRef));
            expect(corrected.id).toBe(uid);
            expect(corrected.data()).toEqual({ ...stat, value: 3 });
        }

        async function expectBoundedFeed(db, path) {
            expect(ids(await assertSucceeds(feed(db, path)))).toEqual(seedIds.slice(0, 20));
            await denied(feed(db, path, 21));
            await denied(feed(db, path, null));
        }

        async function expectNoScoring(db, path, uid, existingId = 'existing', existingValue = 2) {
            const rejectedId = `rejected-${uid}`;
            const absent = async admin => {
                expect((await getDocFromServer(play(admin, path, rejectedId))).exists()).toBe(false);
                expect((await getDocFromServer(event(admin, path, rejectedId))).exists()).toBe(false);
            };
            await privileged(absent);
            await denied(setDoc(play(db, path, rejectedId), { ...score(uid), createdAt: serverTimestamp() }));
            await denied(setDoc(event(db, path, rejectedId), stat));
            await denied(updateDoc(event(db, path, existingId), { value: 9 }));
            await privileged(async admin => {
                await absent(admin);
                expect((await getDocFromServer(event(admin, path, existingId))).data())
                    .toEqual({ ...stat, value: existingValue });
                if (existingId !== 'existing') {
                    expect((await getDocFromServer(play(admin, path, existingId))).data())
                        .toMatchObject(score(uid));
                }
            });
        }

        it('lets an unverified selected UID read and score until membership is removed', async () => {
            await seedBasketball();
            const db = selectedDb();
            await expectBoundedFeed(db, gamePath());
            await publishAndCorrect(db, gamePath(), 'uid-helper');
            await privileged(admin => updateDoc(doc(admin, teamPath(teamA)), {
                'teamPermissions.scorekeeping.memberIds': []
            }));
            await expectNoScoring(db, gamePath(), 'uid-helper', 'uid-helper', 3);
        });

        it.each([
            ['confirmed response', { response: 'confirmed' }],
            ['legacy yes status', { status: 'yes' }]
        ])('lets an all-confirmed helper with %s score until response becomes no', async (_, rsvp) => {
            await seedBasketball();
            await privileged(admin => setDoc(doc(admin, rsvpPath), rsvp));
            const path = gamePath(teamB);
            const db = authedDb('rsvp-helper');
            await expectBoundedFeed(db, path);
            await publishAndCorrect(db, path, 'rsvp-helper');
            await privileged(admin => updateDoc(doc(admin, rsvpPath), { response: 'no' }));
            await expectNoScoring(db, path, 'rsvp-helper', 'rsvp-helper', 3);
        });

        it.each([
            ['team owner', 'basketball-owner'],
            ['verified team admin', 'listed-admin'],
            ['verified coach on the admin list', 'listed-coach'],
            ['global admin', 'global-basketball-admin']
        ])('lets the %s read and score a private game', async (_, uid) => {
            await seedBasketball();
            const db = authedDb(uid);
            await expectBoundedFeed(db, gamePath());
            await publishAndCorrect(db, gamePath(), uid);
        });

        it('keeps private-feed read access separate from scoring access', async () => {
            await seedBasketball();
            const path = gamePath();
            await publishAndCorrect(selectedDb(), path, 'uid-helper');
            for (const [uid, db, canRead] of [
                ['anonymous', testEnv.unauthenticatedContext().firestore(), false],
                ['one-team-parent', authedDb('one-team-parent'), true],
                ['two-team-parent', authedDb('two-team-parent'), true],
                ['video-only', authedDb('video-only'), true],
                ['email-only-admin', authedDb('email-only-admin', fixtureEmail('listed-admin'), false), false],
                ['unassigned-player', authedDb('unassigned-player'), false],
                ['newcomer', authedDb('newcomer'), false]
            ]) {
                if (canRead) {
                    expect(ids(await assertSucceeds(feed(db, path)))).toContain('uid-helper');
                } else {
                    await denied(feed(db, path));
                }
                await expectNoScoring(db, path, uid);
            }
        }, 15_000);

        it('keeps stat deletion manager-only and live plays immutable even for the owner', async () => {
            await seedBasketball();
            const path = gamePath();
            const helper = selectedDb();
            await publishAndCorrect(helper, path, 'uid-helper');
            await denied(deleteDoc(event(helper, path, 'uid-helper')));
            const owner = authedDb('basketball-owner');
            const statRef = event(owner, path, 'uid-helper');
            expect((await assertSucceeds(getDocFromServer(statRef))).data()).toEqual({ ...stat, value: 3 });
            const live = play(owner, path, 'uid-helper');
            const original = (await assertSucceeds(getDocFromServer(live))).data();
            await denied(updateDoc(live, { homeScore: 99 }));
            await denied(deleteDoc(live));
            expect((await assertSucceeds(getDocFromServer(live))).data()).toEqual(original);
            await assertSucceeds(deleteDoc(statRef));
            expect((await assertSucceeds(getDocFromServer(statRef))).exists()).toBe(false);
        });

        it('rejects each mismatched live-event attribution field independently', async () => {
            await seedBasketball();
            const uid = 'uid-helper';
            const db = selectedDb();
            await publishAndCorrect(db, gamePath(), uid);
            for (const field of ['createdBy', 'actorUid']) {
                const ref = play(db, gamePath(), `wrong-${field}`);
                expect((await assertSucceeds(getDocFromServer(ref))).exists()).toBe(false);
                await denied(setDoc(ref, { ...score(uid), [field]: 'newcomer', createdAt: serverTimestamp() }));
                expect((await assertSucceeds(getDocFromServer(ref))).exists()).toBe(false);
            }
        });

        it('isolates delegated scorekeepers and listed coaches to their own teams', async () => {
            await seedBasketball();
            const helper = selectedDb();
            const coach = authedDb('other-coach');
            await publishAndCorrect(helper, gamePath(), 'uid-helper');
            await publishAndCorrect(coach, gamePath(teamB), 'other-coach');
            await expectNoScoring(helper, gamePath(teamB), 'uid-helper');
            await denied(feed(coach, gamePath()));
            await expectNoScoring(coach, gamePath(), 'other-coach');
        });

        it.each(['cancelled', 'deleted'])('blocks delegated scoring on a %s game', async game => {
            await seedBasketball();
            const db = selectedDb();
            await publishAndCorrect(db, gamePath(), 'uid-helper');
            await expectNoScoring(db, gamePath(teamA, game), 'uid-helper');
        });

        it.each(['badge', 'diamond'])('blocks legacy scoring by helpers and managers on a %s game', async engine => {
            await seedBasketball();
            const helper = selectedDb();
            const owner = authedDb('basketball-owner');
            await publishAndCorrect(helper, gamePath(), 'uid-helper');
            await publishAndCorrect(owner, gamePath(), 'basketball-owner');
            await expectNoScoring(helper, gamePath(teamA, engine), 'uid-helper');
            await expectNoScoring(owner, gamePath(teamA, engine), 'basketball-owner');
        });

        it('requires boolean true for social report reads and blocks self-promotion', async () => {
            const path = 'socialReports/fixture-report';
            const report = { postId: 'fixture-post', reporterId: 'fixture-reporter' };
            const flags = [
                ['boolean-true', { isAdmin: true }], ['boolean-false', { isAdmin: false }],
                ['absent', {}], ['null-flag', { isAdmin: null }], ['string-true', { isAdmin: 'true' }]
            ];
            await privileged(async db => {
                await setDoc(doc(db, path), report);
                for (const [uid, flag] of flags) {
                    await setDoc(doc(db, `users/${uid}`), { parentTeamIds: [], parentPlayerKeys: [], ...flag });
                }
            });
            for (const [uid, flag] of flags) {
                const read = getDocFromServer(doc(authedDb(uid), path));
                if (flag.isAdmin === true) {
                    expect((await assertSucceeds(read)).data()).toEqual(report);
                } else {
                    await denied(read);
                }
            }
            const profile = 'users/boolean-false';
            await denied(updateDoc(doc(authedDb('boolean-false'), profile), { isAdmin: true }));
            await privileged(async db => {
                expect((await getDocFromServer(doc(db, profile))).data().isAdmin).toBe(false);
            });
        });
    });

    it('limits private recurring practice writes to managers of the selected team', async () => {
        const teamPath = 'teams/practice-team';
        const series = {
            type: 'practice', visibility: 'private', isSeriesMaster: true,
            date: new Date('2026-12-25T05:55Z'), end: new Date('2026-12-25T06:25Z'),
            startTime: '23:55', endTime: '00:25', endDayOffset: 1,
            recurrence: { freq: 'weekly', byDays: ['TH'], count: 3 },
            overrides: {}, exDates: []
        };
        const roles = [
            ['owner-1', true], ['team-admin-1', true], ['admin-1', true],
            ['parent-1', false], ['self-player', false], ['second-parent', false],
            ['scorekeeper-1', false], ['other-owner', false], ['newcomer', false], [null, false]
        ];
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, teamPath), {
                ownerId: 'owner-1', isPublic: false, active: true, adminEmails: [fixtureEmail('team-admin-1')],
                teamPermissions: { scorekeeping: { mode: 'selected', memberIds: ['scorekeeper-1'] } }
            });
            await setDoc(doc(db, 'teams/other-practice-team'), { ownerId: 'other-owner', isPublic: false, active: true });
            for (const [uid, teamIds] of [
                ['parent-1', ['practice-team']],
                ['self-player', ['practice-team']],
                ['second-parent', ['practice-team', 'other-practice-team']],
                ['other-owner', []], ['newcomer', []]
            ]) await setDoc(doc(db, `users/${uid}`), { parentTeamIds: teamIds }, { merge: true });
            // Keep each role's updates meaningful after the authorized roles have written.
            for (const [uid] of roles) await setDoc(doc(db, `${teamPath}/games/series-${uid || 'visitor'}`), series);
        });

        for (const [uid, manager] of roles) {
            const db = uid ? authedDb(uid) : testEnv.unauthenticatedContext().firestore();
            const assertAccess = manager ? assertSucceeds : assertFails;
            await assertAccess(setDoc(doc(db, `${teamPath}/games/create-${uid || 'visitor'}`), series));
            const existing = doc(db, `${teamPath}/games/series-${uid || 'visitor'}`);
            await assertAccess(updateDoc(existing, { recurrence: { ...series.recurrence, count: 4 } }));
            await assertAccess(updateDoc(existing, { overrides: { '2026-12-31': { endTime: '23:45', endDayOffset: 0 } } }));
            await assertAccess(updateDoc(existing, { exDates: ['2027-01-07'] }));
        }
        await assertSucceeds(setDoc(doc(authedDb('other-owner'), 'teams/other-practice-team/games/series'), series));
    });

    it('retains classic Final stat permissions without trusting an unverified team-admin alias', async () => {
        const teamPath = 'teams/public-team';
        const finalPath = `${teamPath}/games/classic-final`;
        const privatePath = `${teamPath}/games/classic-private-final`;
        const alias = fixtureEmail('admin-alias');
        const total = { stats: { pts: 12 } };
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await updateDoc(doc(db, teamPath), { adminEmails: [alias] });
            await setDoc(doc(db, finalPath), { type: 'game', status: 'completed', visibility: 'public' });
            await setDoc(doc(db, privatePath), { type: 'game', status: 'completed', visibility: 'private' });
            await setDoc(doc(db, `${finalPath}/privatePlayerStats/player-1`), { stats: { effort: 7 } });
            await setDoc(doc(db, `${privatePath}/aggregatedStats/player-1`), total);
        });

        for (const [uid, email] of [['owner-1'], ['team-admin-1', alias], ['admin-1']]) {
            const db = authedDb(uid, email);
            await assertSucceeds(setDoc(doc(db, `${finalPath}/aggregatedStats/player-1`), total));
            await assertSucceeds(setDoc(doc(db, `${finalPath}/teamStats/team`), { stats: { turnovers: 2 } }));
        }
        const visitor = testEnv.unauthenticatedContext().firestore();
        expect((await assertSucceeds(getDoc(doc(visitor, `${finalPath}/aggregatedStats/player-1`)))).data()).toEqual(total);
        await assertFails(getDoc(doc(visitor, `${privatePath}/aggregatedStats/player-1`)));
        for (const db of [visitor, authedDb('parent-1'), authedDb('unrelated-1'), authedDb('email-only', alias, false)]) {
            await assertFails(getDoc(doc(db, `${finalPath}/privatePlayerStats/player-1`)));
            await assertFails(setDoc(doc(db, `${finalPath}/aggregatedStats/player-1`), { stats: { pts: 13 } }));
            await assertFails(setDoc(doc(db, `${finalPath}/teamStats/team`), { stats: { turnovers: 3 } }));
        }
    });

    it('denies anonymous and unrelated reads of public canonical team and game documents', async () => {
        const anonymousDb = testEnv.unauthenticatedContext().firestore();
        const unrelatedDb = authedDb('unrelated-1');
        await assertFails(getDoc(doc(anonymousDb, 'teams/public-team')));
        await assertFails(getDoc(doc(anonymousDb, 'teams/public-team/games/game-1')));
        await assertFails(getDoc(doc(unrelatedDb, 'teams/public-team')));
        await assertFails(getDoc(doc(unrelatedDb, 'teams/public-team/games/game-1')));
        await assertFails(getDocs(query(collection(anonymousDb, 'teams'), where('isPublic', '==', true))));
    });

    it('preserves canonical team reads for managers and parents while denying scoped helpers', async () => {
        for (const [uid, email] of [
            ['owner-1', 'owner@example.com'],
            ['team-admin-1', 'team-admin@example.com'],
            ['parent-1', 'parent@example.com'],
            ['admin-1', 'admin-1@example.com']
        ]) {
            try {
                await assertSucceeds(getDoc(doc(authedDb(uid, email), 'teams/public-team')));
            } catch (error) {
                throw new Error(`Expected ${uid} to read the team document: ${error.message}`);
            }
        }

        for (const [uid, email] of [
            ['scorekeeper-1', 'scorekeeper-1@example.com'],
            ['videographer-1', 'videographer-1@example.com'],
            ['streamer-1', 'streamer-1@example.com'],
            ['media-1', 'media-1@example.com'],
            ['legacy-streamer', 'legacy-streamer@example.com']
        ]) {
            try {
                await assertFails(getDoc(doc(authedDb(uid, email), 'teams/public-team')));
            } catch (error) {
                throw new Error(`Expected ${uid} to be denied the team document: ${error.message}`);
            }
        }

        for (const [uid, email] of [
            ['owner-1', 'owner@example.com'],
            ['parent-1', 'parent@example.com'],
            ['scorekeeper-1', 'scorekeeper-1@example.com'],
            ['videographer-1', 'videographer-1@example.com'],
            ['streamer-1', 'streamer-1@example.com'],
            ['official-1', 'official@example.com']
        ]) {
            try {
                await assertSucceeds(getDoc(doc(authedDb(uid, email), 'teams/public-team/games/game-1')));
            } catch (error) {
                throw new Error(`Expected ${uid} to read the game document: ${error.message}`);
            }
        }
    });

    it('preserves canonical game reads for confirmed videographers in all-confirmed mode', async () => {
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const firestore = context.firestore();
            await updateDoc(doc(firestore, 'teams/public-team'), {
                'teamPermissions.videography.mode': 'all_confirmed',
                'teamPermissions.videography.memberIds': []
            });
            await setDoc(doc(firestore, 'users/confirmed-videographer'), {
                isAdmin: false,
                parentTeamIds: [],
                parentPlayerKeys: []
            });
            await setDoc(doc(firestore, 'teams/public-team/games/game-1/rsvps/confirmed-videographer'), {
                response: 'confirmed'
            });
        });

        const confirmedVideographerDb = authedDb('confirmed-videographer');
        await assertSucceeds(getDoc(doc(confirmedVideographerDb, 'teams/public-team/games/game-1')));
        await assertFails(getDoc(doc(authedDb('unrelated-1'), 'teams/public-team/games/game-1')));
    });

    it('denies unverified email-only officials game, protected event, notification, and update access', async () => {
        const unverifiedOfficialDb = authedDb('email-only-official', 'official@example.com', false);
        const gameRef = doc(unverifiedOfficialDb, 'teams/public-team/games/private-officiating-game');

        await assertFails(getDoc(gameRef));
        await assertFails(getDoc(doc(
            unverifiedOfficialDb,
            'teams/public-team/games/private-officiating-game/events/private-event-1'
        )));
        await assertFails(getDoc(doc(
            unverifiedOfficialDb,
            'teams/public-team/officiatingNotifications/notification-1'
        )));

        for (const update of [
            { homeScore: 7 },
            { status: 'completed' },
            { liveStatus: 'live' },
            { officiatingSlots: [] },
            { officiatingCoverageStatus: 'covered' }
        ]) {
            await assertFails(updateDoc(gameRef, update));
        }
    });

    it('preserves verified email-derived officiating access', async () => {
        const verifiedOfficialDb = authedDb('email-only-official', 'official@example.com', true);
        const gameRef = doc(verifiedOfficialDb, 'teams/public-team/games/private-officiating-game');

        await assertSucceeds(getDoc(gameRef));
        await assertSucceeds(getDoc(doc(
            verifiedOfficialDb,
            'teams/public-team/games/private-officiating-game/events/private-event-1'
        )));
        await assertSucceeds(getDoc(doc(
            verifiedOfficialDb,
            'teams/public-team/officiatingNotifications/notification-1'
        )));
        await assertSucceeds(updateDoc(gameRef, { homeScore: 2 }));
    });

    it('preserves UID-derived officiating access without a verified email claim', async () => {
        const uidAssignedOfficialDb = authedDb('official-1', 'other@example.com', false);
        const gameRef = doc(uidAssignedOfficialDb, 'teams/public-team/games/private-officiating-game');

        await assertSucceeds(getDoc(gameRef));
        await assertSucceeds(getDoc(doc(
            uidAssignedOfficialDb,
            'teams/public-team/games/private-officiating-game/events/private-event-1'
        )));
        await assertSucceeds(getDoc(doc(
            uidAssignedOfficialDb,
            'teams/public-team/officiatingNotifications/notification-1'
        )));
        await assertSucceeds(updateDoc(gameRef, { awayScore: 1 }));
    });

    it('preserves team-manager and platform-admin access to private officiating records', async () => {
        for (const [uid, email] of [
            ['team-admin-1', 'team-admin@example.com'],
            ['admin-1', 'admin-1@example.com']
        ]) {
            const authorizedDb = authedDb(uid, email);
            const gameRef = doc(authorizedDb, 'teams/public-team/games/private-officiating-game');

            await assertSucceeds(getDoc(gameRef));
            await assertSucceeds(getDoc(doc(
                authorizedDb,
                'teams/public-team/games/private-officiating-game/events/private-event-1'
            )));
            await assertSucceeds(getDoc(doc(
                authorizedDb,
                'teams/public-team/officiatingNotifications/notification-1'
            )));
            await assertSucceeds(updateDoc(gameRef, { homeScore: uid === 'admin-1' ? 4 : 3 }));
        }
    });

    it('keeps intended public live-event reads without exposing the containing game document', async () => {
        const anonymousDb = testEnv.unauthenticatedContext().firestore();
        await assertSucceeds(getDoc(doc(anonymousDb, 'teams/public-team/games/game-1/liveEvents/event-1')));
        await assertFails(getDoc(doc(anonymousDb, 'tournaments/tournament-1/sharedGames/shared-1')));
        await assertSucceeds(getDoc(doc(
            anonymousDb,
            'tournaments/tournament-1/sharedGames/shared-1/liveEvents/event-1'
        )));
    });

    it('preserves scorekeeper writes while blocking unrelated writes', async () => {
        const scorekeeperDb = authedDb('scorekeeper-1');
        const unrelatedDb = authedDb('unrelated-1');
        await assertSucceeds(updateDoc(doc(scorekeeperDb, 'teams/public-team/games/game-1'), {
            homeScore: 1
        }));
        await assertFails(updateDoc(doc(unrelatedDb, 'teams/public-team/games/game-1'), {
            homeScore: 99
        }));
    });

    it('denies delegated scorekeepers destructive game lifecycle updates', async () => {
        const gameRef = doc(authedDb('scorekeeper-1'), 'teams/public-team/games/game-1');
        for (const field of ['status', 'liveStatus']) {
            for (const value of ['deleted', 'cancelled', 'canceled', 'archived', null, 1]) {
                await assertFails(updateDoc(gameRef, { [field]: value }));
            }
        }
    });

    it('denies delegated scorekeepers deletion of either canonical lifecycle field', async () => {
        const gameRef = doc(authedDb('scorekeeper-1'), 'teams/public-team/games/game-1');
        for (const field of ['status', 'liveStatus']) {
            await assertFails(updateDoc(gameRef, { [field]: deleteField() }));
        }
    });

    it('preserves delegated score updates for legacy games that never had lifecycle fields', async () => {
        await testEnv.withSecurityRulesDisabled(async (context) => {
            await setDoc(doc(context.firestore(), 'teams/public-team/games/legacy-game'), {
                type: 'game',
                visibility: 'public'
            });
        });

        const legacyGameRef = doc(authedDb('scorekeeper-1'), 'teams/public-team/games/legacy-game');
        await assertSucceeds(updateDoc(legacyGameRef, { homeScore: 1 }));
    });

    it('denies delegated score and lifecycle updates when an existing lifecycle value is unsupported', async () => {
        const gameRef = doc(authedDb('scorekeeper-1'), 'teams/public-team/games/game-1');
        for (const field of ['status', 'liveStatus']) {
            const otherField = field === 'status' ? 'liveStatus' : 'status';
            for (const value of ['deleted', 'cancelled', 'canceled', 'archived']) {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await updateDoc(doc(context.firestore(), 'teams/public-team/games/game-1'), {
                        status: field === 'status' ? value : 'scheduled',
                        liveStatus: field === 'liveStatus' ? value : 'scheduled'
                    });
                });

                await assertFails(updateDoc(gameRef, { homeScore: 9 }));
                await assertFails(updateDoc(gameRef, { [otherField]: 'completed' }));
            }
        }
    });

    it('requires delegated completion attribution to identify the scorekeeper on a completion transition', async () => {
        const gameRef = doc(authedDb('scorekeeper-1'), 'teams/public-team/games/game-1');
        await assertFails(updateDoc(gameRef, {
            status: 'completed',
            liveStatus: 'completed'
        }));
        await assertFails(updateDoc(gameRef, {
            status: 'completed',
            liveStatus: 'completed',
            completedBy: 'unrelated-1',
            completedAt: serverTimestamp()
        }));
        await assertFails(updateDoc(gameRef, {
            completedBy: 'scorekeeper-1',
            completedAt: serverTimestamp()
        }));
        await assertFails(updateDoc(gameRef, {
            status: 'completed',
            liveStatus: 'completed',
            completedBy: 'scorekeeper-1',
            completedAt: new Date(0)
        }));
    });

    it('allows score-only and supported completion updates for selected and confirmed scorekeepers', async () => {
        const selectedGameRef = doc(authedDb('scorekeeper-1'), 'teams/public-team/games/game-1');
        await assertSucceeds(updateDoc(selectedGameRef, {
            homeScore: 2,
            awayScore: 1
        }));
        await assertSucceeds(updateDoc(selectedGameRef, {
            status: 'completed',
            liveStatus: 'completed',
            completedBy: 'scorekeeper-1',
            completedAt: serverTimestamp()
        }));

        await testEnv.withSecurityRulesDisabled(async (context) => {
            await updateDoc(doc(context.firestore(), 'teams/public-team'), {
                'teamPermissions.scorekeeping.mode': 'all_confirmed',
                'teamPermissions.scorekeeping.memberIds': []
            });
        });
        const confirmedGameRef = doc(authedDb('confirmed-scorekeeper'), 'teams/public-team/games/game-2');
        await assertSucceeds(updateDoc(confirmedGameRef, {
            homeScore: 3,
            awayScore: 2
        }));
        await assertSucceeds(updateDoc(confirmedGameRef, {
            status: 'completed',
            liveStatus: 'completed',
            completedBy: 'confirmed-scorekeeper',
            completedAt: serverTimestamp()
        }));
    });

    it('preserves delegated completion attribution across a second partial transition', async () => {
        const firstScorekeeperRef = doc(authedDb('scorekeeper-1'), 'teams/public-team/games/game-1');
        await assertSucceeds(updateDoc(firstScorekeeperRef, {
            status: 'completed',
            completedBy: 'scorekeeper-1',
            completedByName: 'First Scorekeeper',
            completedAt: serverTimestamp()
        }));

        const secondScorekeeperRef = doc(authedDb('scorekeeper-2'), 'teams/public-team/games/game-1');
        await assertFails(updateDoc(secondScorekeeperRef, {
            liveStatus: 'completed',
            completedBy: 'scorekeeper-2',
            completedByName: 'Second Scorekeeper',
            completedAt: serverTimestamp()
        }));
        await assertSucceeds(updateDoc(secondScorekeeperRef, {
            liveStatus: 'completed'
        }));
    });

    it.each([false, true])('saves a real delegated tracker finish under the rules (Beta=%s)', async includeTimeMs => {
        const teamId = 'public-team';
        const gameId = includeTimeMs ? 'game-2' : 'game-1';
        const path = `teams/${teamId}/games/${gameId}`;
        const uid = includeTimeMs ? 'confirmed-scorekeeper' : 'scorekeeper-1';
        const db = authedDb(uid);
        if (includeTimeMs) {
            await testEnv.withSecurityRulesDisabled(async context => {
                const admin = context.firestore();
                await updateDoc(doc(admin, `teams/${teamId}`), {
                    'teamPermissions.scorekeeping.mode': 'all_confirmed',
                    'teamPermissions.scorekeeping.memberIds': []
                });
                await updateDoc(doc(admin, path), { status: 'live', liveStatus: 'live' });
            });
        }
        const stat = includeTimeMs ? 'pts' : 'goals';
        const finalHome = includeTimeMs ? 2 : 1;
        const opponentStats = { opponent: { [stat]: 0 } };
        const savedSummary = 'Earlier report\nSecond line';
        await testEnv.withSecurityRulesDisabled(async context => {
            await updateDoc(doc(context.firestore(), path), { summary: savedSummary });
        });
        const finish = {
            db, doc, collection, runTransaction, serverTimestamp,
            teamId, gameId, currentUserUid: uid, expectedEpoch: '', includeTimeMs,
            finalHome, finalAway: 0, summary: includeTimeMs ? '' : undefined, opponentStats,
            gameLog: [{ text: 'Recorded score', time: '00:05', period: '1',
                undoData: { type: 'stat', playerId: 'player-1', statKey: stat, value: finalHome } }],
            players: [{ id: 'player-1', name: 'Fixture player' }],
            playerStatsByPlayerId: { 'player-1': { [stat]: finalHome, effort: 3, ...(includeTimeMs ? { time: 5000 } : {}) } },
            columns: [stat, 'effort'],
            statTrackerConfig: { statDefinitions: [{ acronym: 'effort', id: 'effort', visibility: 'private', scope: 'player' }] }
        };
        await assertFails(commitStandardTrackerFinishData({
            ...finish, db: authedDb('parent-1'), currentUserUid: 'parent-1'
        }));
        const reportDb = authedDb('parent-1');
        const gameRef = doc(reportDb, path);
        const events = collection(reportDb, `${path}/events`);
        const publicRef = doc(reportDb, `${path}/aggregatedStats/player-1`);
        const privateRef = doc(db, `${path}/privatePlayerStats/player-1`);
        expect((await getDoc(gameRef)).data()).toMatchObject({
            status: includeTimeMs ? 'live' : 'scheduled', summary: savedSummary
        });
        expect((await getDocs(events)).empty).toBe(true);
        expect((await getDoc(publicRef)).exists()).toBe(false);
        expect((await getDoc(privateRef)).exists()).toBe(false);

        await assertSucceeds(commitStandardTrackerFinishData(finish));
        const saved = (await getDoc(gameRef)).data();
        expect(saved).toMatchObject({
            status: 'completed', liveStatus: includeTimeMs ? 'live' : 'scheduled',
            completedBy: uid, homeScore: finalHome, awayScore: 0,
            scoreOrientation: 'team-opponent', summary: includeTimeMs ? '' : savedSummary, opponentStats
        });
        expect(saved.completedAt).toBeInstanceOf(Timestamp);
        expect(saved).not.toHaveProperty('completedByName');
        const plays = (await getDocs(events)).docs;
        expect(plays.map(play => play.id)).toEqual(['finish-log-000001']);
        expect(plays[0].data()).toMatchObject({ playerId: 'player-1', statKey: stat, value: finalHome });
        const totals = (await getDoc(publicRef)).data();
        expect(totals.stats).toEqual({ [stat]: finalHome });
        expect(totals.timeMs).toBe(includeTimeMs ? 5000 : undefined);
        expect((await getDoc(privateRef)).data().stats).toEqual({ effort: 3 });
        await assertFails(getDoc(doc(reportDb, privateRef.path)));
        if (!includeTimeMs) {
            const secondUid = 'scorekeeper-2';
            await assertSucceeds(commitStandardTrackerFinishData({
                ...finish, db: authedDb(secondUid), currentUserUid: secondUid, summary: 'Retry'
            }));
            const retried = (await getDoc(gameRef)).data();
            expect(retried.summary).toBe('Retry');
            expect(retried.completedBy).toBe(uid);
            expect(retried.completedAt.isEqual(saved.completedAt)).toBe(true);
            expect((await getDocs(events)).docs.map(play => play.id)).toEqual(['finish-log-000001']);
        }
    });

    function liveFinish(db, uid, gameId = 'game-1', patch = {}) {
        const path = `teams/public-team/games/${gameId}`;
        const gameRef = doc(db, path);
        const ref = suffix => doc(db, `${path}/${suffix}`);
        const resultPatch = { homeScore: 0, awayScore: 2, scoreOrientation: 'venue', ...patch };
        const finishContext = { phase: 'details', uid, gamePath: path, getCurrentUid: () => uid,
            getActiveGamePath: () => path, resultPatch, Timestamp, serverTimestamp, replay: false };
        const options = { db, gameRef, expectedEpoch: '', runTransaction, finishContext };
        const event = (suffix, data = { points: 2 }, replay = false) => persistLiveEpochWrites({ ...options,
            finishContext: { ...finishContext, replay }, writes: [{ kind: 'set', ref: ref(suffix), data }] });
        const intent = id => ({ eventId: id, type: 'stat', playerId: 'p1', statKey: 'pts', value: 2, homeScore: 0, awayScore: 2,
            createdBy: uid, actorUid: uid, clientCreatedAt: '2026-01-01T00:00:00.000Z',
            liveStatsVersion: 1, liveStatsEpoch: '', description: 'Play '.repeat(100),
            lineup: ['p1', 'p2'], video: { offset: 5 } });
        const immutable = (id, data = intent(id), run = runTransaction, mode = 'finish') => persistLiveEpochWrites({
            db: gameRef.firestore, gameRef, expectedEpoch: '', runTransaction: run, liveEventContext: { ...finishContext, mode },
            writes: [{ kind: 'set', ref: ref(`liveEvents/${id}`), data }]
        });
        const total = (privatePayload = null, replay = false) => persistLiveAggregateSnapshot({ ...options,
            finishContext: { ...finishContext, replay }, statsRef: ref('aggregatedStats/p1'),
            privateRef: ref('privatePlayerStats/p1'), payload: { stats: { pts: 2 } }, privatePayload });
        const final = (replay = false, run = runTransaction) => persistLiveEpochWrites({ ...options, runTransaction: run,
            finishContext: { ...finishContext, phase: 'final', replay }, writes: [{ kind: 'update', ref: gameRef }] });
        return { gameRef, ref, event, total, final, intent, immutable };
    }

    it.each(['scorekeeper-1', 'parent-1', 'second-parent', 'owner-1', 'team-admin-1', 'assistant-1'])(
        'saves guarded Live details and Final under the current grant (%s)', async uid => {
            const parent = ['parent-1', 'second-parent'].includes(uid);
            const gameId = parent ? 'game-2' : 'game-1';
            const owner = liveFinish(authedDb('owner-1'), 'owner-1', gameId);
            const meta = { liveStatsVersion: 1, liveStatsEpoch: '' };
            await testEnv.withSecurityRulesDisabled(async ctx => {
                const db = ctx.firestore(), team = doc(db, 'teams/public-team');
                if (parent) {
                    await setDoc(doc(db, `users/${uid}`), { isAdmin: false, parentTeamIds: ['public-team'] }, { merge: true });
                    await updateDoc(team, { 'teamPermissions.scorekeeping.mode': 'all_confirmed' });
                    await setDoc(doc(db, `${owner.gameRef.path}/rsvps/${uid}`), { response: 'confirmed' });
                }
                if (uid === 'assistant-1') await updateDoc(team, { adminEmails: [fixtureEmail(uid)] });
                await setDoc(doc(db, owner.ref('aggregatedStats/p1').path), { keep: 1 });
                await setDoc(doc(db, owner.ref('privatePlayerStats/p1').path), { stale: true });
            });
            const live = liveFinish(authedDb(uid, uid === 'team-admin-1' ? 'team-admin@example.com' : fixtureEmail(uid), uid !== 'scorekeeper-1'), uid, gameId,
                { completedBy: 'queued', completedAt: Timestamp.fromMillis(0), completedByName: 'Queued' });
            for (const suffix of ['events/new', 'liveEvents/new']) {
                expect(await live.event(suffix)).toEqual({ outcome: 'details-saved' });
                expect((await getDocFromServer(owner.ref(suffix))).data()).toEqual({ points: 2, ...meta });
            }
            await assertFails(live.event('liveEvents/new'));
            const id = 'frozen-play', payload = live.intent(id);
            const interrupted = new Error('Lost response');
            await expect(live.immutable(id, payload, async (db, callback) => {
                await runTransaction(db, callback);
                throw interrupted;
            })).rejects.toBe(interrupted);
            const play = owner.ref(`liveEvents/${id}`);
            const original = (await getDocFromServer(play)).data();
            expect(original).toEqual({ ...payload, createdAt: expect.any(Timestamp) });
            expect(await live.immutable(id, JSON.parse(JSON.stringify(payload)), runTransaction, 'standalone'))
                .toEqual({ outcome: 'details-saved' });
            expect(await live.immutable(id, { ...payload, video: { offset: 6 } }))
                .toEqual({ outcome: 'refused', cause: 'event-mismatch' });
            expect((await getDocFromServer(play)).data()).toEqual(original);
            const otherGame = liveFinish(authedDb('owner-1'), 'owner-1', gameId === 'game-1' ? 'game-2' : 'game-1');
            expect((await getDocFromServer(otherGame.ref(`liveEvents/${id}`))).exists()).toBe(false);
            const rows = (await getDocsFromServer(query(play.parent, limit(20)))).docs;
            expect(rows.filter(row => row.id === id)).toHaveLength(1);
            expect(buildResumeLogFromLiveEvents(rows.map(row => row.data()))).toHaveLength(1);

            expect(await live.total({ stats: { hidden: 3 } })).toEqual({ outcome: 'details-saved' });
            expect((await getDocFromServer(owner.ref('aggregatedStats/p1'))).data()).toEqual({ keep: 1, stats: { pts: 2 }, ...meta });
            expect((await getDocFromServer(owner.ref('privatePlayerStats/p1'))).data()).toEqual({ stats: { hidden: 3 }, ...meta });
            expect(await live.total()).toEqual({ outcome: 'details-saved' });
            expect((await getDocFromServer(owner.ref('privatePlayerStats/p1'))).exists()).toBe(false);
            expect(await live.final()).toEqual({ outcome: 'committed' });
            const saved = (await getDocFromServer(owner.gameRef)).data();
            expect(saved).toMatchObject({ homeScore: 0, awayScore: 2, status: 'completed', liveStatus: 'completed', completedBy: uid });
            expect(saved.completedAt).toBeInstanceOf(Timestamp);
            expect(saved.completedAt.toMillis()).toBeGreaterThan(0);
            expect(saved).not.toHaveProperty('completedByName');
        },
    );

    it.each(['status', 'liveStatus'])('repairs only an authorized matching half (%s) and permits a read-only replay', async field => {
        const owner = liveFinish(authedDb('owner-1'), 'owner-1');
        const scorer = liveFinish(authedDb('scorekeeper-1'), 'scorekeeper-1');
        const parent = liveFinish(authedDb('parent-1'), 'parent-1');
        await testEnv.withSecurityRulesDisabled(async ctx => {
            const db = ctx.firestore();
            await updateDoc(doc(db, 'users/parent-1'), { isAdmin: false });
            await updateDoc(doc(db, 'teams/public-team'), { 'teamPermissions.scorekeeping.memberIds': ['parent-1', 'scorekeeper-1'] });
        });
        expect(await parent.event('events/before-revocation')).toEqual({ outcome: 'details-saved' });
        const original = { [field]: 'completed', homeScore: 0, awayScore: 2,
            completedBy: 'parent-1', completedAt: Timestamp.fromMillis(1000), completedByName: 'Original scorer' };
        await assertSucceeds(updateDoc(owner.gameRef, original));
        await testEnv.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'teams/public-team'), {
            'teamPermissions.scorekeeping.memberIds': ['scorekeeper-1']
        }));
        expect(await scorer.event('events/blocked')).toEqual({ outcome: 'half-matched' });
        expect(await scorer.final(true)).toEqual({ outcome: 'refused', cause: 'replay-scorer-mismatch' });
        await assertFails(parent.final(true));
        expect(await scorer.final()).toEqual({ outcome: 'repaired' });
        await assertFails(getDocFromServer(parent.ref('privatePlayerStats/p1')));
        expect(await parent.total(null, true)).toEqual({ outcome: 'matched' });
        expect(await parent.event('liveEvents/blocked', {}, true)).toEqual({ outcome: 'matched' });
        expect(await parent.final(true)).toEqual({ outcome: 'matched' });
        expect((await getDocFromServer(owner.gameRef)).data()).toMatchObject({ ...original, status: 'completed', liveStatus: 'completed' });
        for (const suffix of ['events/blocked', 'liveEvents/blocked', 'aggregatedStats/p1']) {
            expect((await getDocFromServer(owner.ref(suffix))).exists()).toBe(false);
        }
    });

    it('preserves a winner across a real SDK transaction retry and blocks later details', async () => {
        const scorer = liveFinish(authedDb('owner-1'), 'owner-1');
        const winner = liveFinish(authedDb('scorekeeper-2'), 'scorekeeper-2', 'game-1', { homeScore: 3 });
        expect(await winner.event('events/first', { points: 3 })).toEqual({ outcome: 'details-saved' });
        expect(await winner.total({ stats: { hidden: 4 } })).toEqual({ outcome: 'details-saved' });
        const outcomes = [];
        const race = (db, callback) => runTransaction(db, async tx => {
            const result = await callback(tx);
            outcomes.push(result.outcome);
            if (outcomes.length === 1) expect(await winner.final()).toEqual({ outcome: 'committed' });
            return result;
        });
        expect(await scorer.final(false, race)).toEqual({ outcome: 'conflict' });
        expect(outcomes).toEqual(['committed', 'conflict']);
        expect(await scorer.event('liveEvents/late')).toEqual({ outcome: 'conflict' });
        expect(await scorer.total()).toEqual({ outcome: 'conflict' });
        expect((await getDocFromServer(winner.gameRef)).data()).toMatchObject({ homeScore: 3, completedBy: 'scorekeeper-2' });
        expect((await getDocFromServer(winner.ref('events/first'))).data().points).toBe(3);
        expect((await getDocFromServer(winner.ref('privatePlayerStats/p1'))).data().stats).toEqual({ hidden: 4 });
        expect((await getDocFromServer(winner.ref('liveEvents/late'))).exists()).toBe(false);
    });

    it('rechecks the game on a real immutable event transaction rerun after a competing Final', async () => {
        const scorer = liveFinish(authedDb('owner-1'), 'owner-1');
        const winner = liveFinish(authedDb('scorekeeper-2'), 'scorekeeper-2');
        const outcomes = [];
        const race = (db, callback) => runTransaction(db, async tx => {
            const result = await callback(tx);
            outcomes.push(result.outcome);
            if (outcomes.length === 1) expect(await winner.final()).toEqual({ outcome: 'committed' });
            return result;
        });
        expect(await scorer.immutable('late', undefined, race)).toEqual({ outcome: 'refused', cause: 'replay-scorer-mismatch' });
        expect(outcomes).toEqual(['details-saved', 'refused']);
        expect((await getDocFromServer(scorer.ref('liveEvents/late'))).exists()).toBe(false);
        expect((await getDocFromServer(scorer.gameRef)).data()).toMatchObject({ awayScore: 2, completedBy: 'scorekeeper-2' });
    });

    it('separates immutable retry reads from current create grants and terminal decisions', async () => {
        const uid = 'scorekeeper-1', scorer = liveFinish(authedDb(uid), uid);
        const owner = liveFinish(authedDb('owner-1'), 'owner-1');
        const patch = (path, data) => testEnv.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), path), data));
        expect(await scorer.immutable('saved')).toEqual({ outcome: 'details-saved' });
        await patch('teams/public-team', { 'teamPermissions.scorekeeping.memberIds': [] });
        await assertFails(scorer.immutable('saved')); // canonical game read denied
        await patch(`users/${uid}`, { parentTeamIds: ['public-team'] });
        expect(await scorer.immutable('saved')).toEqual({ outcome: 'details-saved' });
        await assertFails(scorer.immutable('absent')); // readable, but create denied
        expect((await getDocFromServer(owner.ref('liveEvents/absent'))).exists()).toBe(false);
        await patch(owner.gameRef.path, { trackingEngine: 'diamond-v2' });
        await assertSucceeds(getDocFromServer(scorer.gameRef));
        await assertFails(scorer.immutable('saved')); // child read denied, not absence
        await patch(owner.gameRef.path, { status: 'completed', liveStatus: 'completed',
            homeScore: 0, awayScore: 2, completedBy: uid, completedAt: Timestamp.fromMillis(1000) });
        expect(await scorer.immutable('saved')).toEqual({ outcome: 'matched' });
    });

    it('retains Live detail and Final denial without grants and on Badge and Diamond games', async () => {
        const owner = liveFinish(authedDb('owner-1'), 'owner-1');
        for (const uid of ['parent-1', 'self-player', 'videographer-1', 'newcomer', 'other-coach', 'second-parent', 'anonymous']) {
            const db = uid === 'anonymous' ? testEnv.unauthenticatedContext().firestore() : authedDb(uid);
            const actor = liveFinish(db, uid);
            await assertFails(actor.event('events/denied'));
            await assertFails(actor.immutable('denied'));
            await assertFails(actor.total({ stats: { hidden: 1 } }));
            await assertFails(actor.final());
        }
        for (const protection of [{ badgeScoreControl: true }, { badgeScoreControl: false, trackingEngine: 'diamond-v2' }]) {
            await testEnv.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), owner.gameRef.path), protection));
            await assertFails(owner.event('events/denied'));
            await assertFails(owner.immutable('denied'));
            await assertFails(owner.total({ stats: { hidden: 1 } }));
            await assertFails(owner.final());
        }
        await testEnv.withSecurityRulesDisabled(async ctx => {
            const db = ctx.firestore();
            expect((await getDocFromServer(doc(db, owner.gameRef.path))).data().status).toBe('scheduled');
            for (const suffix of ['events/denied', 'liveEvents/denied', 'aggregatedStats/p1', 'privatePlayerStats/p1']) {
                expect((await getDocFromServer(doc(db, owner.ref(suffix).path))).exists()).toBe(false);
            }
        });
    });

    it('requires valid historic attribution when only liveStatus was completed', async () => {
        const db = authedDb('scorekeeper-1');
        const gameRef = doc(db, 'teams/public-team/games/game-1');
        const ownerRef = doc(authedDb('owner-1'), gameRef.path);
        const finish = {
            db, doc, runTransaction, serverTimestamp, teamId: 'public-team', gameId: 'game-1',
            currentUserUid: 'scorekeeper-1', expectedEpoch: '', finalHome: 0, finalAway: 0
        };
        await assertSucceeds(updateDoc(ownerRef, { liveStatus: 'completed' }));
        await assertFails(commitStandardTrackerFinishData(finish));
        expect((await getDoc(gameRef)).data()).toMatchObject({ status: 'scheduled', liveStatus: 'completed' });

        const original = { completedBy: 'owner-1', completedAt: Timestamp.fromMillis(1000), completedByName: 'Original scorer' };
        await assertSucceeds(updateDoc(ownerRef, original));
        await assertSucceeds(commitStandardTrackerFinishData(finish));
        expect((await getDoc(gameRef)).data()).toMatchObject({ status: 'completed', liveStatus: 'completed', ...original });
    });

    it('blocks stale sessions after a manager reset and permits a fresh delegated finish', async () => {
        const db = authedDb('scorekeeper-1');
        const path = 'teams/public-team/games/game-1';
        const gameRef = doc(db, path);
        const events = collection(db, `${path}/events`);
        const finish = {
            db, doc, collection, runTransaction, serverTimestamp, teamId: 'public-team', gameId: 'game-1',
            currentUserUid: 'scorekeeper-1', expectedEpoch: '', finalHome: 1, finalAway: 0,
            gameLog: [{ text: 'Old play', time: '00:05', period: '1' }]
        };
        await assertSucceeds(commitStandardTrackerFinishData(finish));
        const first = (await getDoc(gameRef)).data();
        const reset = { ...finish, resetAt: 1000, resetEventId: 'fixture-reset', getDocs };
        await assertFails(resetStandardTrackerData(reset));
        await assertSucceeds(resetStandardTrackerData({ ...reset, db: authedDb('owner-1') }));
        await expect(commitStandardTrackerFinishData(finish)).rejects.toThrow('reset changed');
        expect((await getDocs(events)).empty).toBe(true);
        expect((await getDoc(gameRef)).data()).toMatchObject({ status: 'scheduled', homeScore: 0 });

        await assertSucceeds(commitStandardTrackerFinishData({
            ...finish, db: authedDb('scorekeeper-2'), currentUserUid: 'scorekeeper-2',
            expectedEpoch: 'id:fixture-reset', finalHome: 0, gameLog: []
        }));
        const fresh = (await getDoc(gameRef)).data();
        expect(fresh).toMatchObject({ status: 'completed', homeScore: 0, completedBy: 'scorekeeper-2' });
        expect(fresh.completedAt.toMillis()).toBeGreaterThan(first.completedAt.toMillis());
        expect((await getDocs(events)).empty).toBe(true);
    });

    it('retains owner and administrator lifecycle authority denied to delegated scorekeepers', async () => {
        for (const [uid, email, gameId] of [
            ['owner-1', 'owner@example.com', 'game-1'],
            ['admin-1', 'admin-1@example.com', 'game-2']
        ]) {
            const gameRef = doc(authedDb(uid, email), `teams/public-team/games/${gameId}`);
            for (const field of ['status', 'liveStatus']) {
                for (const value of ['deleted', 'cancelled', 'canceled']) {
                    await assertSucceeds(updateDoc(gameRef, { [field]: value }));
                }
            }
        }
    });
});
