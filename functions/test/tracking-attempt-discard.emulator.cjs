'use strict';

require('./resource-packets-network-guard.cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const admin = require('firebase-admin');
const { Firestore, Timestamp, FieldValue, FieldPath } = require('firebase-admin/firestore');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInAnonymously, signInWithCustomToken, signInWithEmailAndPassword } = require('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');

const { createDiscardTrackingAttempt } = require('../tracking-attempt-discard.cjs');
const { createVerifiedEmailSensitiveActionGuard } = require('../verified-email-policy.cjs');
const { HttpsError } = require('firebase-functions/v1/https');

const projectId = 'demo-allplays';
const host = '127.0.0.1';
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, host + ':8480');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, host + ':9499');

async function run() {
  const hub = await fetch('http://' + host + ':4501/emulators');
  assert.equal(hub.ok, true);
  const emulators = await hub.json();
  for (const [name, port] of Object.entries({ auth: 9499, firestore: 8480, functions: 5401 })) {
    assert.equal(emulators[name].host, host);
    assert.equal(emulators[name].port, port);
  }
  const scope = 'preview-' + randomUUID();
  const app = admin.initializeApp({ projectId, credential: {
    getAccessToken: async () => ({ access_token: 'local-emulator-only', expires_in: 3600 })
  } }, scope);
  const auth = app.auth();
  const db = new Firestore({ projectId });
  const clients = [], uids = [], owned = new Map();
  const team = db.doc('teams/' + scope);
  const game = team.collection('games').doc('fixture');
  const sibling = team.collection('games').doc('other');
  const request = { teamId: team.id, gameId: game.id, mode: 'preview' };
  const base = { date: Timestamp.fromMillis(1800000000000), isHome: false };
  const create = async (ref, data) => {
    await ref.create(data);
    owned.set(ref.path, ref);
    return ref;
  };
  function client(role) {
    const sdk = initializeApp({ projectId, apiKey: 'local-only', appId: 'local-only' }, scope + '-' + role);
    clients.push(sdk);
    const identity = getAuth(sdk);
    connectAuthEmulator(identity, 'http://' + host + ':9499', { disableWarnings: true });
    const fns = getFunctions(sdk);
    connectFunctionsEmulator(fns, host, 5401);
    return { identity, async call(data = request, name = 'discardTrackingAttempt') {
      return (await httpsCallable(fns, name, { timeout: 30000 })(data)).data;
    } };
  }
  const address = (role) => scope + '-' + role + '@preview.invalid';
  async function actor(role, verified = true) {
    const password = 'local-emulator-fixture';
    const user = await auth.createUser({ uid: scope + '-' + role, email: address(role), password, emailVerified: verified });
    uids.push(user.uid);
    const sdk = client(role);
    await signInWithEmailAndPassword(sdk.identity, address(role), password);
    return { ...sdk, uid: user.uid };
  }
  // Verify data and update versions across the whole isolated fixture, even if a callable creates an unexpected row.
  async function snapshot(root) {
    const out = [];
    async function visit(parent) {
      for (const c of await parent.listCollections()) {
        for (const doc of await c.listDocuments()) {
          const row = await doc.get();
          if (row.exists) out.push([doc.path, row.updateTime, row.data()]);
          await visit(doc);
        }
      }
    }
    const rootDoc = await root.get();
    out.push([root.path, rootDoc.updateTime, rootDoc.data()]);
    await visit(root);
    return out.sort(([a], [b]) => a.localeCompare(b));
  }
  const deny = (call, code) => assert.rejects(call, { code: 'functions/' + code });
  const empty = async (a) => assert.deepEqual(await a.call(), { result: 'empty' });
  async function ready(a, homeScore = 0, awayScore = 0, priorEpoch = '') {
    const result = await a.call();
    assert.match(result.resetId, /^discard-[a-f0-9-]{36}-[a-f0-9]{64}-[a-f0-9]{16}$/);
    assert.match(result.revision, /^[a-f0-9]{64}$/);
    assert.deepEqual(result, { result: 'ready', resetId: result.resetId, revision: result.revision, priorEpoch, homeScore, awayScore });
    return result;
  }
  async function erase(ref) {
    await ref.delete();
    owned.delete(ref.path);
  }
  async function unchanged(work) {
    const before = await snapshot(team);
    await work();
    assert.deepEqual(await snapshot(team), before);
  }
  async function seed(book, count, data) {
    // New documents only; record custody after the atomic batch succeeds.
    const collection = book === 'statTrackerConfigs' ? team.collection(book) : game.collection(book);
    const batch = db.batch();
    const rows = Array.from({ length: count }, (_, i) => collection.doc('row-' + String(i).padStart(3, '0')));
    for (const ref of rows) batch.create(ref, data);
    await batch.commit();
    for (const ref of rows) owned.set(ref.path, ref);
    return rows;
  }
  async function clear(rows) {
    const batch = db.batch();
    for (const row of rows) batch.delete(row);
    await batch.commit();
    for (const row of rows) owned.delete(row.path);
  }
  try {
    const owner = await actor('owner');
    const emailAdmin = await actor('email-admin');
    const global = await actor('global');
    const coach = await actor('coach');
    const noEmail = client('uid-only');
    const noEmailUid = scope + '-uid-only';
    await auth.createUser({ uid: noEmailUid });
    uids.push(noEmailUid);
    await signInWithCustomToken(noEmail.identity, await auth.createCustomToken(noEmailUid));
    const deniedActors = [];
    for (const role of ['assistant', 'other-coach', 'helper', 'rsvp', 'parent', 'second-parent', 'player', 'official', 'newcomer']) {
      const a = await actor(role);
      deniedActors.push(a);
      await create(db.doc('users/' + a.uid), {
        role,
        ...(role.includes('parent') ? { parentTeamIds: [team.id], parentPlayerKeys: [team.id + '::child'] } : {}),
        ...(role === 'player' ? { playerTeamIds: [team.id] } : {})
      });
      if (role === 'rsvp') await create(game.collection('rsvps').doc(a.uid), { userId: a.uid, status: 'attending' });
    }
    const unverified = await actor('unverified', false);
    const visitor = client('visitor');
    const anon = client('anonymous');
    const signedIn = await signInAnonymously(anon.identity);
    uids.push(signedIn.user.uid);
    const grants = { ownerId: owner.uid, adminEmails: [address('email-admin'), address('unverified')],
      teamPermissions: { scorekeeping: { mode: 'selected', memberIds: [coach.uid, deniedActors[2].uid] } } };
    await create(team, grants);
    await create(game, base); // Raw legacy game has no redundant IDs or scores.
    await create(sibling, { ...base, homeScore: 2, awayScore: 1 });
    await create(db.doc('users/' + global.uid), { isAdmin: true });
    await create(db.doc('users/' + coach.uid), { role: 'coach' });
    await unchanged(async () => {
      for (const mode of ['preview', 'commit', 'verify', 'unrecognized']) {
        for (const data of [{ ...request, mode }, { mode, teamId: ['malformed'] }]) {
          await deny(visitor.call(data, 'dormantDiscardTrackingAttempt'), 'unavailable');
        }
      }
      for (const mode of ['commit', 'verify']) await deny(visitor.call({ mode }), 'unavailable');
      for (const a of [owner, emailAdmin, global]) await empty(a);
      for (const a of [visitor, anon]) await deny(a.call(), 'unauthenticated');
      for (const a of [coach, unverified, ...deniedActors]) await deny(a.call(), 'permission-denied');
      for (const patch of [{ uid: owner.uid }, { teamId: 'teams/' + team.id }, { gameId: 'shared_test' }]) {
        await deny(owner.call({ ...request, ...patch }), 'invalid-argument');
      }
    });
    await team.set({ ownerId: noEmailUid });
    await unchanged(() => empty(noEmail));
    await team.set({ ownerEmailLower: address('owner') });
    await unchanged(() => empty(owner));
    await team.set(grants);
    // Hold a real Admin grant snapshot across a live identity change.
    const token = await owner.identity.currentUser.getIdToken();
    const context = { auth: { uid: owner.uid, token: await auth.verifyIdToken(token) } };
    let afterGrantRead;
    const hits = [];
    const facade = {
      doc: db.doc.bind(db), collection: db.collection.bind(db), runTransaction: db.runTransaction.bind(db),
      async getAll(...refs) {
        const snapshots = await db.getAll(...refs);
        hits.push('fresh-versions');
        const hook = afterGrantRead;
        afterGrantRead = undefined;
        await hook?.();
        return snapshots;
      }
    };
    const injected = createDiscardTrackingAttempt({
      enabled: true, firestore: facade, documentId: () => FieldPath.documentId(), HttpsError,
      getAuth: () => ({ getUser(uid) { hits.push('live-auth'); return auth.getUser(uid); } }),
      assertSensitiveEmailVerified: createVerifiedEmailSensitiveActionGuard({ firestore: db, HttpsError })
    });
    // The two checks evidence point-in-time authority; a later write is not prevented.
    afterGrantRead = () => auth.updateUser(owner.uid, { disabled: true });
    await unchanged(() => assert.rejects(injected(request, context), { code: 'unauthenticated' }));
    assert.deepEqual(hits.slice(-2), ['fresh-versions', 'live-auth']);
    await auth.updateUser(owner.uid, { disabled: false });
    assert.deepEqual(await injected(request, context), { result: 'empty' });
    // Independent lifecycle markers, board shapes, links and ID mismatches.
    for (const patch of [{ status: ' fInAl ' }, { liveStatus: 'FiNaL' }, { id: 'other' }, { gameId: 'other' },
      { teamId: 'other' }, { opponentTeamId: sibling.id }, { isSharedGame: true }, { trackingEngine: 'diamond-v2' },
      { trackingEngine: ' standard' }, { homeScore: 0 }, { homeScore: '0', awayScore: 0 },
      { status: false }, { liveLineup: { onCourt: ['a'], bench: [42] } }, { liveBaseballState: {} }, { scoreOrientation: 'team-opponent' }, { statTrackerConfigId: 'missing' },
      { liveResetAt: new Date(1000).toISOString() }, { liveResetEventId: 'no-proof' },
      { liveLineup: { onCourt: ['a'], bench: ['a'] } },
      { liveStartedAt: Timestamp.fromMillis(Date.now() + 600000) },
      { trackingStartedAt: Date.now() + 600000 }]) {
      await game.set({ ...base, ...patch });
      await unchanged(() => deny(owner.call(), 'failed-precondition'));
    }
    await game.set({ ...base, homeScore: 0, awayScore: 1, teamScore: 1, opponentScore: 0, scoreOrientation: 'venue' });
    await unchanged(async () => {
      const first = await ready(owner, 0, 1);
      assert.notEqual(first.resetId, (await ready(owner, 0, 1)).resetId);
    });
    for (const patch of [{ liveClockMs: 1 }, { gameClockMs: 1 }, { period: 'Q1', clock: 9300 }, { period: 'Q2' }, { currentPeriod: 'Q2' },
      { liveClockPeriod: 'Q2' }, { liveStatus: 'live' }, { liveHasData: true }, { liveClockRunning: true },
      { opponentStats: { a: { number: 44, retiredCount: -1 } } }, { sport: 'volleyball', servingTeam: 'away' }]) {
      await game.set({ ...base, ...patch });
      await unchanged(() => ready(owner));
    }
    await game.set({ ...base, period: 'Q1', liveClockMs: 0, clock: 9300 });
    await unchanged(() => empty(owner));
    await game.set({ ...base, period: 'Q1', clock: 'malformed' });
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await game.set({ ...base, liveLineup: { onCourt: ['a'], bench: ['b'] } });
    await unchanged(() => ready(owner));
    await game.set({ ...base, liveLineup: { onCourt: [], bench: ['b'] } });
    await unchanged(() => empty(owner));
    await game.set({ ...base, opponentStats: { a: { number: 44 } } });
    await unchanged(() => empty(owner));
    const old = Date.now() - 10000;
    const { buildTrackerEventDocument } = await import('../../apps/app/src/lib/statTrackingEvent.ts');
    const sparse = { type: 'stat', playerId: 'a', stat: 'FOUL', value: 1, period: 'Q1', createdAt: Timestamp.fromMillis(old) };
    for (const [book, data] of [
      ['events', buildTrackerEventDocument({ text: 'Start', timestamp: old, period: null }, { uid: owner.uid })],
      ['events', { type: 'stat', timestamp: Timestamp.fromMillis(old), text: 'Foul', statKey: 'foul', value: 1 }],
      ['aggregatedStats', { playerNumber: '44', participated: true, stats: {} }],
      ['privatePlayerStats', { stats: { retired: -1 } }],
      ['liveEvents', sparse], ['liveEvents', { type: 'log_remove', description: 'Removed a stat', createdAt: old }],
      ['liveEvents', { ...sparse, statKey: 'foul', value: -1, liveStatsVersion: 1, liveStatsEpoch: '', period: null, gameClockMs: 0 }],
      ['liveEvents', { ...sparse, createdAt: FieldValue.serverTimestamp() }]
    ]) {
      const row = await create(game.collection(book).doc('evidence'), data);
      await unchanged(() => ready(owner));
      await erase(row);
    }

    const catalog = team.collection('statTrackerConfigs');
    const a = await create(catalog.doc('a'), { name: 'A', baseType: 'soccer', columns: ['GOALS'], periods: ['H1', 'H2'] });
    const b = await create(catalog.doc('b'), { name: 'B', baseType: 'soccer', columns: ['GOALS'], periods: ['First', 'Next'] });
    await game.set({ ...base, sport: 'soccer', statTrackerConfigId: b.id, period: 'First' });
    await unchanged(() => empty(owner));
    await b.update({ id: null });
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await b.update({ id: FieldValue.delete() });
    await unchanged(() => empty(owner));
    await clear([a, b]);

    const logs = game.collection('events');
    const finishLog = { text: 'Point', gameTime: '0:00', period: 'Set 1', timestamp: old, type: 'volleyball',
      playerId: null, statKey: null, value: null, isOpponent: false, createdBy: owner.uid };
    const log = await create(logs.doc('finish-log-000001'), finishLog);
    await game.set({ ...base, sport: 'basketball' });
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await game.set({ ...base, sport: 'volleyball' });
    await unchanged(() => ready(owner));
    for (const type of ['baseball', 'football_play', 'football_score']) {
      await log.update({ type });
      await unchanged(() => deny(owner.call(), 'failed-precondition'));
    }
    await log.set(buildTrackerEventDocument({ text: 'Foul', timestamp: Date.now() + 60000,
      undoData: { type: 'foul' } }, { uid: owner.uid }));
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await game.set({ ...base, sport: 'basketball', liveStatus: 'live' });
    await log.set({ ...finishLog, text: 'Foul', period: '', type: 'stat', playerId: 'a', statKey: 'fouls', value: 1 });
    await unchanged(() => ready(owner));
    await log.update({ period: ' ' });
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await erase(log);

    const eventRef = game.collection('liveEvents');
    await game.set({ ...base, sport: 'basketball' });
    const undo = await create(eventRef.doc('sport-evidence'), {
      type: 'undo', description: 'Undo', createdAt: old, period: 'Set 1', gameClockMs: 0,
      sport: 'volleyball', servingTeam: 'away', homeScore: 0, awayScore: 0
    });
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await game.set({ ...base, sport: 'volleyball' });
    await unchanged(() => ready(owner));
    await erase(undo);
    const claimedReset = 'occupied-reset-id';
    await game.set({ ...base, liveResetAt: old - 1, liveResetEventId: claimedReset });
    const occupied = await create(eventRef.doc(claimedReset), sparse);
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await erase(occupied);
    await unchanged(() => empty(owner));
    await game.set({ ...base, sport: 'volleyball' });
    const { applyVolleyballServeOutcome } = await import('../../js/live-scorekeeping-volleyball.js');
    const point = await create(eventRef.doc('point'), { ...applyVolleyballServeOutcome({}, 'ace'),
      type: 'volleyball', createdAt: old, gameClockMs: 0 });
    await unchanged(() => ready(owner));
    await point.update({ sideOut: true });
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await point.update({ sideOut: false });
    await unchanged(() => ready(owner));
    await erase(point);
    const liveResetId = 'classic-live-reset';
    await game.set({ ...base, liveResetAt: Timestamp.fromMillis(old), liveResetEventId: liveResetId,
      liveLineup: { onCourt: [], bench: ['b'] } });
    const resetMarker = await create(eventRef.doc(liveResetId), {
      type: 'reset', eventId: liveResetId, period: 'Q1', gameClockMs: 0, homeScore: 0, awayScore: 0,
      onCourt: [], bench: ['b'], createdAt: FieldValue.serverTimestamp()
    });
    await unchanged(() => empty(owner));
    const nextPlay = await create(eventRef.doc('after-reset'), {
      ...sparse, createdAt: Timestamp.fromMillis(old + 1), liveStatsVersion: 1, liveStatsEpoch: 'id:' + liveResetId
    });
    await unchanged(() => ready(owner, 0, 0, 'id:' + liveResetId));
    const latestEvidenceMs = Math.max((await resetMarker.get()).createTime.toMillis(),
      (await nextPlay.get()).createTime.toMillis());
    const secondReset = Math.floor(latestEvidenceMs) + 1;
    if (Date.now() <= secondReset) await new Promise((resolve) => setTimeout(resolve, secondReset - Date.now() + 2));
    await game.set({ ...base, liveResetAt: secondReset, liveResetEventId: 'standard-reset' });
    await unchanged(() => empty(owner));
    const current = await create(eventRef.doc('after-standard-reset'), {
      ...sparse, createdAt: FieldValue.serverTimestamp(), liveStatsVersion: 1, liveStatsEpoch: 'id:standard-reset'
    });
    await unchanged(() => ready(owner, 0, 0, 'id:standard-reset'));
    await clear([resetMarker, nextPlay, current]);

    const { buildTrackLiveResetUpdate, runTrackLiveResetPersistence } = await import('../../js/track-live-state.js');
    const earlyResetId = 'track-live-reset';
    const scoreRequestedAt = Date.now() - 1000;
    const hubScore = { type: 'score_update', homeScore: 1, awayScore: 0, createdAt: scoreRequestedAt };
    const beforeReset = await create(eventRef.doc('score-before-reset'), hubScore);
    let earlyMarker;
    const delayedScore = eventRef.doc('delayed-score');
    await runTrackLiveResetPersistence({
      createResetEventId: () => earlyResetId,
      publishResetEvent: async ({ resetEventId }) => {
        earlyMarker = await create(eventRef.doc(resetEventId), {
          type: 'reset', eventId: resetEventId, period: 'Q1', gameClockMs: 0,
          homeScore: 0, awayScore: 0, createdAt: FieldValue.serverTimestamp()
        });
        // Hub commits the backdated broadcast and game score together.
        await db.batch().create(delayedScore, hubScore).update(game, { homeScore: 1 }).commit();
        owned.set(delayedScore.path, delayedScore);
      },
      updateResetState: ({ resetEventId }) => game.update(buildTrackLiveResetUpdate({
        currentGame: { opponent: 'Demo opponent' }, period: 'Q1',
        liveResetEventId: resetEventId, liveResetAt: FieldValue.serverTimestamp()
      })),
      logWarn: (message, error) => { throw error; },
      logError: (message, error) => { throw error; }
    });
    const markerMs = Math.floor((await earlyMarker.get()).get('createdAt').toMillis());
    const boundaryMs = Math.floor((await game.get()).get('liveResetAt').toMillis());
    assert.ok(scoreRequestedAt < markerMs);
    assert.ok(Math.floor((await beforeReset.get()).createTime.toMillis()) < markerMs);
    const delayedMs = Math.floor((await delayedScore.get()).createTime.toMillis());
    assert.ok(markerMs <= delayedMs && delayedMs < boundaryMs);
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await erase(delayedScore);
    await unchanged(() => empty(owner));
    const afterReset = await create(eventRef.doc('score-after-reset'), {
      ...hubScore, createdAt: FieldValue.serverTimestamp()
    });
    await unchanged(() => ready(owner, 0, 0, 'id:' + earlyResetId));
    await clear([beforeReset, earlyMarker, afterReset]);

    const retired = await create(eventRef.doc('retired'), { ...sparse, createdAt: Timestamp.fromMillis(old) });
    const resetAt = Timestamp.fromMillis(Date.now() - 1000);
    // Use a boundary later than the independent Admin creation of the retired row.
    // A future wall clock is unnecessary: wait on an SDK server stamp after creation.
    const retiredVersion = (await retired.get()).createTime.toMillis();
    const boundary = Math.floor(retiredVersion) + 1;
    if (Date.now() <= boundary) await new Promise((resolve) => setTimeout(resolve, boundary - Date.now() + 2));
    await game.set({ ...base, liveResetAt: Timestamp.fromMillis(boundary) });
    await unchanged(() => empty(owner));
    const late = await create(eventRef.doc('late'), { ...sparse, createdAt: resetAt });
    await unchanged(() => deny(owner.call(), 'failed-precondition'));
    await erase(late);
    await erase(retired);
    await game.set(base);
    {
      const totals = await seed('aggregatedStats', 225, { stats: {} });
      const privateRows = await seed('privatePlayerStats', 225, { stats: { f: 1 } });
      await unchanged(() => ready(owner));
      const extraTotal = await create(game.collection('events').doc('overflow'), { timestamp: old, text: 'A' });
      await unchanged(() => deny(owner.call(), 'resource-exhausted'));
      await erase(extraTotal);
      await clear(totals);
      await clear(privateRows);

      const plays = await seed('liveEvents', 450, sparse);
      await unchanged(() => ready(owner));
      await plays.at(-1).update({ createdAt: FieldValue.delete() });
      await unchanged(() => deny(owner.call(), 'failed-precondition'));
      const extraPlay = await create(game.collection('liveEvents').doc('overflow'), sparse);
      await unchanged(() => deny(owner.call(), 'resource-exhausted'));
      await erase(extraPlay);
      await clear(plays);

      const configs = await seed('statTrackerConfigs', 200, { name: 'Classic', columns: [''] });
      const unnamed = await create(team.collection('statTrackerConfigs').doc('unnamed'), { columns: [] });
      await unchanged(() => empty(owner));
      const extraConfig = await create(team.collection('statTrackerConfigs').doc('overflow'), { name: 'Classic' });
      await unchanged(() => deny(owner.call(), 'resource-exhausted'));
      await erase(extraConfig);
      for (const name of ['', null]) {
        await configs.at(-1).update({ name });
        await unchanged(() => deny(owner.call(), 'failed-precondition'));
      }
      await clear(configs);
      await erase(unnamed);
    }
    await auth.updateUser(owner.uid, { disabled: true });
    await unchanged(() => deny(owner.call(), 'unauthenticated'));
  } finally {
    const outcomes = await Promise.allSettled([
      ...Array.from(owned.values()).map((ref) => ref.delete()),
      ...uids.map((uid) => auth.deleteUser(uid)),
      ...clients.map((sdk) => deleteApp(sdk))
    ]);
    await db.terminate();
    await app.delete();
    assert.deepEqual(outcomes.filter(({ status }) => status !== 'fulfilled').map(({ status }) => status), []);
  }
}

test('T1–T4: registered preview, current authority, exact evidence and no writes', { timeout: 360000 }, async () => {
  await run();
  await run();
});
