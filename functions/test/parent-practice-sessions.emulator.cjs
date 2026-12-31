'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp, FieldPath } = require('firebase-admin/firestore');
const { HttpsError } = require('firebase-functions/v1/https');
const { makePracticeData } = require('./parent-practice-fixtures.cjs');
const { readPracticeTimePage } = require('../parent-practice-time-page.cjs');
const { readPracticePage } = require('../parent-practice-pages.cjs');
const { projectParentPracticeSession: project } = require('../parent-practice-session-projection-core.cjs');

function assertEmulator({ FIRESTORE_EMULATOR_HOST, GCLOUD_PROJECT }) {
  assert.match(FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/);
  assert.equal(GCLOUD_PROJECT, 'demo-allplays');
}

async function withPracticeFixture(run) {
  assertEmulator(process.env);
  const app = initializeApp({ projectId: 'demo-allplays' });
  const db = getFirestore(app);
  const owned = new Set();
  const teamId = 'practice-' + randomUUID();
  const sessions = id => db.collection('teams/' + id + '/practiceSessions');
  const seed = async (id, entries) => {
    const batch = db.batch();
    for (const [key, fields] of entries) {
      const ref = sessions(id).doc(key);
      batch.create(ref, fields);
    }
    await batch.commit();
    for (const [key] of entries) owned.add(sessions(id).doc(key));
  };
  const create = async (path, data) => {
    const ref = db.doc(path);
    await ref.create(data);
    owned.add(ref);
    return ref;
  };
  const seedProfile = (uid, data) => create('users/' + uid, data);
  const read = input => readPracticeTimePage({
    firestore: db, FirestoreTimestamp: Timestamp, documentId: FieldPath.documentId, HttpsError
  }, { teamId, ...input });
  try {
    return await run({ db, teamId, sessions, seed, seedProfile, create, read, mixed: (input, firestore = db) =>
      readPracticePage({ firestore, FirestoreTimestamp: Timestamp, documentId: FieldPath.documentId, HttpsError },
        { teamId, ...input }) });
  } finally {
    try {
      const cleanup = db.batch();
      for (const ref of owned) cleanup.delete(ref);
      if (owned.size) {
        await cleanup.commit();
        assert((await db.getAll(...owned)).every(doc => !doc.exists), 'owned fixtures were not removed');
      }
    } finally {
      try { await db.terminate(); } finally { await deleteApp(app); }
    }
  }
}

const at = (seconds, nanoseconds = 0) => new Timestamp(seconds, nanoseconds);
const iso = ms => new Date(ms).toISOString();
const ids = page => page.docs.map(doc => doc.id);
const roundTrip = cursor => JSON.parse(JSON.stringify(cursor));
const WIDTH = 366 * 86400;

async function drain(read, input, expected, dates, nextLimit) {
  let cursor, offset = 0;
  do {
    const page = await read({ ...input, ...(cursor && { cursor }), ...(offset && nextLimit && { limit: nextLimit }) });
    assert.deepEqual(Object.keys(page).sort(), ['docs', 'limit', 'nextCursor']);
    assert.equal(page.limit, (offset && nextLimit) || input.limit || 100);
    assert.deepEqual(ids(page), expected.slice(offset, offset + page.docs.length));
    assert(page.docs.length, 'no extra empty page on unchanged fixtures');
    for (const doc of page.docs) {
      assert.equal(doc.get('id'), 'payload-id');
      assert.deepEqual(doc.get('date'), dates.get(doc.id));
    }
    offset += page.docs.length;
    cursor = roundTrip(page.nextCursor);
    if (cursor?.after) {
      assert.equal(page.docs.length, page.limit);
      const last = page.docs.at(-1);
      const { seconds, nanoseconds } = dates.get(last.id);
      assert.deepEqual(cursor.after, { seconds, nanoseconds, id: last.id });
    }
  } while (cursor);
  assert.equal(offset, expected.length);
}

