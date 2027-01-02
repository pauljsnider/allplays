import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as sdk from 'firebase/firestore';
import {
    collection, deleteDoc, deleteField, disableNetwork, doc, enableNetwork, getDocFromServer,
    getDocsFromServer, limit, query, runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc, writeBatch
} from 'firebase/firestore';
import { browserSpecifier } from '../helpers/browser-release.js';
import { serializePublicGame } from '../../functions/public-team-api-core.cjs';
import { standardFixtures } from '../../functions/test/standard-stat-fixtures.cjs';
import { resolveStandardStatPolicy } from '../../functions/standard-stat-visibility.cjs';
import { compactFirestoreRules } from '../../scripts/compact-firestore-rules.mjs';
import { buildCertificateDefaultsCompatibilityRules } from '../../scripts/build-certificate-defaults-compat-rules.mjs';
import { commitStandardTrackerFinishData, resetStandardTrackerData } from '../../js/track-finish.js';
import { buildTrackLiveResetUpdate } from '../../js/track-live-state.js';
import { buildTrackStatsheetApplyPlan, validateTrackStatsheetApplyRows } from '../../js/track-statsheet-apply.js';
import { buildFinishCompletionPlan } from '../../js/live-tracker-finish.js';
import { commitFinishPlan } from '../../js/live-tracker-save-complete.js';
import { getLiveStatsEpoch, readLiveStats } from '../../js/live-aggregate-stats.js';
import {
    createLiveStatsReplacementBatch, persistLiveAggregateSnapshot, persistLiveEpochWrites, resetLiveTrackerData
} from '../../js/live-aggregate-persistence.js';

vi.mock('../../js/vendor/firebase-firestore.js', () => import('firebase/firestore'));
vi.mock('../../apps/app/src/lib/profilePhotoService', () => ({}));
vi.mock('../../js/firebase-ai.js', () => ({ getAI: null, getGenerativeModel: null, GoogleAIBackend: null, Schema: null }));

const source = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const variants = {
    source,
    final: compactFirestoreRules(source),
    compatibility: compactFirestoreRules(buildCertificateDefaultsCompatibilityRules(source))
};
const { game, gamePath, score, events, scope, configPath } = standardFixtures();
const paths = [gamePath, 'teams/t1/games/g2', 'teams/t2/games/g1'];
const child = gamePath + '/trackerStaff/opponents';
const receipt = { id: 'run-1', count: 0, instanceId: 'i1', resetId: null, resetAt: null };
const scheduled = { status: 'scheduled', liveStatus: 'scheduled' };
const completed = { status: 'completed', liveStatus: 'completed' };
const initial = { ...game, ...scheduled, ...score, standardInstanceId: 'i1' };
const prior = { completedAt: Timestamp.fromMillis(10), completedBy: 'prior', completedByName: 'P' };
const tagged = { ...initial, ...completed, ...prior, finishManifest: receipt };
const reset = { ...scheduled, liveResetEventId: 'r2', liveResetAt: 5 };
const attribution = uid => ({ completedAt: serverTimestamp(), completedBy: uid });
const finish = (uid, patch = {}) => ({
    status: 'completed', ...attribution(uid), finishManifest: receipt, ...patch
});
const denied = promise => expect(promise).rejects.toMatchObject({ code: 'permission-denied' });
const roster = [{ id: 'p1', name: 'P1', number: '1', num: '1' }];
const config = { name: 'cfg', columns: ['PTS'], scoringColumn: 'PTS',
    statDefinitions: [{ id: 'fouls', label: 'Fouls', scope: 'player', visibility: 'private' }] };
