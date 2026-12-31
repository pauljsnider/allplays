'use strict';

require('./resource-packets-network-guard.cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { randomUUID } = require('node:crypto');
const admin = require('firebase-admin');
const { Firestore, Timestamp, FieldValue, FieldPath } = require('firebase-admin/firestore');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInAnonymously, signInWithCustomToken, signInWithEmailAndPassword } = require('firebase/auth');
const { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, runTransaction, serverTimestamp } =
  require('firebase/firestore/lite');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');

const { createDiscardTrackingAttempt } = require('../tracking-attempt-discard.cjs');
const { createVerifiedEmailSensitiveActionGuard } = require('../verified-email-policy.cjs');
const { HttpsError } = require('firebase-functions/v1/https');

const projectId = 'demo-allplays';
const host = '127.0.0.1';
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, host + ':8480');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, host + ':9499');

// Hydrate the same JSON envelope consumed by the v1 Firestore trigger, without
// losing SDK value types or the nanoseconds on either write version.
function triggerChange(before, after) {
  const { snapshotConstructor, beforeSnapshotConstructor } = require('firebase-functions/v1/firestore');
  const iso = (stamp) => new Date(stamp.seconds * 1000).toISOString().slice(0, 19) +
    '.' + String(stamp.nanoseconds).padStart(9, '0') + 'Z';
  const value = (data) => {
    if (data instanceof Timestamp) return { timestampValue: iso(data) };
    if (data === null) return { nullValue: null };
    if (typeof data === 'number') return { integerValue: String(data) };
    if (typeof data === 'boolean') return { booleanValue: data };
    if (typeof data === 'string') return { stringValue: data };
    if (Array.isArray(data)) return { arrayValue: { values: data.map(value) } };
    return { mapValue: { fields: fields(data) } };
  };
  const fields = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)]));
  const name = 'projects/' + projectId + '/databases/(default)/documents/' + after.ref.path;
  const envelope = (snap) => ({
    name, createTime: iso(snap.createTime), updateTime: iso(snap.updateTime), fields: fields(snap.data())
  });
  const event = { context: { resource: { name } }, data: { oldValue: envelope(before), value: envelope(after) } };
  return { before: beforeSnapshotConstructor(event), after: snapshotConstructor(event) };
}

async function assertResetHandlersQuiet(before, reset, marker, receipt, context) {
  const { loadNotificationInternals } = require('./send-category-notification-test-helpers.cjs');
  let reads = 0;
  const { moduleExports, env, cleanup } = loadNotificationInternals({
    teamId: context.params.teamId,
    readDiscardReceipt(path) { assert.equal(path, receipt.ref.path); reads++; return receipt; }
  });
  try {
    const change = triggerChange(before, reset);
    assert.ok(change.after.updateTime.isEqual(reset.updateTime));
    assert.ok(change.after.get('liveResetAt').isEqual(receipt.get('createdAt')));
    assert.equal(await moduleExports.notifyGameUpdated(change, context), null);
    assert.equal(await moduleExports.notifyGameUpdated(change, context), null);
    assert.equal(reads, 2);
    assert.equal(await moduleExports.notifyLiveEventCreated(marker, context), null);
    assert.equal(await moduleExports.notifyOpenOfficiatingSlots(change, context), null);
    for (const effects of [env.messagingCalls, env.inboxWrites, env.auditWrites]) assert.equal(effects.length, 0);
    assert.equal(env.counts.dedupTransactions, 0);
    assert.equal(env.counts.teamDocGets, 0);
  } finally {
    cleanup();
  }
}