test('T8a: Admin SDK drains binary-ordered ties, with exact stored tuples and deleted anchors', () =>
  withPracticeFixture(async ({ teamId, sessions, seed, read }) => {
    const padded = 'z ';
    const keys = [padded, 'z', ' ', '\n', 'a\0b', 'é', 'e\u0301', '\uE000', '𐀀', '😀', '界'.repeat(500),
      ...Array.from({ length: 290 }, (_, i) => 'k' + i)]
      .sort((a, b) => Buffer.compare(Buffer.from(b), Buffer.from(a)));
    const date = at(-1, 123456789);
    await seed(teamId, keys.map(key => [key, { id: 'payload-id', date }]));
    const stored = (await sessions(teamId).doc('z').get()).get('date');
    assert.deepEqual(stored, at(-1, 123456000));
    const dates = new Map(keys.map(key => [key, stored]));
    for (const input of [{}, { limit: 1 }, { limit: 150 }]) await drain(read, input, keys, dates);
    await drain(read, { limit: 1 }, keys, dates, 150);
    await sessions(teamId).doc(keys.pop()).delete();
    for (const input of [{}, { limit: 150 }]) await drain(read, input, keys, dates);
    const cursor = { kind: 'time', teamId, startDate: null, endDate: null,
      upper: { seconds: stored.seconds, nanoseconds: stored.nanoseconds },
      after: { seconds: stored.seconds, nanoseconds: stored.nanoseconds, id: 'z!' } };
    const page = await read({ cursor, limit: 1 });
    assert.deepEqual(ids(page), [padded]);
    await sessions(teamId).doc(padded).delete();
    assert.deepEqual(ids(await read({ cursor: roundTrip(page.nextCursor), limit: 1 })), ['z']);
  }));

test('T8b/T9: real Timestamp predicates, exact range edges, sparse jumps and empty continuation windows', () =>
  withPracticeFixture(async ({ teamId, sessions, seed, read }) => {
    const entries = [
      ['max', at(253402300799, 999999999)], ['top', at(WIDTH, 1000)], ['end', at(WIDTH)],
      ['start', at(0)], ['older', at(-1, 999999000)], ['near-min', at(-62135596800, 1000)], ['min', at(-62135596800)]
    ];
    await seed(teamId, [...entries.map(([key, date]) => [key, { date, id: 'payload-id' }]),
      ['missing', {}], ...[null, 0, '1970-01-01', {}].map((date, i) => ['old' + i, { date }])]);
    await seed(teamId + '-foreign', [['foreign', { date: at(0) }]]);
    const dates = new Map((await sessions(teamId).get()).docs.map(doc => [doc.id, doc.get('date')]));
    assert.deepEqual(dates.get('max'), at(253402300799, 999999000));
    for (const [key, date] of entries.slice(1)) assert.deepEqual(dates.get(key), date);
    const startDate = iso(0), endDate = iso(WIDTH * 1000);
    await drain(read, { startDate, endDate }, ['end', 'start'], dates);
    await drain(read, { startDate }, ['max', 'top', 'end', 'start'], dates);
    await drain(read, { endDate }, ['end', 'start', 'older', 'near-min', 'min'], dates);
    await drain(read, {}, entries.map(([key]) => key), dates);
    assert.deepEqual(await read({ teamId: teamId + '-empty' }), { docs: [], limit: 100, nextCursor: null });
    const page = await read({ endDate, limit: 1 });
    assert.deepEqual(ids(page), ['end']);
    await sessions(teamId).doc('start').delete();
    const empty = await read({ endDate, cursor: roundTrip(page.nextCursor) });
    assert.deepEqual(ids(empty), []);
    assert.deepEqual(empty.nextCursor, { kind: 'time', teamId, startDate: null, endDate,
      upper: { seconds: -1, nanoseconds: 999999000 }, after: null });
    assert.deepEqual(ids(await read({ endDate, cursor: empty.nextCursor })), ['older']);
    for (const key of ['older', 'near-min', 'min']) await sessions(teamId).doc(key).delete();
    assert.deepEqual(await read({ endDate, cursor: page.nextCursor }), { docs: [], limit: 100, nextCursor: null });
  }));