const log = [{ text: '2', period: 'Q1', clock: '1:00', ts: 50 }];
const selected = uid => ({ mode: 'selected', memberIds: [uid] });
const alias = uid => uid + '@example.invalid';
const team = {
    active: true, isPublic: true, ownerId: 'owner', ownerEmail: alias('legacy'), adminEmails: [alias('manager')],
    teamPermissions: { scorekeeping: selected('selected'), streaming: selected('stream'), videography: { mode: 'selected', memberIds: ['video', 'verified-video'] } }
};

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST).each(Object.entries(variants))('%s Standard writes', (_, rules) => {
    let env;
    const clients = new Map();
    function db(uid) {
        if (!clients.has(uid)) {
            const email = ['manager', 'legacy', 'verified-video', 'email-official', 'verified-official'].includes(uid) ? alias(uid) : uid === 'unverified' ? alias('manager') : null;
            clients.set(uid, (uid ? env.authenticatedContext(uid, { email, email_verified: !!email && uid !== 'unverified' })
                : env.unauthenticatedContext()).firestore());
        }
        return clients.get(uid);
    }
    const ref = (uid, path = gamePath) => doc(db(uid), path);
    const read = async (path = gamePath, uid = 'global') => (await getDocFromServer(ref(uid, path))).data();
    const rows = async (name, uid = 'owner') => Object.fromEntries(
        (await getDocsFromServer(collection(ref(uid), name))).docs.map(row => [row.id, row.data()]));
    const state = () => Promise.all(paths.flatMap(path => [read(path), read(path + '/events/e1')]));
    const seed = (data, path = gamePath) => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), path), data));
    async function reject(uid, patch) {
        const before = await state();
        const batch = writeBatch(db(uid));
        batch.update(ref(uid), { ...patch, homeScore: 21 });
        batch.set(ref(uid, gamePath + '/events/e1'), events[1]);
        await denied(batch.commit());
        expect(await state()).toEqual(before);
    }
    beforeAll(async () => {
        expect(process.env.FIRESTORE_EMULATOR_HOST).toMatch(/^(localhost|127\.0\.0\.1):\d+$/);
        env = await initializeTestEnvironment({ projectId: 'demo-allplays', firestore: { rules } });
    }, 60000);
    afterAll(async () => { await env?.cleanup(); });
    beforeEach(async () => {
        await env.clearFirestore();
        await env.withSecurityRulesDisabled(async ctx => {
            const store = ctx.firestore();
            const batch = writeBatch(store);
            const put = (path, data) => batch.set(doc(store, path), data);
            for (const uid of ['selected', 'confirmed', 'global', 'video', 'official', 'verified-video', 'email-official', 'verified-official', 'stream', 'unverified', 'other',
                'new', 'parent', 'second', 'player', 'helper', 'assistant', 'volunteer']) {
                put('users/' + uid, { isAdmin: uid === 'global', role: uid, parentTeamIds: ['parent', 'second'].includes(uid) ? ['t1'] : [], premium: uid === 'new' });
            }
            put('teams/t1', team);
            put('teams/t2', { ownerId: 'other', isPublic: true, active: true });
            put('teams/t1/players/p1', { parentUserIds: ['parent', 'second'], userId: 'player' });
            put(configPath, config);
            paths.forEach((path, i) => {
                put(path, { ...initial, awayScore: i });
                put(path + '/events/e1', events[i]);
            });
            await batch.commit();
        });
    }, 30000);

    it('keeps creates untagged and preserves server identity across merges, replacement and recreation', async () => {
        const target = ref('owner');
        await seed({ instanceId: 'i1' }, child);
        for (const patch of [{ standardInstanceId: 'i2' }, { standardInstanceId: deleteField() },
            { 'standardInstanceId.id': 'i1' }, { standardInstanceId: null }]) await denied(updateDoc(target, patch));
        await denied(setDoc(target, { ...game, ...score }));
        await setDoc(target, { ...initial, summary: 'edit' });
        expect(await read()).toEqual({ ...initial, summary: 'edit' });
        await deleteDoc(target);
        for (const patch of [{ standardInstanceId: 'i1' }, { standardInstanceId: null },
            { finishManifest: receipt }, { finishManifest: null }]) await denied(setDoc(target, patch));
        for (const flags of [{}, scheduled, completed]) {
            await setDoc(target, { ...score, ...flags });
            await updateDoc(target, { summary: 'edit' });
            expect(await read()).toEqual({ ...score, ...flags, summary: 'edit' });
            await denied(setDoc(target, { standardInstanceId: 'i2' }, { merge: true }));
            await denied(updateDoc(target, { standardInstanceId: 'i1' }));
            await denied(getDocFromServer(ref('owner', child)));
            await deleteDoc(target);
        }
        await setDoc(target, score);
        await seed({ ...initial, standardInstanceId: 'i2' });
        await denied(getDocFromServer(ref('owner', child)));
        await reject('owner', finish('owner'));
    }, 30000);

    it('keeps staff singleton closed, private totals scoped, and signed-out game links readable', async () => {
        const privatePath = gamePath + '/privatePlayerStats/p1';
        await seed({ stats: { fouls: 1 } }, privatePath);
        await seed({ ...game, isPublic: true }, paths[1]);
        await denied(read(paths[1], null));
        expect(await read(paths[1] + '/events/e1', null)).toEqual(events[1]);
        for (const epoch of [{}, reset]) {
            await seed({ ...initial, ...epoch });
            await denied(read(gamePath, null));
            expect(await read(gamePath + '/events/e1', null)).toEqual(events[0]);
            const publicGame = serializePublicGame({ date: new Date(1000), ...tagged, ...epoch, trackerStaff: { opponents: ['private'] } });
            expect(publicGame).toEqual(serializePublicGame({ date: new Date(1000), ...game, ...score, ...completed, ...prior, ...epoch }));
            expect(publicGame.teamScore).toBe(score.homeScore);
            for (const data of [null, {}, { instanceId: 'retired' }, { instanceId: 'i1', resetEpoch: getLiveStatsEpoch(epoch) }]) {
                if (data) await seed(data, child);
                else await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), child)));
                for (const uid of ['owner', 'global', 'selected', 'parent', 'new', null]) {
                    const target = ref(uid, child);
                    await denied(getDocFromServer(target));
                    await denied(getDocsFromServer(target.parent));
                    await denied(setDoc(target, { instanceId: 'i1' }));
                    await denied(updateDoc(target, { entries: [] }));
                    await denied(deleteDoc(target));
                }
                await env.withSecurityRulesDisabled(async ctx =>
                    expect((await getDocFromServer(doc(ctx.firestore(), child))).data()).toEqual(data ?? undefined));
            }
        }
        for (const uid of ['owner', 'global', 'selected']) expect((await read(privatePath, uid)).stats.fouls).toBe(1);
        for (const uid of ['parent', 'new', null]) await denied(read(privatePath, uid));
    }, 60000);

    it.each(['owner', 'selected', 'manager', 'legacy', 'global', 'confirmed'])(
        'supports %s first Finish, either repair order and exact retry', async uid => {
            if (uid === 'legacy') await seed({ ...team, ownerId: '' }, 'teams/t1');
            if (uid === 'confirmed') {
                await seed({ ...team, teamPermissions: { scorekeeping: { mode: 'all_confirmed' } } }, 'teams/t1');
                await seed({ status: 'attending' }, gamePath + '/rsvps/confirmed');
                await denied(updateDoc(ref(uid, paths[1]), finish(uid)));
            }
            for (const [flags, next] of [[{}, { status: 'completed' }], [scheduled, { liveStatus: 'completed' }],
                [{ status: 'live', liveStatus: 'live' }, completed]]) {
                for (const manifest of [{}, { finishManifest: receipt }]) {
                    const start = { ...game, standardInstanceId: 'i1', ...prior, ...flags };
                    await seed(start);
                    await updateDoc(ref(uid), { ...next, ...attribution(uid), ...manifest });
                    const saved = await read();
                    expect(saved).toEqual({ ...start, ...next, ...manifest, completedBy: uid, completedAt: expect.any(Timestamp) });
                    expect(saved.completedAt.toMillis()).toBeGreaterThan(10);
                    await updateDoc(ref(uid), { ...next, ...manifest });
                    expect(await read()).toEqual(saved);
                    await updateDoc(ref(uid), completed);
                    expect(await read()).toEqual({ ...saved, ...completed });
                    await reject(uid, finish(uid, { finishManifest: { ...receipt, id: 'next' } }));
                }
            }
        }, 60000);

    it.each(['owner', 'selected'])('requires exact fields, types, attribution and raw epoch for %s', async uid => {
        const invalid = [{ id: '' }, { id: 'x'.repeat(65) }, { id: 'a/b' }, { extra: 1 }, { count: 1.5 },
            { count: -1 }, { count: 1000000 }, { count: '0' }, { instanceId: '' }, { instanceId: 'i2' },
            { resetId: '' }, { resetId: 0 }, { resetAt: '1' }, { resetAt: 0 }];
        for (const change of invalid) await reject(uid, finish(uid, { finishManifest: { ...receipt, ...change } }));
        for (const key of Object.keys(receipt)) {
            const incomplete = { ...receipt };
            delete incomplete[key];
            await reject(uid, finish(uid, { finishManifest: incomplete }));
        }
        await reject(uid, { finishManifest: receipt });
        for (const patch of [{ status: 'scheduled' }, { liveStatus: deleteField() },
            { liveStatus: 'deleted' }, { completedBy: 'other' }, { completedAt: Timestamp.fromMillis(9) },
            { completedByName: '' }, { completedByName: 'X'.repeat(121) }, { completedByName: 1 }, { finishManifest: null },
            { liveResetAt: serverTimestamp() }]) await reject(uid, finish(uid, patch));
        for (const [resetId, resetAt] of [[null, null], ['   ', 1234], [' old ', Timestamp.fromMillis(1234)], ['id', null]]) {
            const manifest = { ...receipt, resetId, resetAt, id: resetId ? 'X'.repeat(64) : '_', count: resetId ? 999999 : 0 };
            const start = { ...initial, liveResetEventId: resetId, liveResetAt: resetAt };
            await seed(start);
            if (resetAt) await reject(uid, finish(uid, { finishManifest: { ...manifest,
                resetAt: typeof resetAt === 'number' ? Timestamp.fromMillis(resetAt) : 1234 } }));
            const name = 'X'.repeat(resetId ? 120 : 1);
            await updateDoc(ref(uid), finish(uid, { finishManifest: manifest, completedByName: name }));
            expect(await read()).toEqual({ ...start, status: 'completed', completedBy: uid, completedByName: name,
                completedAt: expect.any(Timestamp), finishManifest: manifest });
        }
        for (const patch of [{ finishManifest: null }, { 'finishManifest.count': 1 }, { status: 'scheduled' },
            { status: deleteField() }, { liveStatus: 'completed', status: 'live' }, { finishManifest: deleteField() },
            { completedAt: serverTimestamp() }, { completedBy: 'other' }, { completedByName: deleteField() }]) await reject(uid, patch);
        const before = await state();
        const batch = writeBatch(db(uid));
        batch.update(ref(uid), { homeScore: 21 });
        batch.set(ref(uid, gamePath + '/events/e1'), events[1]);
        await batch.commit();
        expect(await state()).toEqual([{ ...before[0], homeScore: 21 }, events[1], ...before.slice(2)]);
    }, 60000);

    it('checks current scoring permission independently from duty, profile and team membership', async () => {
        await seed({ ...initial, officiatingAuthorizedUserIds: ['official'] });
        const before = await state();
        for (const uid of ['parent', 'second', 'player', 'new', 'other', 'helper', 'assistant', 'volunteer',
            'official', 'video', 'stream', 'unverified', null]) {
            await denied(updateDoc(ref(uid), finish(uid || 'new')));
        }
        expect(await state()).toEqual(before);
        await seed({ ...team, teamPermissions: { scorekeeping: { mode: 'all_confirmed' } } }, 'teams/t1');
        await denied(updateDoc(ref('selected'), finish('selected')));
        for (const response of ['invited', 'declined', 'maybe', 'going']) {
            await seed({ response }, gamePath + '/rsvps/confirmed');
            const request = updateDoc(ref('confirmed'), finish('confirmed'));
            if (response !== 'going') await denied(request);
            else await request;
        }
        expect(await read()).toMatchObject({ completedBy: 'confirmed', finishManifest: receipt });
        await seed({ response: 'declined' }, gamePath + '/rsvps/confirmed');
        await denied(updateDoc(ref('confirmed'), completed));
    }, 30000);

    it('permits only a fresh manager reset to remove or retire a receipt', async () => {
        const clear = { ...reset, finishManifest: deleteField() };
        const old = { ...tagged, liveResetAt: 10, liveResetEventId: ' old ',
            finishManifest: { ...receipt, resetId: ' old ', resetAt: 10 } };
        for (const start of [old, { ...old, liveResetEventId: 'current' }]) {
            await seed(start);
            await denied(updateDoc(ref('selected'), clear));
            for (const id of [null, '', 'x'.repeat(129), ' old ', 'old', ' new ', 'a/b', start.liveResetEventId]) {
                await reject('owner', { ...clear, liveResetEventId: id });
            }
            for (const patch of [{ liveResetAt: Timestamp.fromMillis(10) }, { ...clear, liveResetAt: 10 },
                { ...clear, liveResetAt: 0 }, { ...clear, liveResetAt: '1' }, { ...clear, liveResetAt: Timestamp.fromMillis(11) },
                { ...clear, liveStatus: null }, { ...clear, liveStatus: deleteField() }, { ...clear, status: deleteField() },
                { ...clear, completedBy: 'owner' }, { ...clear, finishManifest: null }, { ...reset, 'finishManifest.count': 1 },
                { ...reset, finishManifest: receipt }]) await reject('owner', patch);
            for (const flags of [scheduled, { status: 'completed', liveStatus: 'scheduled' }]) {
                for (const peer of [deleteField(), null, 'completed']) {
                    await seed(start);
                    await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), gamePath), { liveStatus: peer }));
                    const id = flags === scheduled ? 'r' : 'x'.repeat(128);
                    await updateDoc(ref('owner'), { ...clear, ...flags, liveResetEventId: id });
                    expect(await read()).toEqual({ ...initial, ...prior, ...reset, ...flags, liveResetEventId: id });
                }
            }
        }
    }, 60000);

    it('distinguishes stale receipts, equivalent epochs and subsequent Finish', async () => {
        const next = { ...receipt, id: 'run-2', resetId: 'r2', resetAt: 5 };
        for (const old of [{ ...receipt, resetId: ' r2 ' }, { ...receipt, instanceId: 'different' },
            { ...receipt, count: -1 }, { ...receipt, extra: true }, null]) {
            await seed({ ...tagged, ...reset, finishManifest: old });
            await reject('owner', finish('owner', { finishManifest: next }));
        }
        const timeOnly = { ...initial, liveResetAt: 5, finishManifest: { ...receipt, resetAt: Timestamp.fromMillis(5) } };
        expect(getLiveStatsEpoch(timeOnly)).toBe(getLiveStatsEpoch({ liveResetAt: timeOnly.finishManifest.resetAt }));
        await seed(timeOnly);
        await reject('owner', finish('owner', { finishManifest: { ...next, resetId: null } }));
        for (const uid of ['owner', 'selected']) {
            await seed(tagged);
            await updateDoc(ref('owner'), reset);
            await updateDoc(ref('owner'), { ...reset, liveResetAt: serverTimestamp() });
            const saved = await read();
            expect(saved).toEqual({ ...tagged, ...reset, liveResetAt: expect.any(Timestamp) });
            const manifest = { ...next, resetAt: saved.liveResetAt };
            await reject(uid, finish(uid, { finishManifest: { ...manifest, id: receipt.id } }));
            await updateDoc(ref(uid), finish(uid, { finishManifest: manifest }));
            expect(await read()).toEqual({ ...saved, status: 'completed', completedAt: expect.any(Timestamp),
                completedBy: uid, finishManifest: manifest });
            await reject('owner', { ...reset, liveResetAt: serverTimestamp() });
            await seed({ ...tagged, ...reset, status: 'completed' });
            await reject(uid, finish(uid, { ...completed, finishManifest: next }));
            await updateDoc(ref(uid), completed);
            expect(await read()).toEqual({ ...tagged, ...reset, ...completed });
        }
    }, 60000);

    const standard = (uid, expectedEpoch, extra = {}) => ({
        db: db(uid), doc, collection, runTransaction, getDocs: getDocsFromServer, serverTimestamp, ...scope, expectedEpoch,
        currentUserUid: uid, players: roster, playerStatsByPlayerId: { p1: { pts: 7 } }, columns: config.columns,
        finalHome: 7, finalAway: 1, summary: '', gameLog: log, ...extra
    });
    it.each([false, true])('preserves Standard and Beta reset, event, totals and Finish (time: %s)', async includeTimeMs => {
        for (const start of [initial, { ...tagged, liveStatus: 'scheduled' }]) {
            await seed(start);
            const resetEventId = includeTimeMs ? 'beta' : 'standard';
            const id = start === initial ? 'r2' : resetEventId;
            await resetStandardTrackerData(standard('owner', '', { resetEventId: id, resetAt: 5 }));
            expect(await read()).toMatchObject({ ...reset, liveResetEventId: id, homeScore: 0 });
            expect(await rows('events')).toEqual({});
            await commitStandardTrackerFinishData(standard('selected', 'id:' + id, { includeTimeMs }));
            const saved = await read();
            expect(saved).toMatchObject({ status: 'completed', liveStatus: 'scheduled', homeScore: 7,
                completedBy: 'selected', completedAt: expect.any(Timestamp) });
            expect(saved.finishManifest).toEqual(start.finishManifest);
            expect(Object.keys(await rows('events'))).toEqual(['finish-log-000001']);
            expect((await rows('events'))['finish-log-000001']).toMatchObject({ liveStatsEpoch: 'id:' + id, text: '2' });
            expect(readLiveStats((await rows('aggregatedStats')).p1, saved)).toMatchObject({ pts: 7 });
        }
    }, 30000);

    const live = (uid, expectedEpoch) => ({ db: db(uid), runTransaction, gameRef: ref(uid), expectedEpoch });
    it('preserves track-live football and normal reset plus separate epoch writes', async () => {
        for (const sport of ['basketball', 'football']) {
            const currentGame = { ...tagged, sport };
            await seed(currentGame);
            const patch = id => buildTrackLiveResetUpdate({ currentGame, currentConfig: { sport }, liveResetEventId: id,
                liveResetAt: serverTimestamp() });
            await denied(updateDoc(ref('owner'), patch('')));
            await updateDoc(ref('owner'), patch('r2'));
            const saved = await read();
            expect(saved).toMatchObject({ ...prior, finishManifest: receipt, status: 'completed', liveStatus: 'scheduled' });
            const options = live('owner', 'id:r2');
            await persistLiveEpochWrites({ ...options, writes: [{ kind: 'set', ref: ref('owner', gamePath + '/events/e1'), data: events[1] }] });
            const gameUpdate = { ...score, scoreOrientation: 'team-opponent', status: 'completed', opponentStats: {},
                ...(sport === 'football' ? { liveFootballState: saved.liveFootballState } : {}) };
            await persistLiveEpochWrites({ ...options, writes: [{ kind: 'update', ref: ref('owner'), data: gameUpdate }] });
            expect(await read()).toEqual({ ...saved, ...gameUpdate });
            expect((await rows('events')).e1).toMatchObject({ ...events[1], liveStatsEpoch: 'id:r2' });
            await seed(initial);
            await updateDoc(ref('owner'), patch(''));
            expect((await read()).liveResetAt).toBeInstanceOf(Timestamp);
        }
    }, 30000);

    function startOver(extra = {}) {
        return resetLiveTrackerData({ ...live('owner', ''), resetEventId: 'r2', resetAt: serverTimestamp(),
            gamePatch: { ...scheduled, homeScore: 0, awayScore: 0, summary: '', opponentStats: {}, liveHasData: false },
            collectionRefs: [collection(ref('owner'), 'events')], getDocs: getDocsFromServer, ...extra });
    }
    function saveLive(plan) {
        const options = live('owner', 'id:r2');
        return commitFinishPlan({ db: options.db, currentTeamId: scope.teamId, currentGameId: scope.gameId,
            createBatch: writeBatch, createCollectionRef: collection, createDocRef: doc, finishPlan: plan,
            persistFinishWrites: (writes, expectedEpoch) => persistLiveEpochWrites({ ...options, expectedEpoch, writes }),
            persistStats: (write, expectedEpoch) => persistLiveAggregateSnapshot({ ...options, expectedEpoch,
                statsRef: doc(options.gameRef, 'aggregatedStats', write.playerId), payload: write.data,
                privateRef: doc(options.gameRef, 'privatePlayerStats', write.playerId), privatePayload: write.privateData }) });
    }
    it('keeps Live start-over, Finish and pending finalization replay compatible', async () => {
        for (const start of [initial, tagged]) {
            await seed(start);
            await startOver({ resetEventId: start === initial ? 'r2' : 'r3' });
            const plan = buildFinishCompletionPlan({ ...scope, requestedHome: 7, requestedAway: 0, log,
                statsEpoch: getLiveStatsEpoch(await read()), currentUserUid: 'owner', columns: config.columns, roster, statsByPlayerId: { p1: { pts: 7 } } });
            await saveLive(plan);
            const saved = await read();
            expect(saved).toMatchObject({ ...completed, homeScore: 7 });
            expect(saved.finishManifest).toEqual(start.finishManifest);
            await saveLive(JSON.parse(JSON.stringify(plan)));
            expect(await read()).toEqual(saved);
            expect(Object.keys(await rows('events'))).toEqual(['finish-log-000001']);
            expect(readLiveStats((await rows('aggregatedStats')).p1, saved)).toMatchObject({ pts: 7 });
        }
    }, 30000);

    // Only replace bootstrap. Both adapter layers use the same emulator client.
    async function bind(uid, load) {
        const firebase = () => ({ ...sdk, db: db(uid), auth: { currentUser: { uid } }, storage: {}, functions: {},
            httpsCallable: () => { throw new Error('Unexpected callable'); },
            ref: () => {}, uploadBytes: () => {}, getDownloadURL: () => {}, deleteObject: () => {} });
        vi.resetModules();
        vi.doMock('../../js/firebase.js?v=4433200', firebase);
        vi.doMock('../../js/firebase.js', firebase);
        vi.doMock('../../js/firebase-images.js?v=18', () => ({
            imageStorage: {}, ensureImageAuth: () => {}, requireImageAuth: () => {}
        }));
        try {
            return await load();
        } finally {
            vi.doUnmock('../../js/firebase.js?v=4433200');
            vi.doUnmock('../../js/firebase.js');
            vi.doUnmock('../../js/firebase-images.js?v=18');
            vi.resetModules();
        }
    }

    async function replaceStats(surface) {
        const homeRows = [{ mappedPlayerId: 'p1', include: true, totalPoints: 7, fouls: 2 }];
        if (surface === 'app') {
            const { applyTrackStatsheetImportForApp } = await bind('owner', () =>
                import('../../apps/app/src/lib/statsheetImportService'));
            return applyTrackStatsheetImportForApp({ ...scope, homeRows, visitorRows: [], roster, columns: config.columns,
                homeScore: 7, awayScore: 1, replaceExisting: true, file: null });
        }
        // Exercise the page's actual order (delete first, then set, unlike the app).
        const html = readFileSync(new URL('../../track-statsheet.html', import.meta.url), 'utf8');
        const block = html.slice(html.indexOf('const applyPlan = buildTrackStatsheetApplyPlan('),
            html.indexOf('const commitTimeout ='));
        const [eventsSnap, statsSnap, privateStatsSnap] = await Promise.all(['events', 'aggregatedStats', 'privatePlayerStats']
            .map(name => getDocsFromServer(collection(ref('owner'), name))));
        const inputs = { db: db('owner'), doc, runTransaction, buildTrackStatsheetApplyPlan, createLiveStatsReplacementBatch,
            validation: validateTrackStatsheetApplyRows(homeRows), includedVisitor: [], roster, currentConfig: config,
            homeScore: 7, visitorScore: 1, statSheetUrl: null, replacementCleanupWriteCount: eventsSnap.size + statsSnap.size + privateStatsSnap.size,
            FIRESTORE_BATCH_WRITE_LIMIT: 500, currentTeamId: scope.teamId, currentGameId: scope.gameId, currentGame: await read(),
            getLiveStatsEpoch, hasExistingTrackedData: true, applyStatus: {}, eventsSnap, statsSnap, privateStatsSnap };
        return Function(...Object.keys(inputs), block + '\nreturn commitPromise;')(...Object.values(inputs));
    }

    it.each(['web', 'app', 'same epoch'])('guards held Live cleanup against %s replacement', async surface => {
        await seed(tagged);
        const siblings = (await state()).slice(2);
        const captured = Promise.withResolvers();
        const release = Promise.withResolvers();
        const cleanup = startOver({ getDocs: async target => {
            const snapshot = await getDocsFromServer(target);
            captured.resolve();
            await release.promise;
            return snapshot;
        } });
        const outcome = surface === 'same epoch' ? denied(cleanup) : expect(cleanup).rejects.toThrow(/reset changed/);
        await Promise.race([captured.promise, outcome]);
        const afterReset = await read();
        expect(afterReset).toMatchObject({ ...scheduled, liveResetEventId: 'r2', finishManifest: receipt, ...prior });
        try {
            if (surface === 'same epoch') {
                const target = ref('selected', gamePath + '/events/e1');
                await persistLiveEpochWrites({ ...live('selected', 'id:r2'), writes: [{ kind: 'set', ref: target, data: events[1] }] });
                await updateDoc(ref('selected'), finish('selected', { ...completed, finishManifest: {
                    ...receipt, id: 'new', resetId: 'r2', resetAt: afterReset.liveResetAt, count: 1
                } }));
            } else {
                await replaceStats(surface);
            }
        } finally {
            release.resolve();
        }
        await outcome;
        const winner = await read();
        if (surface === 'same epoch') {
            expect(winner).toMatchObject({ ...completed, completedBy: 'selected', finishManifest: { id: 'new' } });
            expect(await rows('events')).toEqual({ e1: { ...events[1], liveStatsVersion: 1, liveStatsEpoch: 'id:r2' } });
        } else {
            expect(winner).toMatchObject({ ...prior, finishManifest: receipt, status: 'completed', liveStatus: 'scheduled', homeScore: 7 });
            expect(getLiveStatsEpoch(winner)).not.toBe('id:r2');
            expect(await rows('events')).toEqual({});
            for (const [name, stats] of [['aggregatedStats', { pts: 7 }], ['privatePlayerStats', { fouls: 2 }]]) {
                const totals = await rows(name);
                expect(Object.keys(totals)).toEqual(['p1']);
                expect(totals.p1.liveStatsEpoch).toBe(getLiveStatsEpoch(winner));
                expect(readLiveStats(totals.p1, winner)).toEqual(stats);
            }
        }
        await expect(commitStandardTrackerFinishData(standard('selected', ''))).rejects.toThrow(/reset changed/);
        expect(await read()).toEqual(winner);
        expect((await state()).slice(2)).toEqual(siblings);
    }, 60000);

    it.each(['details', 'final'])('re-evaluates held %s transactions across newer commits and revocation', async phase => {
        const uid = 'selected';
        for (const action of ['compete', 'reset', 'revoke']) {
            await seed(initial);
            const captured = Promise.withResolvers();
            const release = Promise.withResolvers();
            const hold = (store, fn) => runTransaction(store, async tx => {
                const result = await fn(tx);
                captured.resolve();
                await release.promise;
                return result;
            });
            const pending = persistLiveEpochWrites({ ...live(uid, ''), runTransaction: hold,
                finishContext: { phase, uid, gamePath, getCurrentUid: () => uid, getActiveGamePath: () => gamePath,
                    resultPatch: { ...score, homeScore: 17 }, Timestamp, serverTimestamp, replay: false },
                writes: phase === 'final' ? [{ kind: 'update', ref: ref(uid) }] :
                    [{ kind: 'set', ref: ref(uid, gamePath + '/events/e1'), data: events[1] }] });
            await Promise.race([captured.promise, pending]);
            let winner;
            try {
                if (action === 'revoke') await seed({ ...team, teamPermissions: {} }, 'teams/t1');
                else if (action === 'reset') await updateDoc(ref('owner'), reset);
                else await updateDoc(ref('owner'), finish('owner'));
                winner = await state();
            } finally {
                release.resolve();
            }
            // A competing final changes the game itself; the server checks
            // that update against the protected winner before attempting a retry.
            if (action === 'revoke' || (action === 'compete' && phase === 'final')) await denied(pending);
            else expect(await pending).toMatchObject(action === 'reset' ? { outcome: 'refused', cause: 'reset-changed' } : { outcome: 'conflict' });
            expect(await state()).toEqual(winner);
        }
    }, 60000);

    it('keeps the newer result on reconnect and late delivery of both outcomes', async () => {
        const client = db('selected');
        const target = ref('selected');
        const delivered = Promise.withResolvers();
        const first = updateDoc(target, finish('selected')).then(() => delivered.promise);
        await sdk.waitForPendingWrites(client);
        expect(await read()).toMatchObject({ finishManifest: receipt, completedBy: 'selected' });
        await disableNetwork(client);
        const older = denied(updateDoc(target, finish('selected')));
        try {
            await updateDoc(ref('owner'), reset);
            await updateDoc(ref('owner'), finish('owner', { finishManifest: { ...receipt, resetId: 'r2', resetAt: 5, id: 'new' } }));
        } finally {
            delivered.resolve();
            await enableNetwork(client);
        }
        await Promise.all([older, first]);
        expect(await read()).toMatchObject({ completedBy: 'owner', finishManifest: { id: 'new' } });
    }, 30000);

    const editEpochs = [
        ['no previous reset', null],
        ['previous millisecond reset', 51],
        ['previous Timestamp reset', Timestamp.fromMillis(51)]
    ];

    async function seedExistingEdits(previousTime, taggedFinish) {
        const previous = previousTime == null ? {} : { liveResetEventId: 'previous', liveResetAt: previousTime };
        await seed({ ...initial, ...previous, officiatingAuthorizedUserIds: ['verified-official'],
            officiatingAuthorizedEmails: [alias('email-official')] });
        await updateDoc(ref('owner'), {
            ...completed, ...attribution('owner'), completedByName: 'Owner',
            ...(taggedFinish ? { finishManifest: { ...receipt, resetId: previous.liveResetEventId ?? null, resetAt: previousTime } } : {})
        });
        if (previousTime != null) await updateDoc(ref('owner'), reset);
        return read();
    }

    it.each(editEpochs)('preserves verified videographer edits with %s', async (_, previousTime) => {
        const uid = 'verified-video';
        for (const taggedFinish of [false, true]) {
            let before = await seedExistingEdits(previousTime, taggedFinish);
            for (const patch of [
                { highlightClips: [{ id: 'highlight-1' }] },
                { videoClips: [{ id: 'video-1' }] },
                { highlightClips: [], scoreUpdatedBy: uid, scoreUpdatedAt: serverTimestamp() }
            ]) {
                await updateDoc(ref(uid), patch);
                const saved = await read();
                expect(saved).toEqual({ ...before, ...patch,
                    ...(patch.scoreUpdatedAt ? { scoreUpdatedAt: expect.any(Timestamp) } : {}) });
                before = saved;
            }
        }
    }, 30000);

    it.each(editEpochs.slice(1))('preserves verified officials’ score and lifecycle edits with %s', async (_, previousTime) => {
        for (const uid of ['email-official', 'verified-official']) {
            for (const taggedFinish of [false, true]) {
                const before = await seedExistingEdits(previousTime, taggedFinish);
                await updateDoc(ref(uid), { homeScore: 9, awayScore: 3 });
                const scored = { ...before, homeScore: 9, awayScore: 3 };
                expect(await read()).toEqual(scored);
                await updateDoc(ref(uid), { ...completed, homeScore: 10, scoreUpdatedBy: uid, scoreUpdatedAt: serverTimestamp() });
                expect(await read()).toEqual({ ...scored, ...completed, homeScore: 10,
                    scoreUpdatedBy: uid, scoreUpdatedAt: expect.any(Timestamp) });
            }
        }
    }, 30000);

    it('keeps official results, stale first Finish and tagged second flag on the original grant', async () => {
        const { submitOfficiatingAssignmentResult } = await bind('official', () => import(browserSpecifier('js/db.js', '../../')));
        for (const start of [initial, { ...tagged, ...reset }, { ...tagged, liveStatus: 'scheduled' }]) {
            await seed({ ...start, officiatingAuthorizedUserIds: ['official'],
                officiatingSlots: [{ id: 'slot', position: 'ref', status: 'accepted', officialUserId: 'official' }] });
            for (const patch of [finish('official'), { ...reset, liveResetEventId: 'next' }, { ...completed, completedBy: 'official' }]) {
                await denied(updateDoc(ref('official'), patch));
            }
            await submitOfficiatingAssignmentResult('t1', 'g1', 'slot', { homeScore: 9, awayScore: 3 }, { uid: 'official' });
            const result = await read();
            expect(result).toMatchObject({ ...completed, homeScore: 9, awayScore: 3, scoreUpdatedBy: 'official',
                officiatingSlots: [{ submittedResult: { homeScore: 9 } }] });
            for (const key of ['finishManifest', 'completedBy', 'completedAt', 'completedByName', 'standardInstanceId']) {
                expect(result[key]).toEqual(start[key]);
            }
        }
    }, 30000);

    it('keeps shared React/native record, score and Undo transactions on their existing adapter', async () => {
        const { createDefaultStatTrackingService } = await bind('owner', () => import('../../apps/app/src/lib/statTrackingService'));
        const { stripTypeScriptTypes } = await import('node:module');
        const service = readFileSync(new URL('../../apps/app/src/lib/scheduleService.ts', import.meta.url), 'utf8');
        const methods = ['compactString', 'normalizeGameScoreValue', 'adjustGameScore'].map(name => {
            const start = service.indexOf((name === 'adjustGameScore' ? 'async ' : '') + 'function ' + name + '(');
            return service.slice(start, service.indexOf('\n}', start) + 2);
        });
        const adjustGameScore = Function('db', 'doc', 'runTransaction', 'invalidateParentScheduleCaches', 'isNativeRuntime',
            stripTypeScriptTypes(methods.join('\n')) + '\nreturn adjustGameScore;')(db('owner'), doc, runTransaction, () => {}, () => false);
        const user = { uid: 'owner' };
        for (const start of [initial, { ...tagged, ...reset }]) {
            await seed(start);
            const tracker = createDefaultStatTrackingService({ statConfig: config, initialScore: score, adjustGameScore });
            await tracker.recordEvent('t1', 'g1', { text: '2', undoData: { type: 'stat', playerId: 'p1', statKey: 'pts', value: 2 } }, user);
            const saved = await read();
            expect(saved).toMatchObject({ ...start, homeScore: 4 });
            expect(readLiveStats((await rows('aggregatedStats')).p1, saved)).toEqual({ pts: 2 });
            expect(Object.keys(await rows('events'))).toHaveLength(2);
            await tracker.undoLastEvent('t1', 'g1', user);
            expect(await read()).toMatchObject(start);
            expect(await rows('events')).toEqual({ e1: events[0] });
            expect(readLiveStats((await rows('aggregatedStats')).p1, start)).toEqual({ pts: 0 });
        }
    }, 30000);

    it('preserves scoped child permissions and independent video, stream, broadcast and replay paths', async () => {
        for (const name of ['teamStats', 'events', 'aggregatedStats', 'privatePlayerStats', 'liveEvents']) {
            const target = ref('selected', gamePath + '/' + name + '/row');
            await setDoc(target, { createdBy: 'selected' });
            if (name === 'liveEvents') {
                await denied(updateDoc(target, { value: 2 }));
                await denied(deleteDoc(ref('owner', target.path)));
                await denied(getDocsFromServer(query(target.parent, limit(21))));
                expect((await getDocsFromServer(query(target.parent, limit(20)))).size).toBe(1);
            } else if (name === 'privatePlayerStats') await deleteDoc(target);
            else {
                await denied(deleteDoc(target));
                await deleteDoc(ref('owner', target.path));
            }
        }
        for (const uid of ['stream', 'owner']) {
            const now = serverTimestamp();
            const patch = { broadcastSession: { id: 's1', name: 's1', status: 'checking_permissions',
                provider: { type: 'managed_setup', name: 'managed' }, permissions: { camera: false, microphone: false },
                updatedAt: now, createdAt: now, updatedBy: uid }, updatedAt: now };
            await denied(updateDoc(ref(uid), { ...patch, finishManifest: receipt }));
            await updateDoc(ref(uid), patch);
        }
        await updateDoc(ref('video'), { videoClips: [] });
        await updateDoc(ref('owner'), finish('owner'));
        await updateDoc(ref('video'), { replayVideoFallbackDisabled: true });
        expect(await read()).toMatchObject({ finishManifest: receipt, videoClips: [], replayVideoFallbackDisabled: true });
        for (const fence of [{ trackingEngine: 'diamond-v2' }, { badgeScoreControl: true }]) {
            await seed({ ...initial, ...fence });
            for (const uid of ['selected', 'owner']) {
                await denied(updateDoc(ref(uid), finish(uid)));
                await denied(setDoc(ref(uid, gamePath + '/events/e2'), events[1]));
            }
            await updateDoc(ref('owner'), { location: 'court' });
        }
    }, 30000);

    it('pairs marker, nested merge and full replacement controls with unchanged siblings', async () => {
        const target = ref('owner');
        const before = await state();
        for (const standardInstanceId of [null, '', 4, deleteField()]) {
            await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), gamePath), { standardInstanceId }));
            await reject('owner', finish('owner'));
            await reject('selected', finish('selected'));
        }
        await seed(tagged);
        const { finishManifest, ...withoutReceipt } = tagged;
        await denied(setDoc(target, withoutReceipt));
        await denied(setDoc(target, { finishManifest: { count: 2 } }, { merge: true }));
        await denied(setDoc(target, { ...tagged, standardInstanceId: 'new' }));
        await denied(setDoc(target, { ...tagged, finishManifest: { ...finishManifest, id: 'new' } }));
        await denied(updateDoc(target, { 'finishManifest.resetId': deleteField() }));
        expect(await read()).toEqual(tagged);
        await setDoc(target, { ...tagged, location: 'court' });
        await setDoc(target, { finishManifest, summary: 'summary' }, { merge: true });
        expect(await state()).toEqual([{ ...tagged, location: 'court', summary: 'summary' }, ...before.slice(1)]);
    }, 30000);

    it.each(['confirmed', 'manager', 'global', 'selected', 'dual', 'padded'])('checks both epochs with verified email for %s', async actor => {
        const client = env.authenticatedContext(actor, { email: alias(actor), email_verified: true }).firestore();
        if (actor === 'dual') await seed({ isAdmin: true }, 'users/dual');
        if (actor === 'dual' || actor === 'padded') {
            await seed({ ...team, adminEmails: [' ' + alias('padded') + ' '],
                teamPermissions: { scorekeeping: selected(actor) } }, 'teams/t1');
        }
        if (actor === 'confirmed') {
            await seed({ ...team, teamPermissions: { scorekeeping: { mode: 'all_confirmed' } } }, 'teams/t1');
            await seed({ response: 'going' }, gamePath + '/rsvps/confirmed');
        }
        const target = doc(client, gamePath);
        const time = Timestamp.fromMillis(1234);
        const manifest = { ...receipt, resetId: 'old', resetAt: time };
        await seed({ ...initial, liveResetAt: time, liveResetEventId: 'old' });
        await updateDoc(target, finish(actor, { ...completed, finishManifest: manifest, completedByName: 'A' }));
        expect((await read()).completedByName).toBe('A');
        await updateDoc(ref('owner'), reset);
        const next = { ...manifest, id: 'next', resetAt: 5, resetId: 'r2' };
        await updateDoc(target, finish(actor, { ...completed, completedByName: 'B', scoreUpdatedBy: actor, finishManifest: next }));
        expect(await read()).toMatchObject({ ...completed, completedBy: actor, completedByName: 'B', finishManifest: next });
    }, 30000);

    async function resetFinishFixture(legacy, time, permissions, adminEmails = team.adminEmails) {
        const owner = legacy ? 'legacy' : 'owner';
        await seed({ ...team, ...(legacy ? { ownerId: '', ownerEmailLower: alias(owner) } : {}),
            adminEmails, teamPermissions: { ...team.teamPermissions, scorekeeping: permissions } }, 'teams/t1');
        await seed({ ...initial, liveResetAt: time, liveResetEventId: 'r1' });
        await updateDoc(ref(owner), finish(owner, { ...completed,
            finishManifest: { ...receipt, resetAt: time, resetId: 'r1' } }));
        await updateDoc(ref(owner), reset);
        const saved = await read();
        expect(saved).toMatchObject(reset);
        return saved;
    }

    it('preserves independent edits with and without a concurrent scoring assignment', async () => {
        for (const uid of ['verified-video', 'verified-official', 'email-official']) {
            await seed({ response: 'going' }, gamePath + '/rsvps/' + uid);
            const meta = { scoreUpdatedBy: uid, scoreUpdatedAt: serverTimestamp() };
            const scores = { homeScore: 13, awayScore: 7 };
            const patches = uid === 'verified-video'
                ? [{ highlightClips: [{ id: '1' }] }, { videoClips: [{ id: '2' }], ...meta }]
                : [scores, { ...scores, ...meta }, { ...completed, ...scores }, { ...completed, ...scores, ...meta }];
            for (const legacy of [true, false]) for (const time of [51, Timestamp.fromMillis(51)]) {
                for (const permission of [selected('other'), selected(uid), { mode: 'all_confirmed' }]) {
                    const base = await resetFinishFixture(legacy, time, permission);
                    for (const retained of [false, true]) {
                        const before = { ...base, officiatingAuthorizedUserIds: ['verified-official'],
                            officiatingAuthorizedEmails: [alias('email-official')] };
                        if (!retained) delete before.finishManifest;
                        for (const patch of patches) {
                            await seed(before);
                            const label = JSON.stringify({ uid, legacy, time, permission, retained, fields: Object.keys(patch) });
                            await expect(updateDoc(ref(uid), patch), label).resolves.toBeUndefined();
                            expect(await read(), label).toEqual({ ...before, ...patch,
                                ...(patch.scoreUpdatedAt ? { scoreUpdatedAt: expect.any(Timestamp) } : {}) });
                        }
                    }
                }
            }
        }
    }, 180000);

    it('preserves the installed Live transaction across the Finish compatibility matrix', async () => {
        for (const legacy of [true, false]) for (const time of [51, Timestamp.fromMillis(51)]) {
            for (const actor of ['confirmed', 'selected']) {
                const client = env.authenticatedContext(actor, { email: alias(actor), email_verified: true }).firestore();
                const gameRef = doc(client, gamePath);
                const permission = actor === 'confirmed' ? { mode: 'all_confirmed' } : selected(actor);
                await seed({ response: 'going' }, gamePath + '/rsvps/confirmed');
                for (const mode of ['both', 'live-only', 'from-live', 'status-only']) {
                    const before = await resetFinishFixture(legacy, time, permission);
                    if (mode === 'from-live') await updateDoc(gameRef, { liveStatus: 'live' });
                    const plan = buildFinishCompletionPlan({ ...scope, requestedHome: 7, requestedAway: 1,
                        reportSummary: 'Final', log, statsEpoch: 'id:r2', currentUserUid: actor, columns: config.columns,
                        roster, statsByPlayerId: { p1: { pts: 7 } } });
                    const data = { ...plan.gameUpdate, ...attribution(actor) };
                    if (mode === 'live-only') delete data.status;
                    if (mode === 'status-only') delete data.liveStatus;
                    const submit = payload => persistLiveEpochWrites({ db: client, gameRef, runTransaction,
                        expectedEpoch: 'id:r2', writes: [{ kind: 'update', ref: gameRef, data: payload }] });
                    const label = JSON.stringify({ legacy, time, actor, mode });
                    await expect(submit(data), label).resolves.toBeUndefined();
                    const saved = await read();
                    expect(saved, label).toMatchObject({ ...scheduled, ...data, completedAt: expect.any(Timestamp),
                        finishManifest: before.finishManifest, liveResetAt: 5, liveResetEventId: 'r2' });
                    await submit({ ...data, completedAt: saved.completedAt });
                    expect(await read(), label).toEqual(saved);
                    const owner = legacy ? 'legacy' : 'owner';
                    await updateDoc(ref(owner), { ...reset, liveResetEventId: 'r3', liveResetAt: 6 });
                    const resetAgain = await read();
                    await expect(submit(data), label).rejects.toThrow('Tracking reset changed');
                    expect(await read(), label).toEqual(resetAgain);
                }
            }
        }
    }, 60000);

    it('preserves verified admin saves across the Finish compatibility matrix', async () => {
        for (const legacy of [true, false]) for (const time of [51, Timestamp.fromMillis(51)]) {
            for (const [email, stored] of [[alias('manager'), alias('manager')],
                [alias('manager'), ' ' + alias('manager') + ' '],
                [alias('Manager'), ' ' + alias('Manager') + ' ']]) {
                const client = env.authenticatedContext('manager', { email, email_verified: true }).firestore();
                await seed({ isAdmin: false }, 'users/manager');
                for (const flags of [{ status: 'completed' }, { liveStatus: 'completed' }, completed,
                    { ...completed, completedByName: 'Manager', scoreUpdatedBy: 'manager' }]) {
                    const before = await resetFinishFixture(legacy, time, selected('manager'), [stored]);
                    const manifest = { ...before.finishManifest, id: 'run-2', resetId: 'r2', resetAt: 5 };
                    const patch = { ...flags, ...attribution('manager'), homeScore: 7, awayScore: 1, finishManifest: manifest };
                    const label = JSON.stringify({ legacy, time, email, stored, flags });
                    await updateDoc(doc(client, gamePath), patch).catch(cause => { throw new Error(label, { cause }); });
                    expect(await read(), label).toMatchObject({ ...reset, ...patch, completedAt: expect.any(Timestamp) });
                }
            }
        }
    }, 60000);

    it('preserves ordinary admin edits after reset independently of scoring assignment', async () => {
        await seed({ isAdmin: false }, 'users/manager');
        await seed({ response: 'going' }, gamePath + '/rsvps/manager');
        const meta = { homeScore: 17, scoreUpdatedAt: serverTimestamp(), scoreUpdatedBy: 'manager' };
        const cases = [
            [{}, { liveStatus: 'live' }],
            [{ liveHasData: true, liveStartedAt: Timestamp.fromMillis(10) }, { liveStatus: 'live' }],
            [{}, { liveStatus: 'live', liveHasData: true }],
            [{}, { liveStatus: 'live', ...meta }],
            [{ liveStatus: 'live' }, { liveStatus: 'scheduled' }],
            [{ status: 'live' }, { status: 'scheduled' }],
            [{ status: 'live', liveStatus: 'live' }, scheduled],
            [{}, { status: 'cancelled' }],
            [{}, { status: 'completed', homeScore: 17 }],
            [{}, { status: 'completed', ...meta }],
            [{}, { ...completed, homeScore: 17, awayScore: 1 }],
            [{}, { ...completed, ...meta }],
            [{}, { ...completed, ...meta, ...attribution('manager'), completedByName: 'Manager' }]
        ];
        const failures = [];
        for (const legacy of [true, false]) for (const time of [51, Timestamp.fromMillis(51)]) {
            for (const permission of [selected('selected'), selected('manager'), { mode: 'all_confirmed' }]) {
                for (const stored of [alias('manager'), ' ' + alias('manager') + ' ']) {
                    const before = await resetFinishFixture(legacy, time, permission, [stored]);
                    for (const [start, patch] of cases) {
                        await seed({ ...before, ...start });
                        const label = JSON.stringify({ legacy, time, permission, stored, start, patch: Object.keys(patch),
                            status: patch.status, liveStatus: patch.liveStatus });
                        try {
                            await updateDoc(ref('manager'), patch);
                        } catch (cause) {
                            failures.push(label + ': ' + cause.code);
                            continue;
                        }
                        const expected = { ...before, ...start, ...patch };
                        for (const field of ['completedAt', 'scoreUpdatedAt']) {
                            if (field in patch) expected[field] = expect.any(Timestamp);
                        }
                        expect(await read(), label).toEqual(expected);
                    }
                }
            }
        }
        expect(failures).toEqual([]);
    }, 180000);

    // The bounded first-Finish predicate specializes the delegated lifecycle.
    // Compare it with the deployed untagged path, including removal vs absence.
    it('matches legacy first-completion decisions across 225 lifecycle combinations', async () => {
        const flags = [undefined, null, 'scheduled', 'live', 'cancelled'];
        const fields = (status, liveStatus) => Object.fromEntries(Object.entries({ status, liveStatus })
            .filter(([, value]) => value !== undefined));
        const transitions = [];
        for (const status of flags) for (const liveStatus of flags) {
            for (const peer of [undefined, null, 'scheduled', 'live']) {
                transitions.push([fields(status, liveStatus), fields('completed', peer)]);
                transitions.push([fields(status, liveStatus), fields(peer, 'completed')]);
            }
            transitions.push([fields(status, liveStatus), completed]);
        }
        const root = 'teams/t1/games/';
        const marker = { standardInstanceId: 'i1' };
        await env.withSecurityRulesDisabled(async ctx => {
            const store = ctx.firestore();
            const batch = writeBatch(store);
            transitions.forEach(([start], index) => {
                for (const prefix of ['old', 'new']) batch.set(doc(store, root + prefix + index), { ...marker, ...start });
            });
            await batch.commit();
        });
        async function commit(id, data) {
            try {
                await setDoc(ref('selected', root + id), { ...marker, ...data, ...attribution('selected') });
                return true;
            } catch (error) {
                expect(error.code).toBe('permission-denied');
                return false;
            }
        }
        const decisions = [];
        for (const [index, [start, next]] of transitions.entries()) {
            const legacy = await commit('old' + index, next);
            expect(await commit('new' + index, { ...next, finishManifest: receipt }),
                JSON.stringify({ start, next })).toBe(legacy);
            decisions.push(legacy);
        }
        expect(new Set(decisions).size).toBe(2);
        const saved = await getDocsFromServer(collection(db('owner'), 'teams/t1/games'));
        const docs = new Map(saved.docs.map(row => [row.id, row.data()]));
        transitions.forEach(([start, next], index) => {
            const expected = decisions[index]
                ? { ...marker, ...next, completedBy: 'selected', completedAt: expect.any(Timestamp) }
                : { ...marker, ...start };
            expect(docs.get('old' + index)).toEqual(expected);
            expect(docs.get('new' + index)).toEqual(decisions[index] ? { ...expected, finishManifest: receipt } : expected);
        });
    }, 120000);

});