function nextScoreWriter(db) {
  // Exercise the exact web/native shared transaction path with the SDK pointed
  // at this emulator; never import the production Firebase bootstrap.
  const source = readFileSync(require.resolve('../../apps/app/src/lib/scheduleService.ts'), 'utf8');
  const declaration = (start, end) => {
    const from = source.indexOf(start);
    const until = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && until > from);
    return source.slice(from, until).replace(/^export /, '');
  };
  const code = stripTypeScriptTypes([
    declaration('function compactString(', 'function normalizeRsvpDisplayName('),
    declaration('export function normalizeGameScoreValue(', 'function formatCancelledGameDate('),
    declaration('export async function adjustGameScore(', 'export async function completeGameWrapupForApp(')
  ].join('\n'));
  return new Function('db', 'doc', 'runTransaction', 'isNativeRuntime', 'invalidateParentScheduleCaches',
    code + '\nreturn adjustGameScore;')(db, doc, runTransaction, () => false, () => {});
}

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
    const clientDb = getFirestore(sdk);
    connectFirestoreEmulator(clientDb, host, 8480);
    const fns = getFunctions(sdk);
    connectFunctionsEmulator(fns, host, 5401);
    return { identity, clientDb, async call(data = request, name = 'discardTrackingAttempt') {
      const callsite = new Error('Callable test invocation');
      try {
        return (await httpsCallable(fns, name, { timeout: 30000 })(data)).data;
      } catch (error) {
        error.stack += '\n' + callsite.stack;
        throw error;
      }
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
    await create(db.doc('users/' + coach.uid), { role: 'coach', isAdmin: false });
    await unchanged(async () => {
      for (const mode of ['preview', 'commit', 'verify', 'unrecognized']) {
        for (const data of [{ ...request, mode }, { mode, teamId: ['malformed'] }]) {
          await deny(visitor.call(data, 'dormantDiscardTrackingAttempt'), 'unavailable');
        }
      }
      for (const mode of ['commit', 'verify']) await deny(visitor.call({ mode }), 'invalid-argument');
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
    let interruptCommit;
    const hits = [];
    const facade = {
      doc: db.doc.bind(db), collection: db.collection.bind(db),
      async runTransaction(work) {
        const result = await db.runTransaction(async (tx) => {
          const value = await work(tx);
          if (interruptCommit === 'before') throw new Error('Controlled interruption before commit');
          return value;
        });
        if (interruptCommit === 'after') throw new Error('Controlled interruption after commit');
        return result;
      },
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
    const discard = async (actor, mode, { result, ...confirmation }) =>
      actor.call({ ...request, mode, ...confirmation });
    const discardFixture = { ...base, visibility: 'public', status: 'live', homeScore: 0, awayScore: 1, scoreOrientation: 'venue',
      period: 'Q2', currentPeriod: 'Q2', gameClockMs: 900,
      teamScore: 1, opponentScore: 0, score: { home: 0, away: 1 },
      liveLineup: { onCourt: ['starter'], bench: ['reserve'] },
      opponentStats: { a: { number: 44, id: 'a', photoUrl: null, fouls: 1 } } };
    await game.set(discardFixture);
    const mutableRows = await Promise.all([
      create(game.collection('events').doc('discard-case'), { text: 'Foul', timestamp: Date.now() - 2000, period: 'Q2' }),
      create(game.collection('aggregatedStats').doc('discard-case'), { participated: true, stats: {} }),
      create(game.collection('privatePlayerStats').doc('discard-case'), { stats: { fouls: 1 } })
    ]);
    const markerlessStamp = Date.now() - 5000;
    await game.update({ liveResetEventId: 'previous-classic', liveResetAt: markerlessStamp });
    const retainedPoint = await create(game.collection('liveEvents').doc('retained-hub-point'), {
      type: 'score_update', homeScore: 0, awayScore: 1, createdAt: markerlessStamp + 1,
      liveStatsVersion: 1, liveStatsEpoch: 'id:previous-classic'
    });
    const publicGameRef = doc(visitor.clientDb, game.path);
    const publicPointRef = doc(visitor.clientDb, retainedPoint.path);
    await assert.rejects(getDoc(publicGameRef), { code: 'permission-denied' });
    assert.equal((await getDoc(publicPointRef)).data().type, 'score_update');
    const retiredBefore = await retainedPoint.get();
    const savedBefore = await game.get();
    const confirmed = await ready(owner, 0, 1, 'id:previous-classic');
    const marker = game.collection('liveEvents').doc(confirmed.resetId);
    const receipt = db.collection('trackingDiscardReceipts').doc(confirmed.resetId);
    const siblingBefore = await sibling.get();
    for (const collision of [marker, receipt]) {
      await create(collision, { control: true });
      await unchanged(() => deny(discard(owner, 'commit', confirmed), 'aborted'));
      assert.deepEqual((await collision.get()).data(), { control: true });
      await erase(collision);
    }
    owned.set(marker.path, marker);
    owned.set(receipt.path, receipt);
    for (const actor of [coach, unverified, ...deniedActors]) {
      await deny(discard(actor, 'commit', confirmed), 'permission-denied');
      await deny(discard(actor, 'verify', confirmed), 'permission-denied');
    }
    await deny(discard(global, 'commit', confirmed), 'aborted');
    await deny(discard(owner, 'verify', confirmed), 'aborted');
    const { result: _ready, ...confirmation } = confirmed;
    const commitRequest = { ...request, ...confirmation, mode: 'commit' };
    interruptCommit = 'before';
    await unchanged(() => assert.rejects(injected(commitRequest, context), { code: 'internal' }));
    assert.equal((await receipt.get()).exists, false);
    await deny(discard(owner, 'verify', confirmed), 'aborted');
    interruptCommit = 'after';
    await assert.rejects(injected(commitRequest, context), { code: 'internal' });
    interruptCommit = undefined;
    const [reset, event, proof, other] = await db.getAll(game, marker, receipt, sibling);
    for (const item of [event, proof]) {
      assert.ok(item.createTime.isEqual(reset.updateTime));
      assert.ok(item.updateTime.isEqual(reset.updateTime));
      assert.ok(item.get('createdAt').isEqual(reset.get('liveResetAt')));
    }
    assert.deepEqual(proof.data(), { gamePath: game.path, actorUid: owner.uid,
      tupleDigest: confirmed.resetId.slice(45, 109), createdAt: event.get('createdAt') });
    assert.deepEqual(event.data(), { eventId: marker.id, type: 'reset', createdBy: owner.uid,
      homeScore: 0, awayScore: 0, gameClockMs: 0, period: 'Q1', liveStatsVersion: 1,
      liveStatsEpoch: 'id:' + marker.id, createdAt: proof.get('createdAt') });
    assert.deepEqual(reset.data(), { ...base, visibility: 'public', status: 'scheduled', liveStatus: 'scheduled',
      scoreOrientation: 'venue', homeScore: 0, awayScore: 0, period: 'Q1', currentPeriod: 'Q1',
      liveClockPeriod: 'Q1', gameClockMs: 0, liveClockMs: 0, liveClockRunning: false, liveHasData: false,
      liveLineup: discardFixture.liveLineup, opponentStats: { a: { number: 44, id: 'a', photoUrl: null } },
      liveResetEventId: marker.id, liveClockUpdatedBy: owner.uid, scoreUpdatedBy: owner.uid,
      liveResetAt: proof.get('createdAt'), liveClockUpdatedAt: proof.get('createdAt'), scoreUpdatedAt: proof.get('createdAt') });
    assert.ok(other.updateTime.isEqual(siblingBefore.updateTime));
    const retained = await retainedPoint.get();
    assert.ok(retained.updateTime.isEqual(retiredBefore.updateTime));
    assert.deepEqual(retained.data(), retiredBefore.data());
    await assert.rejects(getDoc(publicGameRef), { code: 'permission-denied' });
    assert.equal((await getDoc(publicPointRef)).data().type, 'score_update');
    assert.equal((await getDoc(doc(visitor.clientDb, marker.path))).data().type, 'reset');
    for (const { clientDb } of [visitor, deniedActors.at(-1), coach, owner, emailAdmin, global]) {
      const protectedDoc = doc(clientDb, receipt.path);
      const refusedPath = 'trackingDiscardReceipts/' + scope + '-refused';
      const attemptedCreate = doc(clientDb, refusedPath);
      owned.set(refusedPath, db.doc(refusedPath));
      for (const work of [() => getDoc(protectedDoc), () => getDocs(collection(clientDb, 'trackingDiscardReceipts')),
        () => setDoc(attemptedCreate, { gamePath: game.path }), () => updateDoc(protectedDoc, { actorUid: 'different' }),
        () => deleteDoc(protectedDoc)]) await assert.rejects(work, { code: 'permission-denied' });
    }
    assert.ok((await receipt.get()).updateTime.isEqual(proof.updateTime));
    for (const ref of mutableRows) assert.equal((await ref.get()).exists, false);
    assert.deepEqual(await discard(owner, 'verify', confirmed), { result: 'verified' });
    await empty(owner);
    await unchanged(() => deny(discard(owner, 'commit', confirmed), 'aborted'));
    const backdated = await create(game.collection('liveEvents').doc('backdated'), {
      type: 'note', text: 'Later write', createdAt: Timestamp.fromMillis(Date.now() - 10000)
    });
    await deny(discard(owner, 'verify', confirmed), 'aborted');
    await erase(backdated);
    await game.update({ homeScore: 0, scoreUpdatedAt: FieldValue.serverTimestamp() });
    assert.ok(!(await game.get()).updateTime.isEqual(reset.updateTime)); // a same-score resave is a new write
    await deny(discard(owner, 'verify', confirmed), 'aborted');
    const backdatedReset = await create(game.collection('liveEvents').doc('backdated-reset'), {
      type: 'reset', eventId: 'backdated-reset', homeScore: 0, awayScore: 0, period: 'Q1', gameClockMs: 0,
      createdAt: Timestamp.fromMillis(Date.now() - 10000)
    });
    await deny(owner.call(), 'failed-precondition');
    await erase(backdatedReset);
    await assertResetHandlersQuiet(savedBefore, reset, event, proof,
      { params: { teamId: team.id, gameId: game.id, eventId: marker.id } });
    const away = await nextScoreWriter(owner.clientDb)(team.id, game.id, { awayScore: 1 }, { uid: owner.uid });
    assert.deepEqual([away.homeScore, away.awayScore, away.shared], [0, 1, false]);
    const { liveStatsMetadata, readLiveStats } = await import('../../js/live-aggregate-stats.js');
    const scored = (await game.get()).data();
    const nextTallyRef = game.collection('aggregatedStats').doc('next-tally');
    owned.set(nextTallyRef.path, nextTallyRef);
    await setDoc(doc(coach.clientDb, nextTallyRef.path), { ...liveStatsMetadata(scored), stats: { fouls: 1 } });
    const newPlayRef = game.collection('liveEvents').doc('first-new-play');
    owned.set(newPlayRef.path, newPlayRef);
    await setDoc(doc(coach.clientDb, newPlayRef.path), { ...liveStatsMetadata(scored),
      period: scored.period, type: 'stat', statKey: 'fouls', playerId: nextTallyRef.id, value: 1,
      homeScore: away.homeScore, awayScore: away.awayScore, createdBy: coach.uid, createdAt: serverTimestamp() });
    assert.deepEqual(readLiveStats((await nextTallyRef.get()).data(), scored), { fouls: 1 });
    const publicView = require('../public-team-api-core.cjs').serializePublicGame({ ...scored, status: 'completed' });
    assert.deepEqual([publicView.teamScore, publicView.opponentScore, publicView.result], [1, 0, 'win']);
    const { getTeamScorePair } = await import('../../js/season-record.js');
    const reportSource = readFileSync(require.resolve('../../game.html'), 'utf8');
    const legacyReport = new Function('getTeamScorePair', reportSource.slice(
      reportSource.indexOf('        function resolveGameReportScoreView('),
      reportSource.indexOf('        function formatMMSS(')) + '\n return resolveGameReportScoreView;')(getTeamScorePair);
    assert.equal(legacyReport(scored).isWin, true);
    assert.equal(legacyReport(scored).teamScore, 1);
    const mapperSource = readFileSync(require.resolve('../../apps/app/src/lib/firestore/mappers.ts'), 'utf8');
    const mapperCode = stripTypeScriptTypes(mapperSource.replace(/^import [\s\S]*?;\n/gm, '').replace(/^export /gm, ''));
    const appReport = new Function('getTeamScorePair', mapperCode + '\n return mapGameReportGameRecord;')(getTeamScorePair);
    const mapped = appReport(scored, game.id);
    assert.deepEqual([mapped.teamScore, mapped.opponentScore], [1, 0]);
    await deny(discard(owner, 'verify', confirmed), 'aborted');
    await deny(discard(owner, 'commit', confirmed), 'aborted');
    assert.deepEqual(readLiveStats((await nextTallyRef.get()).data(), (await game.get()).data()), { fouls: 1 });
    await erase(nextTallyRef); // Simulate the separate Classic reset of mutable totals.
    const legacyAt = Math.max(Date.now(), Math.floor((await newPlayRef.get()).updateTime.toMillis()) + 1);
    if (Date.now() <= legacyAt) await new Promise((resolve) => setTimeout(resolve, legacyAt - Date.now() + 2));
    await game.update({ liveResetEventId: 'second-classic', liveResetAt: legacyAt, homeScore: 0, awayScore: 0, liveLineup: { onCourt: ['next'], bench: [] } });
    const nextConfirmed = await ready(emailAdmin, 0, 0, 'id:second-classic');
    const nextMarker = game.collection('liveEvents').doc(nextConfirmed.resetId);
    const nextReceipt = db.collection('trackingDiscardReceipts').doc(nextConfirmed.resetId);
    owned.set(nextMarker.path, nextMarker);
    owned.set(nextReceipt.path, nextReceipt);
    assert.deepEqual(await discard(emailAdmin, 'commit', nextConfirmed), { result: 'submitted' });
    assert.deepEqual(await discard(emailAdmin, 'verify', nextConfirmed), { result: 'verified' });
    await empty(owner);
    for (const ref of [marker, receipt, retainedPoint, nextMarker, nextReceipt, newPlayRef]) await erase(ref);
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

    for (const [fields, first, serve] of [
      [{ sport: 'volleyball' }, 'Set 1', 'home'],
      [{ sport: 'volleyball', servingTeam: 'away' }, 'Set 1', 'home'],
      [{ sport: 'volleyball', servingTeam: 'home' }, 'Set 1', 'home'],
      [{ sport: 'basketball', servingTeam: 'home', gamePlan: { numPeriods: 2 } }, 'Q1', 'home'],
      [{ sport: 'ice hockey' }, 'P1', undefined],
      [{ gamePlan: { numPeriods: 2, periodPrefix: 'z' } }, 'Z1', undefined],
      [{ numPeriods: 7 }, 'I1', undefined],
      [{ periods: ['Half A', 'Half B'] }, 'Half A', undefined]
    ]) {
      await game.set({ ...base, ...fields, currentPeriod: 'Old', gameClockMs: 1, liveStatus: 'live' });
      const confirmed = await ready(owner);
      const marker = game.collection('liveEvents').doc(confirmed.resetId);
      const receipt = db.collection('trackingDiscardReceipts').doc(confirmed.resetId);
      for (const ref of [marker, receipt]) owned.set(ref.path, ref);
      assert.deepEqual(await discard(owner, 'commit', confirmed), { result: 'submitted' });
      const saved = (await game.get()).data();
      for (const key of ['period', 'currentPeriod', 'liveClockPeriod']) assert.equal(saved[key], first);
      assert.equal((await marker.get()).get('period'), first);
      assert.equal(Object.hasOwn(saved, 'servingTeam'), serve !== undefined);
      assert.equal(saved.servingTeam, serve);
      assert.equal(saved.gameClockMs, 0);
      assert.deepEqual(await discard(owner, 'verify', confirmed), { result: 'verified' });
      for (const ref of [marker, receipt]) await erase(ref);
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
    await game.update({ liveStatus: 'live' });
    const configured = await ready(owner);
    await b.update({ periods: ['First', 'Changed next'] });
    await unchanged(() => deny(discard(owner, 'commit', configured), 'aborted'));
    await b.update({ periods: ['First', 'Next'] });
    const configuredAgain = await ready(owner);
    const configMarker = game.collection('liveEvents').doc(configuredAgain.resetId);
    const configReceipt = db.collection('trackingDiscardReceipts').doc(configuredAgain.resetId);
    for (const ref of [configMarker, configReceipt]) owned.set(ref.path, ref);
    assert.deepEqual(await discard(owner, 'commit', configuredAgain), { result: 'submitted' });
    assert.equal((await game.get()).get('liveClockPeriod'), 'First');
    assert.deepEqual(await discard(owner, 'verify', configuredAgain), { result: 'verified' });
    await b.update({ periods: ['First', 'Changed next'] });
    await deny(discard(owner, 'verify', configuredAgain), 'aborted');
    await clear([a, b, configMarker, configReceipt]);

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
    // The checks below compare whole milliseconds, so what follows a row must get a later one.
    const laterThan = async (ref) => {
      const from = Math.floor((await ref.get()).createTime.toMillis()) + 1;
      if (Date.now() <= from) await new Promise((resolve) => setTimeout(resolve, from - Date.now() + 2));
    };
    await laterThan(beforeReset);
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
        await laterThan(delayedScore);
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
      const maxMutable = await ready(owner);
      const extraTotal = await create(game.collection('events').doc('overflow'), { timestamp: old, text: 'A' });
      await unchanged(() => deny(owner.call(), 'resource-exhausted'));
      await erase(extraTotal);
      // The same IDs restored with new versions do not match the original tuple.
      await totals[0].update({ participated: true });
      await unchanged(() => deny(discard(owner, 'commit', maxMutable), 'aborted'));
      const maxCommit = await ready(owner);
      const maxMarker = game.collection('liveEvents').doc(maxCommit.resetId);
      const maxProof = db.collection('trackingDiscardReceipts').doc(maxCommit.resetId);
      for (const ref of [maxMarker, maxProof]) owned.set(ref.path, ref);
      assert.deepEqual(await discard(owner, 'commit', maxCommit), { result: 'submitted' });
      assert.deepEqual(await discard(owner, 'verify', maxCommit), { result: 'verified' });
      for (const book of ['events', 'aggregatedStats', 'privatePlayerStats']) {
        assert.equal((await game.collection(book).get()).size, 0);
      }
      await clear(totals);
      await clear(privateRows);
      await clear([maxMarker, maxProof]);
      await game.set(base);

      const plays = await seed('liveEvents', 450, sparse);
      const maxBroadcast = await ready(owner);
      const boundMarker = game.collection('liveEvents').doc(maxBroadcast.resetId);
      const boundProof = db.collection('trackingDiscardReceipts').doc(maxBroadcast.resetId);
      for (const ref of [boundMarker, boundProof]) owned.set(ref.path, ref);
      assert.deepEqual(await discard(owner, 'commit', maxBroadcast), { result: 'submitted' });
      assert.deepEqual(await discard(owner, 'verify', maxBroadcast), { result: 'verified' });
      const tooMuch = await create(game.collection('liveEvents').doc('other-after-limit'), sparse);
      await deny(discard(owner, 'verify', maxBroadcast), 'resource-exhausted');
      await erase(tooMuch);
      await clear([boundMarker, boundProof]);
      await game.set(base);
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

test('T1–T6/T8: registered preview, commit and verify, exact storage and unchanged rules', { timeout: 360000 }, async () => {
  // The v1 snapshot parser requires an Admin SDK credential class even though
  // it only deserializes the event and never makes a request.
  const sdkApp = admin.initializeApp({ projectId });
  try {
    await run();
    await run();
  } finally {
    await sdkApp.delete();
  }
});