test('T10: emulator guard, validation, rejected run cleanup and same-emulator re-entry', async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  for (const env of [{}, { GCLOUD_PROJECT: 'demo-allplays', FIRESTORE_EMULATOR_HOST: 'remote:8080' },
    { GCLOUD_PROJECT: 'wrong', FIRESTORE_EMULATOR_HOST: host }]) assert.throws(() => assertEmulator(env));
  const controlPath = 'teams/control-' + randomUUID() + '/practiceSessions/control';
  const failure = new Error('intentional fixture rejection');
  let oldTeam;
  try {
    await assert.rejects(withPracticeFixture(async ({ db, teamId, seed, read }) => {
      oldTeam = teamId;
      await db.doc(controlPath).set({ sentinel: true });
      await seed(teamId, [['row', { date: at(0) }]]);
      const leap = '2024-02-29T00:00:00.000Z';
      assert.deepEqual(ids(await read({ startDate: leap, endDate: leap })), []);
      assert.deepEqual(ids(await read({ startDate: iso(0), endDate: iso(WIDTH * 1000) })), ['row']);
      const cursor = { kind: 'time', teamId, startDate: null, endDate: null,
        upper: { seconds: 0, nanoseconds: 0 }, after: { seconds: 0, nanoseconds: 0, id: 'row' } };
      for (const input of [{ startDate: iso(0), endDate: iso(WIDTH * 1000 + 1) },
        { startDate: '2025-02-29T00:00:00.000Z' }, { endDate: '2024-02-29T00:00:00.000+00:00' },
        { endDate: null }, { cursor: undefined }, { limit: '1' }, { teamId: ' padded' }, { extra: true },
        { cursor: { ...cursor, teamId: 'foreign' } }, { cursor: { ...cursor, startDate: leap } },
        { cursor: { ...cursor, kind: 'text' } }, { cursor: { ...cursor, after: { ...cursor.after, id: '\uD800' } } },
        { cursor: { ...cursor, upper: { ...cursor.upper, nanoseconds: 1e9 } } },
        { cursor: { ...cursor, after: { ...cursor.after, seconds: 1 } } }]) {
        await assert.rejects(read(input), { code: 'invalid-argument', message: 'Invalid practice request.' });
      }
      throw failure;
    }), error => error === failure);
    await withPracticeFixture(async ({ db, sessions }) => {
      assert((await sessions(oldTeam).get()).empty);
      assert.deepEqual((await db.doc(controlPath).get()).data(), { sentinel: true });
    });
  } finally {
    await withPracticeFixture(({ db }) => db.doc(controlPath).delete());
  }
});

const textAt = hours => ' '.repeat(1500) + '2024-02-29 ' + hours + ':30:00-06:00';
const legacyCursor = (teamId, kind, afterId = null) => ({ kind, teamId, startDate: null, endDate: null, afterId });

async function drainMixed(read, input, expected, nextLimit) {
  const seen = new Set(), cursors = new Set(), phases = [];
  let cursor = null, limit = input.limit;
  do {
    const page = await read({ ...input, ...(cursor && { cursor }), ...(limit && { limit }) });
    assert.deepEqual(Object.keys(page).sort(), ['docs', 'limit', 'nextCursor']);
    assert.equal(page.limit, limit ?? 100);
    assert(page.docs.length <= page.limit);
    const kind = cursor?.kind ?? 'time';
    phases.push(kind);
    for (const doc of page.docs) {
      assert(!seen.has(doc.ref.path), 'duplicate path');
      const date = doc.get('date');
      assert.equal(kind, date instanceof Timestamp ? 'time' : typeof date === 'string' ? 'text' : 'millis');
      assert.equal(doc.get('title'), 'Fixture');
      seen.add(doc.ref.path);
    }
    cursor = roundTrip(page.nextCursor);
    if (cursor) {
      assert(!cursors.has(JSON.stringify(cursor)), 'cursor did not advance');
      cursors.add(JSON.stringify(cursor));
      if (cursor.kind !== 'time') assert.deepEqual(Object.keys(cursor).sort(), ['afterId', 'endDate', 'kind', 'startDate', 'teamId']);
    }
    limit = nextLimit || limit;
  } while (cursor);
  assert.deepEqual([...seen], expected);
  return phases;
}