// The exercise variant exists only in memory and only for the local rules emulator.
// Locate the single literal gate even after compaction renames its function.
const releasePath = 'trackerReleases/standard';
const headPath = gamePath + '/trackerView/current';
const policyPath = gamePath + '/trackerPolicy/current';
const generation = 'a'.repeat(32);
const next = 'b'.repeat(32);
const kinds = ['plays', 'live', 'totals', 'opponents'];
const view = (kind, id = generation) => gamePath + '/trackerViews/' + id + '/' + kind;
const head = { ready: true, generation };
const { snapshot, config: published } = standardFixtures();
const approvedGame = { ...initial, isPractice: false, isPrivate: true, standardPolicyRevision: '1'.repeat(32),
    officiatingAuthorizedUserIds: ['official'], officiatingAuthorizedEmails: [alias('email-official')] };
const approvedConfig = { ...published, standardPolicyRevision: '2'.repeat(32) };
const policy = { generation, gameRevision: approvedGame.standardPolicyRevision, instanceId: 'i1',
    configRevision: approvedConfig.standardPolicyRevision, configId: 'cfg', resetId: null, resetAt: null,
    config: { columns: published.columns, statDefinitions: published.statDefinitions } };
const fixture = {
    'teams/t1': team, 'users/global': { isAdmin: true }, [releasePath]: { enabled: true },
    [gamePath]: approvedGame, [configPath]: approvedConfig, [policyPath]: policy, [headPath]: head,
    [gamePath + '/events/e1']: events[0],
    ...Object.fromEntries(kinds.map(kind => [view(kind) + '/one', { kind }]))
};

