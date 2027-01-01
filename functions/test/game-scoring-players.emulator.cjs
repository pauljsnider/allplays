'use strict';

require('./resource-packets-network-guard.cjs');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const admin = require('firebase-admin');
const { Firestore } = require('firebase-admin/firestore');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, signOut, connectAuthEmulator, signInWithEmailAndPassword } = require('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
const { getFirestore, connectFirestoreEmulator, collection, doc, getDocs, getDoc, setDoc, setLogLevel, terminate, getDocFromServer } = require('firebase/firestore');

setLogLevel('error');
const projectId = 'demo-allplays';
const loopback = '127.0.0.1';
if (process.env.GCLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== loopback + ':8480'
    || process.env.FIREBASE_AUTH_EMULATOR_HOST !== loopback + ':9499') {
  throw new Error('Real isolated scoring emulators required; tests must not skip');
}

test('T5–T6/T8–T9: registered scoring callable, current grants, exact roster, and unchanged private directory rules', { timeout: 110000 }, async () => {
  const entry = readFileSync(require.resolve('../index.js'), 'utf8');
  assert.match(entry, /^exports\.getGameScoringPlayers = require\('\.\/game-scoring-players-callable\.cjs'\)\.registerGameScoringPlayers\(functions\.https, firestore\);$/m);
  const app = admin.initializeApp({ projectId, credential: {
    getAccessToken: async () => ({ access_token: 'local-emulator-only', expires_in: 3600 })
  } });
  const db = new Firestore({ projectId });
  const auth = app.auth();
  const clients = [];
  const uids = [];
  const roles = ['coach', 'assistant', 'parent', 'second-parent', 'player', 'helper', 'other-coach', 'newcomer', 'admin'];
  const actors = {};
  const team = db.doc('teams/scoring');
  const opponent = db.doc('teams/opponent');
  const game = team.collection('games').doc('fixture');
  const players = team.collection('players');
  const base = role => game.collection('rsvps').doc(role);
  const refs = [team, opponent];
  const setGrant = (mode, memberIds = []) => team.update({ teamPermissions: { scorekeeping: { mode, memberIds } } });
  function client(role) {
    const app = initializeApp({ projectId, apiKey: 'local-only', appId: 'local-only' }, role);

    const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://' + loopback + ':9499', { disableWarnings: true });
    const fs = getFirestore(app);
    clients.push({ fs, app });
    connectFirestoreEmulator(fs, loopback, 8480);
    const functions = getFunctions(app);
    connectFunctionsEmulator(functions, loopback, 5401);
    const scoring = httpsCallable(functions, 'getGameScoringPlayers', { timeout: 15000 });
    for (const service of [auth, fs, functions]) assert.equal(service.app, app);
    const context = httpsCallable(functions, 'getDelegatedTeamContext', { timeout: 15000 });
    return { auth, fs, context: async (target = game) => (await context({ teamId: team.id, gameId: target.id })).data,
      call: async (overrides) => (await scoring({ teamId: team.id, gameId: game.id, ...overrides })).data };
  }
  const denied = code => ({ code: 'functions/' + code });
  const snapshot = async () => {
    // Cover every document in the disposable database, including newly created paths.
    const visit = async ref => {
      const out = {};
      for (const c of await ref.listCollections()) {
        for (const row of await c.listDocuments()) {
          const snap = await row.get();
          if (snap.exists) out[row.path] = { data: snap.data(), updated: snap.updateTime };
          Object.assign(out, await visit(row));
        }
      }
      return out;
    };
    return visit(db);
  };

  try {
    for (const role of roles) {
      const email = [role, 'scoring.invalid'].join('@');
      const password = 'local-emulator-fixture';
      await auth.createUser({ uid: role, email, password, emailVerified: role === 'assistant' });
      uids.push(role);
      const actor = actors[role] = client(role);
      await signInWithEmailAndPassword(actor.auth, email, password);
      const profile = db.doc('users/' + role);
      refs.push(profile);
      await profile.set({
        isAdmin: role === 'admin',
        ...(['parent', 'second-parent'].includes(role) ? {
          parentTeamIds: [team.id], parentPlayerKeys: [team.id + '::' + (role === 'parent' ? 'a' : 'b')]
        } : {}),
        ...(role === 'player' ? { playerTeamIds: [team.id] } : {})
      });
    }
    await team.set({ ownerId: 'coach', adminEmails: [['assistant', 'scoring.invalid'].join('@')], isPublic: false });
    await opponent.set({ ownerId: 'other-coach', isPublic: false });
    const future = team.collection('games').doc('future');
    await future.set({ date: new Date(Date.now() + 7 * 86400000), sharedScheduleId: 'local' });
    await game.set({ date: new Date(), type: 'game', status: 'scheduled', isHome: false, opponentTeamId: opponent.id });
    await opponent.collection('players').doc('opponent-row').set({ name: 'Opponent row' });
    const longName = 'Row '.repeat(100).trim();
    const roster = {
      a: { name: 'Same', number: 0, id: 'forged', photoUrl: 'redacted', parentEmail: 'redacted', notes: 'redacted' },
      b: { name: 'Same', status: 'active', num: ' 8 ' }, c: { displayName: longName },
      d: { name: { text: 'unsupported' }, displayName: ' ', number: { n: 1 }, jerseyNumber: Infinity },
      e: { archived: true }, f: { active: false }, g: { deleted: true }, h: { deletedAt: 0 },
      i: { status: 'inactive' }, j: { status: '' }, k: { status: null }
    };
    const expected = { items: [
      { id: 'a', name: 'Same', number: '0' }, { id: 'b', name: 'Same', number: '8' },
      { id: 'c', name: longName, number: '' }, { id: 'd', name: 'Player', number: '' }
    ] };
    const check = async (actor, value = expected, target = game) => {
      const result = await actor.call({ gameId: target.id });
      assert(Array.isArray(result.items));
      assert.deepEqual({ ...result, items: [...result.items].sort((a, b) => a.id.localeCompare(b.id)) }, value);
    };
    await Promise.all(Object.entries(roster).map(([id, row]) => players.doc(id).set(row)));

    let before = await snapshot();
    await assert.rejects(client('visitor').call({ uid: 'coach' }), denied('unauthenticated'));
    for (const role of roles) await assert.rejects(actors[role].call({ uid: 'coach', isAdmin: true }), denied('permission-denied'));
    assert.deepEqual(await snapshot(), before);

    const server = async (actor, target) => {
      const result = await getDocFromServer(doc(actor.fs, target.path));
      assert.equal(result.ref.firestore, actor.fs);
      assert.equal(result.ref.path, target.path);
      assert.equal(result.id, target.id);
      assert.equal(result.exists(), true);
      assert.equal(result.metadata.fromCache, false);
      assert.equal(result.metadata.hasPendingWrites, false);
    };
    const evidence = async (actor, target, scorekeeping, full = false, manager = false) => {
      const { item } = await actor.context(target);
      assert.deepEqual([item.id, item.active, item.archived, item.isDelegatedTeamContext], [team.id, true, false, true]);
      const access = item.delegatedAccess;
      assert.deepEqual([access.scorekeeping, access.full, access.classicStatsManager], [scorekeeping, full, manager]);
    };
    const unchanged = async run => {
      const start = await snapshot();
      await run();
      assert.deepEqual(await snapshot(), start);
    };
    const deniedRoster = (actor, gameId = game.id) => assert.rejects(actor.call({ gameId }), denied('permission-denied'));
    await unchanged(async () => {
      for (const role of ['coach', 'assistant', 'admin']) {
        await server(actors[role], game);
        await evidence(actors[role], game, true, true, true);
        await server(actors[role], team);
      }
      await server(actors.parent, game);
      await evidence(actors.parent, game, false);
      await deniedRoster(actors.parent);
    });
    const helper = actors.helper;
    for (const isPublic of [false, true]) {
      await team.update({ isPublic });
      for (const flags of [{ isAdmin: false }, {}]) {
        await db.doc('users/helper').set({ role: 'coach', ...flags });
        await setGrant('selected', ['helper']);
        for (const officials of [[], ['helper']]) {
          for (const target of [game, future]) await target.update({ officiatingAuthorizedUserIds: officials });
          await unchanged(async () => {
            for (const target of [game, future]) {
              await server(helper, target);
              await evidence(helper, target, true);
              await check(helper, expected, target);
            }
          });
        }
        await setGrant('selected', []);
        await assert.rejects(helper.context(), denied('permission-denied'));
        await deniedRoster(helper);
        await setGrant('all_confirmed');
        await base('helper').set({ status: 'attending' });
        await unchanged(async () => {
          await server(helper, game);
          await evidence(helper, game, true);
          await check(helper);
          await assert.rejects(helper.context(future), denied('permission-denied'));
          await deniedRoster(helper, future.id);
        });
        await base('helper').delete();
      }
    }
    await team.update({ isPublic: false });
    for (const target of [game, future]) await target.update({ officiatingAuthorizedUserIds: [] });
    await assert.rejects(server(helper, future), { code: 'permission-denied' });
    await assert.rejects(helper.call({ teamId: opponent.id }), denied('permission-denied'));
    for (const permission of ['teamMediaManagement', 'streaming']) {
      await team.update({ teamPermissions: { [permission]: { mode: 'selected', memberIds: ['helper'] } } });
      await evidence(helper, game, false);
      await deniedRoster(helper);
    }
    await setGrant('selected', [' helper ']);
    await evidence(helper, game, true);
    await deniedRoster(helper);
    const admins = (await team.get()).data().adminEmails;
    await team.update({ adminEmails: [...admins, ['helper', 'scoring.invalid'].join('@')] });
    await setGrant('selected', []);
    await evidence(helper, game, true, true);
    await deniedRoster(helper);
    await setGrant('selected', ['helper']);
    await evidence(helper, game, true, true);
    await check(helper);
    await team.update({ adminEmails: admins });

    await setGrant('selected', roles);
    before = await snapshot();
    for (const role of roles) await check(actors[role]);
    const list = actor => getDocs(collection(actor.fs, players.path));
    const read = (actor, id) => getDoc(doc(actor.fs, players.doc(id).path));
    await assert.rejects(list(actors.helper), { code: 'permission-denied' });
    await assert.rejects(read(actors.helper, 'a'), { code: 'permission-denied' });
    await assert.rejects(list(actors.parent), { code: 'permission-denied' });
    assert.equal((await list(actors.coach)).size, Object.keys(roster).length);
    assert.equal((await read(actors.parent, 'a')).exists(), true);
    await assert.rejects(read(actors.parent, 'b'), { code: 'permission-denied' });
    assert.deepEqual(await snapshot(), before);

    await setGrant('all_confirmed');
    for (const value of ['going', 'yes', 'confirmed', 'attending']) {
      for (const fields of [{ response: value, status: 'no' }, { status: value }]) {
        await base('helper').set(fields);
        await server(helper, game);
        await evidence(helper, game, true);
        await check(helper);
      }
    }
    for (const response of [null, '', 'YES', ' going ']) {
      await base('helper').set({ response, status: 'yes' });
      await assert.rejects(server(helper, game), { code: 'permission-denied' });
      await evidence(helper, game, true);
      await deniedRoster(helper);
    }
    await base('parent__a').set({ userId: 'parent', playerId: 'a', response: 'going' });
    await base('helper').set({ status: 'attending' });
    before = await snapshot();
    for (const role of roles.filter(role => role !== 'helper')) {
      await assert.rejects(actors[role].call(), denied('permission-denied'));
    }
    await check(actors.helper);
    assert.deepEqual(await snapshot(), before);
    await setDoc(doc(actors.parent.fs, base('parent').path), { userId: 'parent', response: 'going' });
    before = await snapshot();
    await server(actors.parent, game);
    await evidence(actors.parent, game, true);
    await check(actors.parent);
    await evidence(actors.parent, future, false);
    await deniedRoster(actors.parent, future.id);
    await assert.rejects(actors['second-parent'].call(), denied('permission-denied'));
    assert.deepEqual(await snapshot(), before);

    await base('parent').update({ response: null, status: 'yes' });
    await players.doc('a').update({ number: 12 });
    before = await snapshot();
    await assert.rejects(actors.parent.call(), denied('permission-denied'));
    assert.deepEqual(await snapshot(), before);
    await setGrant('selected', ['parent']);
    before = await snapshot();
    await check(actors.parent, { items: [{ ...expected.items[0], number: '12' }, ...expected.items.slice(1)] });
    assert.deepEqual(await snapshot(), before);
    await Promise.all(Object.keys(roster).map(id => players.doc(id).delete()));
    await unchanged(async () => {
      await check(actors.parent, { items: [] });
      await signOut(actors.parent.auth);
      await assert.rejects(actors.parent.context(), denied('unauthenticated'));
      await assert.rejects(actors.parent.call(), denied('unauthenticated'));
    });
  } finally {
    await Promise.all(clients.map(async ({ fs, app }) => { await terminate(fs); await deleteApp(app); }));
    try {
      for (const ref of refs) await db.recursiveDelete(ref);
      if (uids.length) assert.equal((await auth.deleteUsers(uids)).failureCount, 0);
    } finally {
      await db.terminate();
      await app.delete();
    }
  }
});