test('T8a: legacy SDK traversal preserves ties and binary ID order under every page limit', () =>
  withPracticeFixture(async ({ teamId, sessions, seed, mixed }) => {
    const keys = ['z ', 'z', ' ', '\n', 'a\0b', 'é', 'e\u0301', '\uE000', '𐀀', '😀', '界'.repeat(500),
      ...Array.from({ length: 291 }, (_, i) => 'k' + i)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    for (const [suffix, date, order] of [['-text', textAt('17'), keys], ['-number', 1.75, [...keys].reverse()]]) {
      const id = teamId + suffix;
      await seed(id, keys.map(key => [key, { date, title: 'Fixture' }]));
      await seed(id + '-foreign', [['foreign', { date, title: 'Fixture' }]]);
      const expected = order.map(key => sessions(id).doc(key).path);
      for (const limit of [undefined, 1, 150]) await drainMixed(mixed, { teamId: id, ...(limit !== undefined && { limit }) }, expected);
      await drainMixed(mixed, { teamId: id, limit: 1 }, expected, 150);
    }
  }));

test('T8b/T9: SDK decoded edges, split span, skipped pages and exact no-string phase cost', () =>
  withPracticeFixture(async ({ teamId, seed, sessions, mixed }) => {
    const leap = Date.parse('2024-02-29T23:30:00.000Z'), end = leap + 45 * 60000;
    const width = WIDTH * 1000, min = -62135596800000, max = 253402300799999;
    const seedDates = (id, rows) => seed(id, rows.map(([key, date]) => [key, { title: 'Fixture', ...(date === undefined ? {} : { date }) }]));
    const expect = (keys, id = teamId) => keys.map(key => sessions(id).doc(key).path);
    await seedDates(teamId, [['a', textAt('17')], ['b', 0], ['c'], ['d', 'invalid'],
      ['e', ' '.repeat(1500) + '2024-03-01 05:45:00+05:30'], ['f', textAt('16')],
      ['t', Timestamp.fromMillis(leap)], ['h', end + 0.25], ['l', leap - 0.25], ['out', end + 1]]);
    await drainMixed(mixed, { startDate: iso(leap), endDate: iso(end), limit: 1 }, expect(['t', 'a', 'e', 'h']));
    await drainMixed(mixed, { startDate: iso(leap), limit: 2 }, expect(['t', 'a', 'e', 'out', 'h']));
    await drainMixed(mixed, { endDate: iso(end), limit: 2 }, expect(['t', 'a', 'e', 'f', 'h', 'l']));
    const edges = teamId + '-edges';
    await seedDates(edges, [['a', iso(0)], ['b', iso(width)], ['c', iso(width + 1)], ['min', min - 0.5],
      ['max', max + 0.5], ['under', min - 1], ['over', max + 1], ['p', 0.75], ['n', -0.75],
      ['n2', -1.75], ['zero', 0]]);
    const readEdge = input => mixed({ teamId: edges, ...input });
    await drainMixed(readEdge, {}, expect(['a', 'b', 'c', 'max', 'p', 'n', 'n2', 'min'], edges));
    await drainMixed(readEdge, { startDate: iso(-1), endDate: iso(0) }, expect(['a', 'p', 'n', 'n2'], edges));
    await drainMixed(readEdge, { startDate: iso(min), endDate: iso(min) }, expect(['min'], edges));
    await drainMixed(readEdge, { startDate: iso(max), endDate: iso(max) }, expect(['max'], edges));
    const first = await readEdge({ cursor: legacyCursor(edges, 'text') });
    assert.deepEqual(ids(first), ['a', 'b']);
    assert.equal(first.nextCursor.afterId, 'b');
    await assert.rejects(readEdge({ startDate: iso(0), endDate: iso(width + 1) }), { code: 'invalid-argument' });
    for (const hasNumber of [true, false]) {
      const id = teamId + '-exact-' + hasNumber;
      await seedDates(id, [['a'], ['b', null], ['c', at(0)], ['d', hasNumber ? 1 : {}]]);
      assert.deepEqual(await drainMixed(mixed, { teamId: id, limit: 2 }, expect(hasNumber ? ['c', 'd'] : ['c'], id)),
        ['time', 'text', 'text', ...(hasNumber ? ['millis'] : [])]);
    }
    assert.deepEqual(await drainMixed(mixed, { teamId: teamId + '-empty', limit: 1 }, []), ['time', 'text']);
  }));

test('T10a/T10c: SDK anchors and read-only snapshots across edit/delete; success and rejected fixture cleanup', async () => {
  const control = 'teams/control-' + randomUUID() + '/practiceSessions/control';
  const stop = new Error('intentional mixed fixture rejection');
  let successfulTeam, failedTeam;
  try {
    await withPracticeFixture(async ({ db, teamId, sessions, seed, mixed }) => {
      successfulTeam = teamId;
      await db.doc(control).set({ sentinel: true });
      await seed(teamId, [['anchor', {}], ['b', { title: 'old b', date: textAt('17') }],
        ['c', { title: 'old c', date: textAt('16') }], ['zero', { date: 0 }], ['negative', { date: -0.5 }]]);
      await seed(teamId + '-foreign', [['foreign', {}]]);
      const resume = (kind, id) => ({ cursor: legacyCursor(teamId, kind, id) });
      assert.deepEqual(ids(await mixed(resume('text', 'anchor'))), ['b', 'c']);
      await sessions(teamId).doc('anchor').set({ date: at(0) });
      assert.deepEqual(ids(await mixed(resume('text', 'anchor'))), ['b', 'c']);
      for (const [kind, id] of [['text', 'foreign'], ['millis', 'anchor']]) {
        await assert.rejects(mixed(resume(kind, id)), { code: 'invalid-argument' });
      }
      assert.deepEqual(ids(await mixed(resume('millis', 'zero'))), ['negative']);
      const firestore = {
        collection: path => db.collection(path),
        runTransaction: (read, options) => db.runTransaction(tx => read({
          get: query => tx.get(query),
          async getAll(...refs) {
            const batch = db.batch();
            batch.update(sessions(teamId).doc('b'), { title: 'new b' });
            batch.delete(sessions(teamId).doc('c'));
            await batch.commit();
            return tx.getAll(...refs);
          }
        }), options)
      };
      const request = { cursor: legacyCursor(teamId, 'text') };
      assert.deepEqual((await mixed(request, firestore)).docs.map(doc => doc.get('title')), ['old b', 'old c']);
      assert.deepEqual((await mixed(request)).docs.map(doc => doc.get('title')), ['new b']);
      await assert.rejects(mixed(resume('text', 'c')), { code: 'invalid-argument' });
    });
    await assert.rejects(withPracticeFixture(async ({ db, teamId, sessions, seed, mixed }) => {
      failedTeam = teamId;
      assert((await sessions(successfulTeam).get()).empty);
      assert.deepEqual((await db.doc(control).get()).data(), { sentinel: true });
      await seed(teamId, [['row', { date: textAt('17') }]]);
      assert.deepEqual(ids(await mixed({ cursor: legacyCursor(teamId, 'text') })), ['row']);
      throw stop;
    }), error => error === stop);
    await withPracticeFixture(async ({ db, sessions }) => {
      assert((await sessions(failedTeam).get()).empty);
      assert.deepEqual((await db.doc(control).get()).data(), { sentinel: true });
    });
  } finally {
    await withPracticeFixture(({ db }) => db.doc(control).delete());
  }
});

test('T1a/T1b: replay installed timeline create, linked update and event upsert without converting stored dates', () =>
  withPracticeFixture(async ({ db, teamId, sessions, seed, mixed }) => {
    const { readFileSync } = require('node:fs');
    const { stripTypeScriptTypes } = require('node:module');
    const body = (source, name) => source.match(new RegExp('export async function ' + name + '\\([^]*?^}', 'm'))[0];
    const js = readFileSync(new URL('../../js/db.js', 'file://' + __filename), 'utf8');
    const ts = readFileSync(new URL('../../apps/app/src/lib/practiceTimelineService.ts', 'file://' + __filename), 'utf8');
    const bindings = {
      db, auth: { currentUser: { uid: 'fixture' } }, Timestamp,
      collection: (db, path) => db.collection(path), doc: (db, path, id) => db.collection(path).doc(id),
      addDoc: async (_collection, data) => { await seed(teamId, [[data.eventId, data]]); return { id: data.eventId }; },
      updateDoc: (ref, data) => ref.update(data),
      getPracticeSessionByEvent: async (_team, event) => {
        const [doc] = (await sessions(teamId).where('eventId', '==', event).limit(1).get()).docs;
        return doc ? { id: doc.id, ...doc.data() } : null;
      },
      assertPracticeTimelineAccess: async () => ({}), normalizeString: value => value?.trim() || '',
      getPracticeTimelineTotalMinutes: () => 0
    };
    const source = ['createPracticeSession', 'updatePracticeSession', 'upsertPracticeSessionForEvent']
      .map(name => body(js, name)).concat(stripTypeScriptTypes(body(ts, 'savePracticeTimelineForApp'))).join('\n');
    const save = new Function(...Object.keys(bindings), source.replaceAll('export async function', 'async function') +
      '\nreturn savePracticeTimelineForApp;')(...Object.values(bindings));
    await seed(teamId, [['b', { date: 1, title: 'Fixture' }], ['c', { title: 'Fixture' }]]);
    const leap = '2024-02-29T23:30:00.000Z', ms = Date.parse(leap);
    let saved = false;
    for (const [date, stored, decoded] of [[new Date(ms), Timestamp.fromMillis(ms), leap], [textAt('17'), textAt('17'), leap],
      [ms, ms, leap], [undefined, null, null], [null, null, null], ['', null, null], [0, null, null], ['invalid', 'invalid', null]]) {
      assert.equal(await save({ teamId, eventId: 'a', title: 'Fixture', date, sessionId: saved ? 'a' : undefined }), 'a');
      const ref = sessions(teamId).doc('a'), snap = await ref.get();
      assert.deepEqual(snap.get('date'), stored);
      assert.equal(snap.get('eventId'), 'a');
      const path = ref.path;
      const numeric = sessions(teamId).doc('b').path;
      const expected = decoded ? [path, numeric] : [numeric];
      for (let i = 0; i < 2; i++) await drainMixed(async input => {
        const page = await mixed(input);
        for (const doc of page.docs) if (doc.ref.path === path) assert.equal(project(doc).date, decoded);
        return page;
      }, { limit: 1 }, expected);
      assert.equal(project(snap).date, decoded);
      assert.deepEqual((await ref.get()).data(), snap.data());
      if (!saved) await ref.update({ unrelated: 'unchanged' });
      else assert.equal(snap.get('unrelated'), 'unchanged');
      saved = true;
    }
    assert.equal(await save({ teamId, eventId: 'd', title: 'Fixture', date: textAt('17') }), 'd');
    assert.equal(await save({ teamId, eventId: 'd', title: 'Fixture', date: textAt('16') }), 'd');
    assert.equal(await save({ teamId, eventId: 'a', title: 'Fixture', date: textAt('17'), sessionId: 'a' }), 'a');
    const refs = ['a', 'd', 'b'].map(key => sessions(teamId).doc(key));
    const before = await db.getAll(...refs);
    assert.deepEqual(before.slice(0, 2).map(doc => doc.get('date')), [textAt('17'), textAt('16')]);
    assert.deepEqual(before.slice(0, 2).map(doc => doc.get('eventId')), ['a', 'd']);
    assert.deepEqual(before.slice(0, 2).map(doc => project(doc).date), [leap, '2024-02-29T22:30:00.000Z']);
    for (let i = 0; i < 2; i++) await drainMixed(mixed, { limit: 1 }, refs.map(ref => ref.path));
    assert.deepEqual((await db.getAll(...refs)).map(doc => doc.data()), before.map(doc => doc.data()));
  }));

// Last: the real index holds the default Firestore instance from this fixture.
test('T1–T7/T11: registered callable preserves mixed pages, exact parity and current household access', () =>
  withPracticeFixture(async ({ db, teamId, sessions, seed, seedProfile, create }) => {
    const { listParentPracticeSessions } = require('../index.js');
    const other = teamId + '-other';
    const context = (uid, provider = 'password') =>
      ({ auth: { uid, token: { firebase: { sign_in_provider: provider }, email_verified: false } } });
    const [first, second, unrelated, inconsistent] = Array.from({ length: 4 }, () => randomUUID());
    const link = { teamId, playerId: 'player-a' };
    const profile = { parentTeamIds: [teamId], parentOf: [link] };
    const legacyPlayer = { teamId, childId: 'player-b' };
    const extras = Array.from({ length: 10 }, (_, i) => ({ teamId, childId: 'stale-' + i }));
    const legacy = { role: 'coach', parentTeamIds: [teamId, other],
      parentOf: [...extras, legacyPlayer, legacyPlayer, { teamId: other, playerId: 'player-c' }],
      parentPlayerKeys: [...extras, legacyPlayer].map(link => teamId + '::' + link.childId) };
    const team = await create('teams/' + teamId, { isPublic: false });
    const player = await create(team.path + '/players/player-b', { active: true });
    const privateProfile = await create(player.path + '/private/profile',
      { parents: [{ uid: second, status: 'accepted' }] });
    const profiles = [
      await seedProfile(first, profile),
      await seedProfile(second, legacy),
      await seedProfile(unrelated, { parentTeamIds: [other], parentOf: [{ teamId: other, playerId: 'player-d' }] }),
      await seedProfile(inconsistent, { ...profile, parentOf: [{ teamId, childId: 'player-e' }] })
    ];
    const base = makePracticeData();
    const onePresent = { rosterSize: '09 seats', players: [{ status: 'present', note: '   ' }] };
    const rows = [
      ['a-draft', { ...base, eventId: null }],
      ['b-text', { date: textAt('17'), eventId: 'one-off', attendance: onePresent,
        homePacketGenerated: false, homePacketContent: base.homePacketContent }],
      ['c-skip', { date: 'invalid', attendance: { checkedInCount: 7 } }],
      ['d-cancelled', { date: '1901-01-01T00:00:00Z', eventId: base.eventId, status: 'cancelled',
        attendance: { ...onePresent, editedAt: 'edited' } }],
      ['e-millis', { date: 1, eventId: 'numeric', attendance: { checkedInCount: 9 } }],
      ['f-undated', { eventId: 'duplicate' }],
      ['g-duplicate', { eventId: 'duplicate', title: 'Second match' }]
    ];
    await seed(teamId, rows);
    await seed(other, [['a', { eventId: 'duplicate', title: 'Other team' }]]);
    const refs = [team, player, privateProfile, ...profiles, ...rows.map(([id]) => sessions(teamId).doc(id)), sessions(other).doc('a')];
    const state = async () => (await db.getAll(...refs)).map(doc => [doc.data(), doc.updateTime]);
    const before = await state();
    const run = (input, uid = first) => listParentPracticeSessions.run(input, context(uid));
    const blank = (id, fields) => ({ id, teamId, eventId: null, title: 'Practice', date: null, endDate: null,
      location: '', status: 'draft', homePacketGenerated: false, homePacketContent: null, attendance: null, ...fields });
    const one = { hasRecordedAttendance: true, legacyVisible: false, recordedCount: 1, rosterSize: 9,
      presentCount: 1, lateCount: 0, absentCount: 0 };
    const draft = blank('a-draft', { title: 'Passing practice', location: 'Gym',
      date: '2024-02-29T23:30:00.000Z', endDate: '2024-03-01T00:30:00.000Z', homePacketGenerated: true,
      homePacketContent: { totalMinutes: 8, blocks: [{ type: 'drill', drillTitle: 'Passing', title: 'Pairs',
        description: '  Pass and move  ', duration: 6 }] },
      attendance: { ...one, legacyVisible: true, recordedCount: 4, rosterSize: 7,
        presentCount: 2, lateCount: 1, absentCount: 1 } });
    const text = blank('b-text', { date: '2024-02-29T23:30:00.000Z', eventId: 'one-off', attendance: one });
    const cancelled = blank('d-cancelled', { date: '1901-01-01T00:00:00.000Z', status: 'cancelled',
      eventId: base.eventId, attendance: { ...one, legacyVisible: true } });
    const millis = blank('e-millis', { date: '1970-01-01T00:00:00.001Z', eventId: 'numeric' });
    const req = { teamId, limit: 1 }, pages = [], items = [];
    let cursor;
    do {
      const input = { ...req, ...(cursor && { cursor }) };
      const page = await run(input);
      assert.equal(JSON.stringify(page), JSON.stringify(await run(input, second)));
      assert.deepEqual(Object.keys(page).sort(), ['items', 'limit', 'nextCursor', 'teamId']);
      assert.equal(page.teamId, teamId);
      assert.equal(page.limit, 1);
      assert.notEqual(JSON.stringify(page.nextCursor), JSON.stringify(cursor));
      pages.push(page);
      items.push(...page.items);
      cursor = roundTrip(page.nextCursor);
      assert(pages.length < 15);
    } while (cursor !== null);
    assert.deepEqual(items, [draft, text, cancelled, millis]);
    assert(pages.some(page => !page.items.length && page.nextCursor !== null));
    const startDate = '2024-02-29T23:30:00.000Z';
    const bounded = { ...req, startDate, endDate: startDate };
    assert.deepEqual((await run(bounded)).items, [draft]);
    for (const item of [text, cancelled, millis, blank('f-undated', { eventId: 'duplicate' }), null]) {
      for (const uid of [first, second]) {
        const input = { teamId, eventId: item?.eventId ?? 'missing', ...(uid === second && { limit: 1 }) };
        assert.deepEqual(await run(input, uid), { teamId, items: item ? [item] : [], limit: 1, nextCursor: null });
      }
    }
    assert.equal((await run({ teamId: other, eventId: 'duplicate' }, second)).items[0].title, 'Other team');
    const exact = { teamId, eventId: 'duplicate' };
    for (const input of [req, { ...req, cursor: pages[0].nextCursor }, exact]) {
      await assert.rejects(listParentPracticeSessions.run(input), { code: 'unauthenticated' });
      await assert.rejects(listParentPracticeSessions.run(input, context(first, 'anonymous')), { code: 'unauthenticated' });
      for (const uid of [unrelated, inconsistent]) await assert.rejects(run(input, uid), { code: 'permission-denied' });
    }
    assert.deepEqual(await state(), before);
    await profiles[1].update({ parentOf: [...legacy.parentOf].reverse() });
    assert.deepEqual(await run(req, second), pages[0]);
    await privateProfile.update({ parents: [{ uid: second, status: 'revoked' }] });
    await player.update({ parentUserId: second });
    for (const input of [req, exact]) await assert.rejects(run(input, second), { code: 'permission-denied' });
    await privateProfile.delete();
    assert.deepEqual(await run(req, second), pages[0]);
    await team.update({ archived: true });
    await assert.rejects(run(exact, second), { code: 'permission-denied' });
    await team.update({ archived: false });
    assert.deepEqual(await run(exact, second), await run(exact));
    const resume = { ...req, cursor: pages[0].nextCursor };
    await profiles[0].update({ parentOf: [] });
    for (const input of [resume, exact]) await assert.rejects(run(input), { code: 'permission-denied' });
    await profiles[0].set(profile);
    assert.deepEqual(await run(resume), pages[1]);
    assert.deepEqual((await run(exact)).items, [blank('f-undated', { eventId: 'duplicate' })]);
  }));