const matrices = Object.entries(variants).flatMap(([name, rules]) =>
    [['exercise', name, rules], ['shipped', name, rules]]);
describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST).each(matrices)('%s %s approved reads', (mode, name, rules) => {
    const exercise = mode === 'exercise';
    let env;
    const clients = new Map();
    function client(uid, email = null, verified = false) {
        if (!clients.has(uid)) clients.set(uid, (uid ? env.authenticatedContext(uid, {
            email, email_verified: verified
        }) : env.unauthenticatedContext()).firestore());
        return clients.get(uid);
    }
    function seed(changes) {
        return env.withSecurityRulesDisabled(async ctx => {
            const db = ctx.firestore();
            const batch = writeBatch(db);
            for (const [path, value] of Object.entries(changes)) {
                if (value === null) batch.delete(doc(db, path));
                else batch.set(doc(db, path), value);
            }
            await batch.commit();
        });
    }
    const get = async (db, path) => (await getDocFromServer(doc(db, path))).data();
    const rows = snap => snap.docs.map(row => [row.id, row.data()]);
    const target = (db, path, n) => query(collection(db, path), ...(n ? [limit(n)] : []));
    const list = async (...args) => rows(await getDocsFromServer(target(...args)));
    const check = async (promise, allowed, value) => {
        if (allowed) return expect(promise).resolves.toEqual(value);
        await expect(promise).rejects.toMatchObject({
            code: 'permission-denied', message: expect.not.stringMatching(/1000 expressions|Service call error/)
        });
    };
    async function verify(db, allowed, id = generation) {
        await Promise.all(kinds.flatMap(kind => [
            check(get(db, view(kind, id) + '/one'), allowed, { kind }),
            check(list(db, view(kind, id), kind === 'live' ? 20 : undefined), allowed, [['one', { kind }]])
        ]));
        await check(get(db, headPath), allowed, { ...head, generation: id });
    }

    beforeAll(async () => {
        expect(process.env.FIRESTORE_EMULATOR_HOST).toMatch(/^(localhost|127\.0\.0\.1):\d+$/);
        const projectId = 'demo-allplays';
        expect(process.env.GCLOUD_PROJECT ?? projectId).toBe(projectId);
        const gate = /function (\w+)\(\)\s*\{\s*return false;\s*\}/g;
        const matches = [...rules.matchAll(gate)];
        expect(matches).toHaveLength(1);
        const [definition, fn] = matches[0];
        if (name === 'source') expect(fn).toBe('standardViewsReady');
        expect(rules.match(new RegExp('allow (get|list):\\s*if ' + fn + '\\(\\)\\s*&&', 'g'))).toHaveLength(3);
        const local = exercise ? rules.replace(definition, definition.replace('false', 'true')) : rules;
        env = await initializeTestEnvironment({ projectId, firestore: { rules: local } });
    }, 60000);
    afterAll(async () => {
        await env?.cleanup();
        expect(readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')).toBe(source);
        expect(compactFirestoreRules(source)).toBe(variants.final);
        expect(compactFirestoreRules(buildCertificateDefaultsCompatibilityRules(source))).toBe(variants.compatibility);
    });
    beforeEach(async () => {
        await env.clearFirestore();
        await seed(fixture);
        await verify(client('owner'), exercise);
    }, 30000);

    it('T2 checks configured audiences and public legacy readers independently', async () => {
        const audience = async (db, allowed) => {
            await verify(db, exercise && allowed);
            await check(get(db, gamePath + '/events/e1'), allowed, events[0]);
        };
        await seed({
            'users/parent': { parentTeamIds: ['t1'] }, 'users/second': { parentTeamIds: ['t1'] },
            'users/cross': { parentTeamIds: ['t2'] }, 'teams/t2': { ownerId: 'other' },
            'users/coach': { role: 'coach' }, 'users/assistant': { role: 'assistant' },
            'users/paid': { premium: true }, 'users/volunteer': { role: 'volunteer' },
            'teams/t1/players/p1': { userId: 'player', parentUserIds: ['parent', 'second'] },
            [gamePath + '/rsvps/confirmed']: { response: 'going' },
            [gamePath + '/rsvps/helper']: { response: 'no' },
            'users/confirmed': { isAdmin: false }, 'users/helper': { isAdmin: false },
            'users/selected': { isAdmin: false }, 'users/legacy-streamtrue': { isAdmin: false }
        });
        for (const perm of ['scorekeeping', 'videography', 'streaming', 'legacy']) {
            await seed({ 'teams/t1': { ...team, teamPermissions: { [perm]: { mode: 'all_confirmed' } },
                streamAccessMode: perm === 'legacy' ? 'confirmed_members' : 'admins' } });
            await audience(client('confirmed', alias('confirmed'), true), true);
            await audience(client('helper'), false);
        }
        await seed({ 'teams/t1': { ...team, streamAccessMode: 'selected_volunteers',
            streamVolunteerEmails: [alias('legacy-stream')] } });
        await seed({ 'users/verified-global': { isAdmin: true } });
        await audience(client('verified-global', alias('verified-global'), true), true);
        const yes = ['owner', 'global', 'selected', 'video', 'stream', 'parent', 'second', 'official'];
        const no = ['coach', 'assistant', 'player', 'volunteer', 'paid', 'other', 'cross', 'new', null];
        for (const uid of [...yes, ...no]) await audience(client(uid), yes.includes(uid));
        for (const role of ['manager', 'legacy-stream', 'email-official']) {
            for (const verified of [true, false]) {
                await audience(client(role + verified, alias(role), verified), verified);
            }
        }
        await seed({ 'teams/t1': { ...team, ownerId: '', adminEmails: [' ' + alias('manager') + ' '] } });
        await audience(client('managertrue'), true);
        await audience(client('legacy', alias('legacy'), true), true);
        await seed({ 'teams/t1': team });
        for (const uid of ['video', 'parent', 'official', 'stream']) await denied(get(client(uid), child));
        const legacy = { ...approvedGame, isPrivate: false };
        delete legacy.type;
        delete legacy.trackingEngine;
        await seed({ [gamePath]: legacy });
        for (const uid of [...yes, ...no]) await audience(client(uid), true);
        await seed({ [view('plays') + '/one']: null });
        await check(list(client(null), view('plays')), exercise, []);
    }, 120000);

    it('T1 keeps publication server-only and reads precisely scoped', async () => {
        const hidden = [releasePath, policyPath, policyPath + '/history/old', gamePath + '/trackerViews/' + generation,
            gamePath + '/trackerView/other', view('unknown') + '/one', view('plays') + '/one/nested/test',
            'organizations/o/sharedGames/g/trackerView/current'];
        const records = { ...Object.fromEntries(hidden.map(path => [path, { value: 1 }])), ...fixture };
        await seed(records);
        for (const db of [client('global'), client('new'), client(null)]) {
            for (const path of hidden) await denied(get(db, path));
            await denied(list(db, 'trackerReleases'));
            for (const path of ['trackerViews', 'trackerView', 'trackerPolicy', 'trackerPolicy/current/history']) {
                await denied(list(db, gamePath + '/' + path));
            }
            for (const name of [...kinds, 'trackerView', 'trackerViews']) {
                await denied(getDocsFromServer(sdk.collectionGroup(db, name)));
            }
            for (const path of [...hidden, headPath, ...kinds.map(kind => view(kind) + '/one')]) {
                const ref = doc(db, path);
                await denied(setDoc(doc(ref.parent, 'missing'), { value: 2 }));
                await denied(updateDoc(ref, { value: 3 }));
                await denied(deleteDoc(ref));
            }
        }
        const db = client('owner');
        const batch = writeBatch(db);
        const event = doc(db, gamePath + '/events/e1');
        await setDoc(event, events[1]);
        expect(await get(db, event.path)).toEqual(events[1]);
        await setDoc(event, events[0]);
        batch.set(event, events[1]);
        batch.update(doc(db, headPath), { generation: next });
        await denied(batch.commit());
        await env.withSecurityRulesDisabled(async ctx => {
            const store = ctx.firestore();
            for (const [path, value] of Object.entries(records)) {
                expect(await get(store, path)).toEqual(value);
                expect(await get(store, doc(store, path).parent.path + '/missing')).toBeUndefined();
            }
        });
    }, 120000);

    it('T7 preserves live limits through terminal transitions', async () => {
        const paths = [gamePath + '/liveEvents', ...(exercise ? [view('live')] : [])];
        const entries = Array.from({ length: 22 }, (_, i) => ['r' + (10 + i), { value: i }]);
        await seed(Object.fromEntries(paths.flatMap(path => [[path + '/one', null],
            ...entries.map(([id, data]) => [path + '/' + id, data])])));
        const db = client('owner');
        for (const flags of [{}, { status: null, liveStatus: null }, { status: 'completed' },
            { status: 'final' }, { liveStatus: 'completed' }, { liveStatus: 'final' }, scheduled]) {
            const data = { ...approvedGame };
            delete data.status;
            delete data.liveStatus;
            await seed({ [gamePath]: { ...data, ...flags } });
            const replay = ['completed', 'final'].includes(flags.status ?? flags.liveStatus);
            for (const path of paths) {
                expect(await get(db, path + '/r31')).toEqual(entries.at(-1)[1]);
                await denied(list(client(null), path, 20));
                for (const n of [undefined, 1, 20, 21]) {
                    await check(list(db, path, n), replay || n <= 20, entries.slice(0, n));
                }
            }
        }
    }, 90000);

    if (!exercise) return;
    const other = selected('other');
    const confirmed = { mode: 'all_confirmed' };
    const self = selected('rdr');
    const confirmedRoles = [
        [other, other, other, 'confirmed_members'],
        [other, other, other, 'all_confirmed'],
        [other, other, confirmed, 'selected_volunteers'],
        [other, confirmed, other, 'selected'],
        [confirmed, other, other, 'selected_volunteers']
    ];

    async function seedAudience(data, owner, role, rsvp, volunteer = false) {
        const [scorekeeping, videography, streaming, streamAccessMode] = role;
        const entry = {
            ...team, ownerId: '', isPublic: false, ...owner, streamAccessMode,
            teamPermissions: { scorekeeping, videography, streaming },
            streamVolunteerEmails: [volunteer ? alias('Rdr').toLowerCase() : alias('nobody')]
        };
        if (owner.ownerId === null) delete entry.ownerId;
        const changes = {
            'teams/t1': entry, [gamePath]: data, [gamePath + '/rsvps/rdr']: rsvp,
            'users/rdr': { isAdmin: false, parentTeamIds: ['elsewhere'] }
        };
        const docs = { ...fixture, ...changes };
        const result = await resolveStandardStatPolicy({
            teamId: 't1', gameId: 'g1', readDocument: key => snapshot(key, docs[key])
        });
        expect(result.status).toBe('configured');
        await seed(changes);
    }

    it('T2/T3/T7 crosses ownership, visibility and scoped roles on configured games', async () => {
        const reader = client('rdr', alias('Rdr'), true);
        const owners = [{}, { ownerEmailLower: alias('rdr') }, { ownerEmailLower: alias('legacy') }, { ownerId: 'owner' }];
        const inactive = { isPublic: true, active: false };
        const states = [
            [inactive, { publicCalendar: true, liveStatus: 'deleted' }],
            [{}, { publicCalendar: true, liveStatus: 'deleted' }],
            [inactive, { publicCalendar: true, private: true }],
            [inactive, {}],
            [{}, { publicCalendar: true, isPrivate: true }],
            [{}, { publicCalendar: true, status: 'deleted' }],
            [inactive, { shareable: true, status: 'deleted' }]
        ];
        const volunteer = [other, other, other, 'selected_volunteers'];
        const roles = [...confirmedRoles, [other, other, self, 'selected_volunteers'], volunteer];
        const live = [['one', { kind: 'live' }]];
        for (const typed of [false, true]) for (const [flags, markers] of states) {
            const data = { ...approvedGame };
            delete data.isPrivate;
            if (!typed) delete data.type;
            Object.assign(data, markers);
            for (const owner of owners) for (const role of roles) {
                await seedAudience(data, { ...flags, ...owner }, role, { status: 'attending' }, role === volunteer);
                await check(get(reader, gamePath + '/events/e1'), true, events[0]);
                if (flags === inactive && [markers.status, markers.liveStatus].includes('deleted') &&
                    !owner.ownerId && (!owner.ownerEmailLower || owner.ownerEmailLower === alias('rdr'))) {
                    await verify(reader, true);
                    for (const field of ['status', 'liveStatus']) for (const terminal of ['final', 'completed']) {
                        await seed({ [gamePath]: { ...data, [field]: terminal } });
                        await check(list(reader, view('live')), true, live);
                    }
                } else {
                    await check(list(reader, view('live'), 20), true, live);
                }
            }
        }
    }, 220000);

    it('T2/T3/T7 preserves confirmed reads across a manager status edit', async () => {
        const reader = client('rdr', alias('Rdr'), true);
        const manager = client('mgr', alias('manager'), true);
        const data = { ...approvedGame };
        delete data.type;
        delete data.isPrivate;
        await seedAudience(data, { isPublic: true, active: false, ownerEmailLower: alias('rdr') },
            confirmedRoles[0], { response: 'going' });
        const live = [['one', { kind: 'live' }]];
        await seed({ [gamePath + '/liveEvents/one']: live[0][1] });
        await check(list(reader, view('live'), 20), true, live);
        const patch = { publicCalendar: true, liveStatus: 'deleted' };
        await updateDoc(doc(manager, gamePath), patch);
        const saved = await get(manager, gamePath);
        expect(saved).toMatchObject(patch);
        const result = await resolveStandardStatPolicy({
            teamId: 't1', gameId: 'g1', readDocument: key => snapshot(key, key === gamePath ? saved : fixture[key])
        });
        expect(result.status).toBe('configured');
        await check(get(reader, gamePath + '/events/e1'), true, events[0]);
        await check(list(reader, gamePath + '/liveEvents', 20), true, live);
        await check(get(reader, headPath), true, head);
        await check(list(reader, view('live'), 20), true, live);
    }, 60000);

    it('T2/T3/T7 crosses visibility and mixed roles on every published read', async () => {
        const reader = client('rdr', alias('Rdr'), true);
        const volunteer = [other, other, other, 'selected_volunteers'];
        const roles = [...confirmedRoles, [other, confirmed, self, 'selected_volunteers'], volunteer,
            [self, other, confirmed, 'selected'], [other, self, confirmed, 'selected']];
        const inactive = { isPublic: true, active: false };
        const states = [
            [{}, {}], [inactive, {}], [{ isPublic: true }, { private: true }],
            [{}, { shareable: true, private: true }], [{}, { publicCalendar: true, isPrivate: true }],
            [{}, { isPublic: true, visibility: 'private' }], [{}, { publicCalendar: true, liveStatus: 'deleted' }],
            [inactive, { publicCalendar: true, private: true }], [{}, { private: true }], [{}, { visibility: 'private' }]
        ];
        for (const typed of [false, true]) for (const [flags, markers] of states) for (const role of roles) {
            const data = { ...approvedGame };
            delete data.isPrivate;
            if (!typed) delete data.type;
            Object.assign(data, markers);
            await seedAudience(data, flags, role, { response: 'going' }, role === volunteer);
            await check(get(reader, gamePath + '/events/e1'), true, events[0]);
            await verify(reader, true);
            for (const field of ['status', 'liveStatus']) for (const terminal of ['final', 'completed']) {
                await seed({ [gamePath]: { ...data, [field]: terminal } });
                await check(list(reader, view('live')), true, [['one', { kind: 'live' }]]);
            }
        }
    }, 200000);

    it('T2/T3/T7 compares legacy ownership and status RSVP combinations with events', async () => {
        const reader = client('rdr', alias('Rdr'), true);
        const owners = [{}, { ownerEmailLower: '' }, { ownerEmailLower: alias('other') },
            { ownerId: 'owner' }, { ownerId: null }];
        const states = [{ isPrivate: true }, {}, { visibility: 'private' }, { shareable: true, private: true },
            { publicCalendar: true, liveStatus: 'deleted' }, { publicCalendar: true }];
        const selectedRoles = [[other, other, self, 'selected_volunteers'], [self, confirmed, other, 'selected']];
        const roles = [...confirmedRoles, ...selectedRoles, [other, other, other, 'selected_volunteers']];
        for (const owner of owners) for (const state of states) for (const role of roles) {
            const data = { ...approvedGame, isPrivate: false, ...state };
            delete data.type;
            for (const going of [true, false]) {
                await seedAudience(data, owner, role, { status: going ? 'going' : 'no' });
                const allowed = (state.publicCalendar === true && !state.liveStatus) ||
                    selectedRoles.includes(role) || (going && confirmedRoles.includes(role));
                await check(get(reader, gamePath + '/events/e1'), allowed, events[0]);
                await check(get(reader, headPath), allowed, head);
                await check(list(reader, view('live'), 20), allowed, [['one', { kind: 'live' }]]);
            }
        }
    }, 180000);


    it('T2/T3/T7 preserves confirmed reads with conflicting legacy aliases', async () => {
        const data = { ...approvedGame, publicCalendar: true, liveStatus: 'deleted' };
        delete data.type;
        for (const email of ['', alias('Rdr')]) {
            const uid = 'alias-reader-' + email.length;
            const reader = client(uid, email, true);
            for (const ownerEmailLower of [email, alias('another')]) {
                await seedAudience(data, { isPublic: true, active: false, ownerEmailLower },
                    confirmedRoles[0], { status: 'going' });
                await seed({
                    ['users/' + uid]: { isAdmin: false, parentTeamIds: ['elsewhere'] },
                    [gamePath + '/rsvps/' + uid]: { status: 'going' }
                });
                await check(get(reader, gamePath + '/events/e1'), true, events[0]);
                await verify(reader, true);
                await seed({ [gamePath + '/rsvps/' + uid]: { status: 'no' } });
                const owner = email === '' && ownerEmailLower === '';
                await check(get(reader, gamePath + '/events/e1'), owner, events[0]);
                await verify(reader, owner);
            }
        }
    });

    it('T2/T3/T7 preserves confirmed reads after a manager schedule edit', async () => {
        const reader = client('rdr', alias('Rdr'), true);
        const manager = client('mgr', alias('manager'), true);
        const data = { ...approvedGame };
        delete data.type;
        delete data.isPrivate;
        await seed({
            'teams/t1': { ...team, ownerId: '', isPublic: false, streamAccessMode: 'confirmed_members' },
            [gamePath]: data, 'users/rdr': { isAdmin: false, parentTeamIds: ['elsewhere'] },
            [gamePath + '/rsvps/rdr']: { response: 'going' }
        });
        await updateDoc(doc(manager, gamePath), { publicCalendar: true, isPrivate: true });
        await check(get(reader, gamePath + '/events/e1'), true, events[0]);
        await verify(reader, true);
    });

    it('matches event reads for public flags, legacy owners and RSVP aliases', async () => {
        const email = alias('parity');
        const reader = client('parity', email, true);
        const flags = ['isPublic', 'public', 'shareable', 'isShareable', 'publicCalendar'];
        const vetoes = [{}, { visibility: 'private' }, { isPrivate: true }, { private: true },
            { status: 'deleted' }, { liveStatus: 'deleted' }];
        const owners = ['', email, email.toUpperCase(), alias('other')];
        const responses = ['going', 'yes', 'confirmed', 'attending', 'no', null, ''];
        for (let i = 0; i < 360; i++) {
            const data = { ...approvedGame, isPrivate: false, ...vetoes[i % vetoes.length] };
            const flag = Math.floor(i / vetoes.length) % 8;
            if (flag < flags.length) data[flags[flag]] = true;
            if (flag === 5 && !data.visibility) data.visibility = 'public';
            const publicCase = i < 120;
            const ownerCase = i >= 120 && i < 240;
            const response = responses[i % responses.length];
            const status = responses[Math.floor(i / responses.length) % responses.length];
            if (!publicCase) data.isPrivate = true;
            await seed({
                'teams/t1': {
                    ...team, isPublic: flag === 6, active: i % 4 !== 0,
                    ownerId: '', ownerEmail: ownerCase ? owners[i % 4] : '',
                    ownerEmailLower: ownerCase ? owners[Math.floor(i / 4) % 4] : '',
                    streamAccessMode: 'confirmed_members'
                },
                [gamePath]: data,
                [gamePath + '/rsvps/parity']: i < 240 ? null : i % 2 ? { status } : { response, status }
            });
            const allowed = await get(reader, gamePath + '/events/e1').then(event => {
                expect(event).toEqual(events[0]);
                return true;
            }, error => {
                expect(error.code).toBe('permission-denied');
                expect(error.message).not.toMatch(/1000 expressions|Service call error/);
                return false;
            });
            await check(list(reader, view('live'), 20), allowed, [['one', { kind: 'live' }]]);
        }
    }, 120000);

    it('T2/T3/T7 checks mixed permission modes against events and the resolver', async () => {
        const uid = 'regular';
        const email = alias(uid);
        const reader = client(uid, email, true);
        const paths = [['team one', 'game one', 'Game Stats'], ['t1', 'g1', 'cfg'], ['team one', 'game one', null]];
        const roles = ['scorekeeping', 'videography', 'streaming', 'confirmed', 'volunteer', 'parent',
            'global', 'official', 'refemail', 'legacyOwner', 'admin', 'owner', 'public'];
        for (const [teamId, gameId, configId] of paths) {
            const base = 'teams/' + teamId;
            const path = base + '/games/' + gameId;
            const at = kind => view(kind).replace(gamePath, path);
            const docs = {
                [path + '/events/e1']: events[0],
                [path + '/trackerView/current']: head,
                [path + '/trackerPolicy/current']: configId ? { ...policy, configId } :
                    { ...policy, configId, config: null, configRevision: null },
                ...Object.fromEntries(kinds.map(kind => [at(kind) + '/one', { kind }]))
            };
            if (configId) docs[base + '/statTrackerConfigs/' + configId] = approvedConfig;
            await seed(docs);
            for (const typed of [false, true]) for (const ownerId of ['', 'owner']) for (const role of roles) {
                const data = { ...approvedGame, statTrackerConfigId: configId };
                delete data.isPrivate;
                if (!typed) delete data.type;
                if (role === 'official') data.officiatingAuthorizedUserIds = [uid];
                if (role === 'refemail') data.officiatingAuthorizedEmails = [email];
                const permissions = {
                    scorekeeping: selected('other'), videography: selected('other'), streaming: selected('other')
                };
                if (role in permissions) permissions[role] = selected(uid);
                permissions[['streaming', 'confirmed'].includes(role) ? 'scorekeeping' : 'streaming'] =
                    { mode: 'all_confirmed' };
                const changes = {
                    [path]: data,
                    [base]: {
                        ...team, ownerId: role === 'owner' ? uid : ownerId, ownerEmailLower: alias('legacy'),
                        isPublic: role === 'public', teamPermissions: permissions,
                        ...(role === 'legacyOwner' ? { ownerId: '', ownerEmail: email, ownerEmailLower: email } : {}),
                        ...(role === 'admin' ? { adminEmails: [' ' + email + ' '] } : {}),
                        streamAccessMode: 'selected_volunteers',
                        streamVolunteerEmails: [role === 'volunteer' ? email : alias('other')]
                    },
                    ['users/' + uid]: { isAdmin: role === 'global', parentTeamIds: [role === 'parent' ? teamId : 'elsewhere'] },
                    [path + '/rsvps/' + uid]: { response: role === 'confirmed' ? 'going' : 'no' }
                };
                const fixtureDocs = { ...docs, ...changes };
                const result = await resolveStandardStatPolicy({
                    teamId, gameId, readDocument: key => snapshot(key, fixtureDocs[key])
                });
                expect(result.status).toBe(configId ? 'configured' : 'unconfigured');
                await seed(changes);
                await check(get(reader, path + '/events/e1'), true, events[0]);
                await check(get(reader, path + '/trackerView/current'), true, head);
                await Promise.all(kinds.flatMap(kind => [
                    check(get(reader, at(kind) + '/one'), true, { kind }),
                    check(list(reader, at(kind), kind === 'live' ? 20 : undefined), true, [['one', { kind }]])
                ]));
                for (const field of ['liveStatus', 'status']) for (const terminal of ['final', 'completed']) {
                    await seed({ [path]: { ...data, [field]: terminal } });
                    await check(list(reader, at('live')), true, [['one', { kind: 'live' }]]);
                }
            }
        }
    }, 180000);


    it('matches existing event access for combinations of parent and global grants', async () => {
        const db = client('member', alias('member'), true);
        for (const isAdmin of [true, false, null, 0, 1, 'true']) {
            for (let mask = 0; mask < 64; mask++) {
                const parentTeamIds = ['t2', 't3', 't1', 't4', 't5', 't6'].filter((_, i) => mask & (1 << i));
                await seed({ 'users/member': { isAdmin, parentTeamIds } });
                const allowed = isAdmin === true || parentTeamIds.includes('t1');
                await Promise.all([
                    check(get(db, gamePath + '/events/e1'), allowed, events[0]),
                    check(get(db, headPath), allowed, head)
                ]);
            }
        }
    }, 120000);

    it('compares admin aliases with existing event access across generated spellings', async () => {
        await seed({ 'users/mixed': { isAdmin: false } });
        const email = alias('Mixed');
        const db = client('mixed', email, true);
        const values = [email, email.toLowerCase(), email.toUpperCase(), '', alias('other')];
        const padding = ['', ' ', '  ', '\t'];
        const cases = values.flatMap(value => padding.flatMap(left => padding.flatMap(right => {
            const entry = left + value + right;
            return [[entry], [alias('other'), entry], [entry, entry]];
        })));
        for (const adminEmails of cases) {
            await seed({ 'teams/t1': { ...team, adminEmails } });
            const allowed = adminEmails.some(entry => [email, email.toLowerCase()].some(value =>
                [value, ' ' + value, value + ' ', ' ' + value + ' '].includes(entry)));
            await Promise.all([
                check(get(db, gamePath + '/events/e1'), allowed, events[0]),
                check(get(db, headPath), allowed, head)
            ]);
        }
    }, 120000);

    it('T2/T3/T7 crosses scoped audiences, legacy games, path shapes and replay', async () => {
        const reader = client('confirmed', alias('confirmed'), true);
        const grants = [
            { streamAccessMode: 'confirmed_members' },
            { streamAccessMode: 'selected_volunteers', streamVolunteerEmails: [alias('confirmed')] },
            ...['scorekeeping', 'videography', 'streaming'].map(key => ({
                teamPermissions: { [key]: { mode: 'all_confirmed' } }
            })),
            { teamPermissions: { scorekeeping: selected('confirmed') } },
            { ownerId: 'confirmed' },
            { ownerId: '', ownerEmailLower: alias('legacy'), adminEmails: [alias('confirmed')],
                streamAccessMode: 'selected_volunteers', streamVolunteerEmails: [] },
            { ownerId: '', ownerEmail: alias('confirmed'), ownerEmailLower: alias('confirmed'),
                streamAccessMode: 'selected_volunteers', streamVolunteerEmails: [] },
            { adminEmails: [' ' + alias('confirmed') + ' '] },
            { ownerId: '', ownerEmailLower: alias('legacy'), streamAccessMode: 'confirmed_members' },
            { ownerId: '', ownerEmailLower: alias('legacy'), streamAccessMode: 'selected_volunteers',
                streamVolunteerEmails: [alias('confirmed')], teamPermissions: { streaming: { mode: 'all_confirmed' } } }
        ];
        await seed({ 'users/confirmed': { isAdmin: false } });
        for (const teamId of ['t1', 'team one']) {
            for (const gameId of ['g1', 'game one']) {
                const base = 'teams/' + teamId;
                const path = base + '/games/' + gameId;
                const rowsPath = kind => view(kind).replace(gamePath, path);
                await seed({
                    [path + '/events/e1']: events[0],
                    [path + '/rsvps/confirmed']: { response: 'going' },
                    [path + '/trackerView/current']: head,
                    ...Object.fromEntries(kinds.map(kind => [rowsPath(kind) + '/one', { kind }]))
                });
                for (const configId of ['cfg', 'Game Stats', null]) {
                    for (const typed of [true, false]) {
                        const data = { ...approvedGame, statTrackerConfigId: configId };
                        if (!typed) delete data.type;
                        const docs = {
                            [path]: data,
                            [path + '/trackerPolicy/current']: configId ? { ...policy, configId } :
                                { ...policy, configId, config: null, configRevision: null }
                        };
                        if (configId) docs[base + '/statTrackerConfigs/' + configId] = approvedConfig;
                        const result = await resolveStandardStatPolicy({
                            teamId, gameId, readDocument: key => snapshot(key, docs[key])
                        });
                        expect(result.status).toBe(configId ? 'configured' : 'unconfigured');
                        await seed(docs);
                        for (const grant of grants) {
                            await seed({ [base]: { ...team, ...grant } });
                            await check(get(reader, path + '/events/e1'), true, events[0]);
                            await check(get(reader, path + '/trackerView/current'), true, head);
                            await Promise.all(kinds.flatMap(kind => [
                                check(get(reader, rowsPath(kind) + '/one'), true, { kind }),
                                check(list(reader, rowsPath(kind), kind === 'live' ? 20 : undefined),
                                    true, [['one', { kind }]])
                            ]));
                        }
                        await seed({ [base]: { ...team, ...grants[0] } });
                        for (const field of ['status', 'liveStatus']) {
                            for (const terminal of ['completed', 'final']) {
                                await seed({ [path]: { ...data, [field]: terminal } });
                                await check(list(reader, rowsPath('live')), true, [['one', { kind: 'live' }]]);
                            }
                        }
                    }
                }
            }
        }
    }, 120000);

    it('compares scoped read combinations with existing events', async () => {
        const db = client('scoped', alias('Scoped'), true);
        const official = client('ref', alias('Ref'), true);
        const permissions = [{}, selected('other'), selected('scoped'), { mode: 'all_confirmed' }];
        const modes = ['admins', 'confirmed_members', 'all_confirmed', 'selected_volunteers', 'selected'];
        for (let i = 0; i < 320; i++) {
            const streamAccessMode = modes[i % modes.length];
            const [scorekeeping, videography, streaming] = [5, 20, 80].map(n => permissions[Math.floor(i / n) % 4]);
            await seed({
                'teams/t1': { ...team, teamPermissions: { scorekeeping, videography, streaming },
                    streamAccessMode, streamVolunteerEmails: i % 3 ? [alias('scoped')] : [] },
                [gamePath + '/rsvps/scoped']: { response: i % 7 < 3 ? 'yes' : 'no' },
                [gamePath]: { ...approvedGame, officiatingAuthorizedUserIds: i % 4 === 0 ? ['ref'] : [],
                    officiatingAuthorizedEmails: [[alias('ref')], [alias('Ref')], [], [alias('other')], [alias('REF')]][i % 5] }
            });
            const isOfficial = i % 4 === 0 || i % 5 === 0;
            await check(get(official, gamePath + '/events/e1'), isOfficial, events[0]);
            await check(get(official, headPath), isOfficial, head);
            const allowed = await get(db, gamePath + '/events/e1').then(event => {
                expect(event).toEqual(events[0]);
                return true;
            }, error => {
                expect(error.code).toBe('permission-denied');
                expect(error.message).not.toMatch(/1000 expressions|Service call error/);
                return false;
            });
            await check(list(db, view('live'), 20), allowed, [['one', { kind: 'live' }]]);
        }
    }, 120000);

    it('crosses legacy resolver shapes with confirmed live reads', async () => {
        const db = client('confirmed', alias('confirmed'), true);
        await seed({
            'users/confirmed': { isAdmin: false },
            [gamePath + '/rsvps/confirmed']: { response: 'going' },
            'teams/t1': { ...team, streamAccessMode: 'confirmed_members' }
        });
        let positives = 0;
        for (const trackingEngine of [null, 'standard', 'classic', 'legacy-v1', 'legacy', 'diamond-v2']) {
            for (const opponent of [' O ', 'T', ' ', 'Falcons', 'Home']) {
                for (const isSeriesMaster of [0, false, '', true]) {
                    for (const configId of ['cfg', 'Game Stats', 'Équipe']) {
                        const data = { ...approvedGame, opponent, trackingEngine, isSeriesMaster,
                            statTrackerConfigId: configId };
                        delete data.type;
                        const docs = { [gamePath]: data, [policyPath]: { ...policy, configId },
                            ['teams/t1/statTrackerConfigs/' + configId]: approvedConfig };
                        const result = await resolveStandardStatPolicy({
                            teamId: 't1', gameId: 'g1', readDocument: key => snapshot(key, docs[key])
                        });
                        await seed(docs);
                        const allowed = result.status === 'configured';
                        if (allowed) positives++;
                        await check(get(db, gamePath + '/events/e1'), trackingEngine !== 'diamond-v2', events[0]);
                        await check(get(db, headPath), allowed, head);
                        await check(list(db, view('live'), 20), allowed, [['one', { kind: 'live' }]]);
                    }
                }
            }
        }
        expect(positives).toBe(180);
    }, 120000);

    it('T3 matches the resolver on persisted Standard shapes and path segments', async () => {
        const db = client('owner');
        const compare = async (patch, gameId = 'g1') => {
            const path = 'teams/t1/games/' + gameId;
            const data = { ...approvedGame, ...patch };
            for (const key of Object.keys(data)) if (data[key] === undefined) delete data[key];
            const id = data.statTrackerConfigId;
            const docs = { [path]: data, [path + '/trackerPolicy/current']: { ...policy, configId: id },
                [path + '/trackerView/current']: head };
            if (typeof id === 'string' && id && Buffer.byteLength(id) <= 1500 && !id.includes('/') && !['.', '..', '__x__'].includes(id)) {
                docs['teams/t1/statTrackerConfigs/' + id] = approvedConfig;
            }
            const result = await resolveStandardStatPolicy({ teamId: 't1', gameId,
                readDocument: key => snapshot(key, docs[key]) });
            await seed(docs);
            const allowed = result.status === 'configured';
            await check(get(db, path + '/trackerView/current'), allowed, head);
            const plays = path + '/trackerViews/' + generation + '/plays';
            await check(list(db, plays), allowed, [['one', { kind: 'plays' }]]);
        };
        for (const trackingEngine of [undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard',
            'diamond', 'other', true]) await compare({ trackingEngine });
        for (const opponent of [null, undefined, '', ' ', '\ufeff\xa0', ' o ', 3]) await compare({ type: undefined, opponent });
        for (const key of ['isPractice', 'isCalendarEvent', 'isSharedGame', 'isPublicProjection', 'isVirtual',
            'isMirror', 'isSeriesMaster', 'sharedGameId', 'sharedGamePath', '_sharedGamePath']) {
            for (const value of [false, true, null, 0, '', 'false', [], {}]) await compare({ [key]: value });
        }
        for (const patch of [{ type: null }, { type: 'practice' }, { sourceType: 'calendar' },
            { sourceType: 'practice-session' }, { isDbGame: false }, { isDbGame: 0 },
            { sharedScheduleSourceTeamId: 't1' }, { sharedScheduleSourceTeamId: 't2' }]) await compare(patch);
        for (const id of ['shared_g', 'sharedh_g', 'shared::g', 'g\ufeff', '\u00a0g']) await compare({}, id);
        const boundary = 'é'.repeat(750);
        for (const id of ['', '.', '..', 'a/b', '__x__', ' cfg', 'cfg\u2028', '\ufeffcfg', 'c f', 'a'.repeat(128), 'a'.repeat(129), boundary, boundary + 'a']) {
            await compare({ statTrackerConfigId: id });
        }
    }, 180000);

    const publish = (values = policy) => ({
        [policyPath]: { ...values, generation: next }, [headPath]: { ...head, generation: next },
        ...Object.fromEntries(kinds.map(kind => [view(kind, next) + '/one', { kind }]))
    });

    it('T4/T5 requires complete current evidence even on direct child reads', async () => {
        const db = client('owner');
        const invalid = async (path, values) => {
            for (const value of values) {
                await seed({ [path]: value });
                await verify(db, false);
            }
            await seed({ [path]: fixture[path] });
            await verify(db, true);
        };
        await invalid(releasePath, [null, {}, { enabled: false }, { enabled: 1 }]);
        await invalid(headPath, [null, {}, { generation }, { ready: true }, { ...head, extra: 1 },
            { ...head, ready: 'true' }, { ...head, ready: false }, { ...head, generation: next }]);
        await invalid(policyPath, [null, ...Object.keys(policy).map(key => {
            const copy = { ...policy };
            delete copy[key];
            return copy;
        }), { ...policy, config: { ...policy.config, other: true } }, { ...policy, generation: next }]);
        for (const bad of ['', '__bad__', generation.toUpperCase(), generation.slice(1), generation + 'a', 1]) {
            await seed({ [headPath]: { ...head, generation: bad }, [policyPath]: { ...policy, generation: bad } });
            await verify(db, false);
        }
        await seed(fixture);
        for (const bad of ['', 'C'.repeat(32), 'd'.repeat(31), 1, null]) {
            await seed({ [gamePath]: { ...approvedGame, standardPolicyRevision: bad },
                [policyPath]: { ...policy, gameRevision: bad } });
            await verify(db, false);
            await seed({ [gamePath]: approvedGame, [configPath]: { ...approvedConfig, standardPolicyRevision: bad },
                [policyPath]: { ...policy, configRevision: bad } });
            await verify(db, false);
        }
        await seed(fixture);
        await invalid(gamePath, [null, ...[{ standardInstanceId: null }, { standardInstanceId: 'i2' },
            { standardPolicyRevision: next }, { statTrackerConfigId: null }, { statTrackerConfigId: 'other' },
            { liveResetEventId: 'r' }, { liveResetAt: 0 }].map(patch => ({ ...approvedGame, ...patch }))]);
        await invalid(configPath, [null, ...[{ standardPolicyRevision: null }, { standardPolicyRevision: next },
            { columns: null }, { columns: [...published.columns].reverse() }, { statDefinitions: [] },
            { statDefinitions: published.statDefinitions.map(d => ({ ...d, visibility: 'public' })) }]
            .map(patch => ({ ...approvedConfig, ...patch }))]);
        const empty = { ...policy, config: {} };
        await seed({ [policyPath]: empty, [configPath]: { standardPolicyRevision: policy.configRevision, columns: [] } });
        await verify(db, false);
        await seed({ [configPath]: { standardPolicyRevision: policy.configRevision } });
        await verify(db, true);
        const bare = { ...approvedGame };
        delete bare.statTrackerConfigId;
        await seed({ [gamePath]: bare, [policyPath]: { ...policy, configId: null, config: null, configRevision: null } });
        await verify(db, true);
        await seed({ [gamePath]: { ...bare, statTrackerConfigId: null } });
        await verify(db, true);
        const time = new Timestamp(10, 1000);
        await seed({ ...fixture, [gamePath]: { ...approvedGame, liveResetAt: time },
            [policyPath]: { ...policy, resetAt: time } });
        await verify(db, true);
        for (const liveResetAt of [new Timestamp(10, 2000), time.toMillis()]) {
            await seed({ [gamePath]: { ...approvedGame, liveResetAt } });
            await verify(db, false);
        }
    }, 180000);

    it('T6 checks server-seeded revision fences through restoration, not writer atomicity', async () => {
        const db = client('owner');
        const cases = [[gamePath, null], [gamePath, { liveResetEventId: 'r2' }],
            [gamePath, { statTrackerConfigId: 'other' }], [gamePath, { isPractice: true }],
            [configPath, null], [configPath, { columns: [] }]];
        for (const [path, patch] of cases) {
            await seed(fixture);
            await verify(db, true);
            await seed({ [path]: patch && { ...fixture[path], ...patch, standardPolicyRevision: '3'.repeat(32) } });
            await verify(db, false);
            const token = '4'.repeat(32);
            await seed({ [path]: { ...fixture[path], standardPolicyRevision: token } });
            await verify(db, false);
            await seed(publish({ ...policy, [path === configPath ? 'configRevision' : 'gameRevision']: token }));
            await verify(db, true, next);
            for (const kind of kinds) {
                await denied(get(db, view(kind) + '/one'));
                await denied(list(db, view(kind), 20));
            }
        }
    }, 120000);

    it('T8 stops old targets online and on reconnect, then delivers fresh server rows', async () => {
        const db = client('selected');
        const fresh = env.authenticatedContext('selected', { email: null }).firestore();
        const stops = [];
        function watch(ref) {
            const messages = [];
            let wake;
            function push(value) {
                messages.push(value);
                wake?.();
            }
            stops.push(sdk.onSnapshot(ref, { includeMetadataChanges: true }, snap => {
                if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
                push(snap.docs ? rows(snap) : snap.data());
            }, error => push(error)));
            return async () => {
                if (!messages.length) await new Promise(resolve => { wake = resolve; });
                return messages.shift();
            };
        }
        const live = view('live');
        const base = { ...fixture, [gamePath]: { ...approvedGame, status: 'final' } };
        const cases = {
            release: { [releasePath]: { enabled: false } },
            membership: { 'teams/t1': { ...team, teamPermissions: {} } },
            config: { [configPath]: { ...approvedConfig, columns: [] } },
            reset: { [gamePath]: { ...base[gamePath], liveResetEventId: 'r' } },
            instance: { [gamePath]: { ...base[gamePath], standardInstanceId: 'i2' } },
            rollover: publish(),
            active: { [gamePath]: approvedGame }
        };
        const current = doc(db, headPath);
        for (const offline of [false, true]) for (const [label, changes] of Object.entries(cases)) {
            await seed(base);
            try {
                const readHead = watch(current);
                const watched = label === 'active' ? ['live'] : kinds;
                const readers = watched.map(kind => watch(target(db, view(kind))));
                expect(await readHead()).toEqual(head);
                for (const [i, read] of readers.entries()) {
                    expect(await read()).toEqual([['one', { kind: watched[i] }]]);
                }
                if (offline) await disableNetwork(db);
                await seed(changes);
                if (offline) await enableNetwork(db);
                const rollover = label === 'rollover';
                const active = label === 'active';
                const valid = rollover || active;
                const expected = rollover ? changes[headPath] : head;
                await check(get(client('owner'), headPath), valid || label === 'membership', expected);
                await denied(list(fresh, live));
                // A subsequent write to the old target must not reach this reader.
                await seed({ ...Object.fromEntries(watched.map(kind => [view(kind) + '/one', { late: true }])),
                    [headPath]: expected });
                for (const read of readers) expect(await read(), label).toMatchObject({ code: 'permission-denied' });
                if (rollover) expect(await readHead()).toEqual(expected);
                else if (!active) expect(await readHead(), label).toMatchObject({ code: 'permission-denied' });
                if (!valid) await denied(get(db, headPath));
                await check(get(fresh, live + '/one'), active, { late: true });
                await seed({ ...base, ...publish() });
                expect(await watch(target(db, view('live', next), 20))()).toEqual([['one', { kind: 'live' }]]);
                expect(await get(db, headPath)).toEqual({ ...head, generation: next });
                await denied(list(db, live, 20));
            } finally {
                stops.splice(0).forEach(stop => stop());
                if (offline) await enableNetwork(db);
            }
        }
    }, 120000);
});
