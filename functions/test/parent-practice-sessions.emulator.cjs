'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp, FieldPath, FieldValue } = require('firebase-admin/firestore');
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
  const create = async entries => {
    const batch = db.batch();
    for (const [ref, fields] of entries) batch.create(ref, fields);
    await batch.commit();
    for (const [ref] of entries) owned.add(ref);
  };
  const createDoc = async (path, data) => {
    const ref = db.doc(path);
    await create([[ref, data]]);
    return ref;
  };
  const seedProfile = (uid, data) => createDoc('users/' + uid, data);
  const read = input => readPracticeTimePage({
    firestore: db, FirestoreTimestamp: Timestamp, documentId: FieldPath.documentId, HttpsError
  }, { teamId, ...input });
  try {
    return await run({ db, teamId, sessions, seed, seedProfile, create, createDoc, read, mixed: (input, firestore = db) =>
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
    await assert.rejects(withPracticeFixture(async ({ db, teamId, sessions, create, read }) => {
      oldTeam = teamId;
      await db.doc(controlPath).set({ sentinel: true });
      await create([[sessions(teamId).doc('row'), { date: at(0) }]]);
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
      draftNumberPatch: (await import('../../js/drills-session.js')).draftNumberPatch,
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

async function verifyStoredOrder({ db, teamId, sessions, create, run, first, profiles, other, unrelated }) {
  const { readFileSync } = require('node:fs');
  const { stripTypeScriptTypes } = require('node:module');
  const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
  const sdk = require('firebase/firestore');
  const readSource = path => readFileSync(new URL('../../' + path, 'file://' + __filename), 'utf8');
  const sourceBody = (source, name) => source.match(new RegExp('^function ' + name + '\\([^]*?^}', 'm'))[0];
  const classic = readSource('parent-dashboard.html');
  const react = readSource('apps/app/src/lib/scheduleService.ts');
  const { filterVisiblePracticeSessions } = await import('../../js/parent-dashboard-practice-sessions.js');
  const { resolvePracticePacketContextForEvent } = await import('../../js/parent-dashboard-packets.js');
  const toDateSafe = v => v?.toDate ? v.toDate() : new Date(v);
  // Execute the shipped event maps and resolvers, rather than recreating their tie-break.
  const classicSelect = new Function('practiceSessions', 'dbGames', 'filterVisiblePracticeSessions', 'toDateSafe',
    classic.slice(classic.indexOf('const visibleSessions = filterVisiblePracticeSessions(practiceSessions, dbGames)'),
      classic.indexOf('// DB games for this team')) + '\nreturn resolvePracticeSession(dbGames[0], null);');
  const reactMapStart = react.indexOf('const visibleSessions = filterVisiblePracticeSessions(practiceSessions || [], scheduleGames)');
  const reactMap = react.slice(reactMapStart, react.indexOf('for (const game of scheduleGames)', reactMapStart));
  const reactSelect = new Function('practiceSessions', 'scheduleGames', 'filterVisiblePracticeSessions', 'normalizeScheduleDate',
    stripTypeScriptTypes(sourceBody(react, 'resolvePracticeSessionForEvent') + '\n' + reactMap) +
    '\nreturn resolvePracticeSessionForEvent(scheduleGames[0], null, sessionsByEventId, sessions, matchedSessionIds);');
  const summary = new Function(stripTypeScriptTypes(sourceBody(react, 'getPracticePacketSummary')) +
    '\nreturn getPracticePacketSummary;')();
  const decode = require('../parent-practice-session-projection-core.cjs').decodePracticeDate;
  const directSource = readSource('js/db.js');
  const getDirect = (client, name) => new Function('db', 'getDocs', 'collection', 'query', 'where', 'orderBy', 'Timestamp', 'limitQuery',
    directSource.match(new RegExp('export async function ' + name + '\\([^]*?^}', 'm'))[0].replace('export ', '') +
    '\nreturn ' + name + ';')(client, sdk.getDocsFromServer, sdk.collection, sdk.query, sdk.where, sdk.orderBy, sdk.Timestamp, sdk.limit);
  const event = { type: 'practice', id: 'saved' };
  const packetResult = rows => {
    const classicSession = classicSelect(rows, [event], filterVisiblePracticeSessions, toDateSafe);
    const resolved = resolvePracticePacketContextForEvent({ ...event, practiceSessionId: classicSession.id },
      rows.map(row => ({ sessionId: row.id, homePacket: row.homePacketContent })));
    const reactSession = reactSelect(rows, [event], filterVisiblePracticeSessions, toDateSafe);
    return [resolved.sessionId, resolved.homePacket.blocks[0].title, reactSession.id,
      reactSession.homePacketContent.blocks[0].title, summary(reactSession.homePacketContent)];
  };
  const utc = '2024-02-29T00:00:00.000Z', offset = '2024-02-29T01:00:00.000+01:00';
  const ms = Date.parse(utc), second = ms / 1000;
  const cases = [
    [[['a', utc], ['z', utc]], ['z', 'a']],
    [[['a', offset], ['z', utc]], ['a', 'z']],
    [[['a', utc], ['z', offset]], ['z', 'a']],
    [[['a', at(second)], ['z', at(second)]], ['z', 'a']],
    [[['a', at(second, 500000)], ['z', at(second)]], ['a', 'z']],
    [[['a', ms], ['z', ms]], ['z', 'a']],
    [[['a', ms + 0.25], ['z', ms]], ['a', 'z']],
    [[['m', utc], ['z', at(second)], ['a', ms]], ['m', 'z', 'a']],
    [[['m', utc], ['z', at(second)]], ['m', 'z']]
  ];
  const scopeIds = cases.map((_, i) => teamId + '-stored-' + i);
  const edge = teamId + '-edges';
  const owner = randomUUID();
  await profiles[0].update({
    parentTeamIds: [teamId, ...scopeIds, edge],
    parentOf: [teamId, ...scopeIds, edge].map(id => ({ teamId: id, playerId: 'player-a' }))
  });
  const env = await initializeTestEnvironment({ projectId: 'demo-allplays' });
  async function drainStored(id, input, changeLimit) {
    const req = { teamId: id, order: 'stored-v1', ...input };
    let next;
    const items = [], seen = new Set();
    do {
      const limit = next && changeLimit ? changeLimit : req.limit;
      const page = await run({ ...req, ...(limit !== undefined && { limit }), ...(next && { cursor: next }) });
      assert.deepEqual(Object.keys(page).sort(), ['items', 'limit', 'nextCursor', 'teamId']);
      assert.equal(page.limit, limit ?? 100);
      items.push(...page.items);
      next = roundTrip(page.nextCursor);
      if (next !== null) {
        assert.deepEqual(Object.keys(next).sort(), next.kind === 'storedTime' ?
          ['after', 'endDate', 'kind', 'startDate', 'teamId', 'upper'] : ['afterId', 'endDate', 'kind', 'startDate', 'teamId']);
        const serial = JSON.stringify(next);
        assert(!seen.has(serial) && seen.size < 250);
        seen.add(serial);
      }
      assert(!JSON.stringify(page).includes('private-canary'));
    } while (next !== null);
    return items;
  }
  try {
    const client = env.authenticatedContext(first).firestore();
    const list = getDirect(client, 'getPracticeSessions');
    const exact = getDirect(client, 'getPracticeSessionByEvent');
    for (const [i, [dates, expected]] of cases.entries()) {
      const id = scopeIds[i];
      await create(dates.map(([key, date]) => [sessions(id).doc(key), { eventId: event.id, date,
        homePacketGenerated: true, private: 'private-canary', homePacketContent: {
          blocks: [{ type: 'drill', title: 'Block ' + key, duration: 6 }]
        } }]));
      const before = await sessions(id).get();
      const direct = await list(id);
      assert.deepEqual(direct.map(row => row.id), expected);
      const wanted = expected.at(-1);
      assert.deepEqual(packetResult(direct), [wanted, 'Block ' + wanted, wanted, 'Block ' + wanted, '1 drill · 6 min']);
      const items = await drainStored(id, { limit: 1 });
      assert.deepEqual(items.map(row => row.id), expected);
      assert.deepEqual(packetResult(items), packetResult(direct));
      const exactResult = (await run({ teamId: id, eventId: event.id })).items[0];
      assert.equal(exactResult.id, (await exact(id, event.id)).id);
      assert.equal(exactResult.homePacketContent.blocks[0].title, 'Block ' + exactResult.id);
      if (i === 1) assert.notEqual(exactResult.id, wanted);
      assert.deepEqual((await run({ teamId: id, eventId: 'missing' })).items, []);
      if (i === 0) {
        assert.deepEqual(await list(id, { startDate: new Date(ms), endDate: new Date(ms) }), []);
        assert.equal((await exact(id, event.id)).id, 'a');
        const oldFirst = await run({ teamId: id, limit: 1 });
        const oldSecond = await run({ teamId: id, limit: 1, cursor: roundTrip(oldFirst.nextCursor) });
        assert.equal(oldSecond.items[0].id, 'a'); // legacy ID-ascending text, not stored order
        assert.equal((await run({ teamId: id, limit: 1, cursor: roundTrip(oldSecond.nextCursor) })).items[0].id, 'z');
        await assert.rejects(run({ teamId: id, order: 'stored-v1' }, unrelated), { code: 'permission-denied' });
      }
      const after = await sessions(id).get();
      assert.deepEqual(after.docs.map(doc => [doc.data(), doc.updateTime]), before.docs.map(doc => [doc.data(), doc.updateTime]));
    }

    // Shared 1500-byte indexed prefix; the actual SDK order is the oracle.
    const edgeRows = [
      ...Array.from({ length: 152 }, (_, i) => ['tie-' + i.toString().padStart(3, '0'), utc]),
      ['é', utc], ['ä', utc], ['prefix-a', ' '.repeat(1520) + '2024-02-29 00:00:00Z'],
      ['prefix-z', ' '.repeat(1520) + '2024-02-29 01:00:00+01:00'],
      ['bad', 'invalid'], ['empty', ''], ['one-sided', '1990-01-01T00:00:00Z'], ['bound-offset', '2024-03-01T00:00:00+01:00'],
      ['old-ts', at(-2208988800)], ['ts-exclude', at(second, 1000)], ['ts-include', at(second)],
      ['fraction', -1.75], ['zero', 0], ['null', null], ['bool', true], ['missing', undefined]
    ];
    await create([
      [db.doc('teams/' + edge), { ownerId: owner }],
      ...edgeRows.map(([key, date]) => [sessions(edge).doc(key), date === undefined ? {} : { date }])
    ]);
    const edgeBefore = await sessions(edge).get();
    const direct = await list(edge);
    for (const [bounds, limit, nextLimit] of [[{}, 1, 150], [{}, undefined], [{}, 150],
      [{ startDate: utc }, 1, 150], [{ endDate: utc }, 150, 1],
      [{ startDate: '2024-02-29T00:00:00.000Z', endDate: '2024-02-29T23:00:00.000Z' }, 150],
      [{ startDate: iso(-1), endDate: iso(-1) }, 1]]) {
      const expected = direct.filter(row => {
        const decoded = decode(row.date instanceof sdk.Timestamp ? at(row.date.seconds, row.date.nanoseconds) : row.date);
        // Stored Timestamp comparisons use the exact tuple, not the projection's ms rounding.
        const instant = row.date instanceof sdk.Timestamp ? row.date.toMillis() : Date.parse(decoded);
        return decoded !== null && (!bounds.startDate || instant >= Date.parse(bounds.startDate)) &&
          (!bounds.endDate || instant <= Date.parse(bounds.endDate));
      }).map(row => row.id);
      const items = await drainStored(edge, { ...bounds, ...(limit !== undefined && { limit }) }, nextLimit);
      assert.deepEqual(items.map(row => row.id), expected);
      assert.equal(new Set(items.map(row => row.id)).size, items.length);
    }
    // Check the prefix pair on adjacent limit-one pages, independently of the bulk ties.
    const pair = teamId + '-prefix';
    await profiles[0].update({ parentTeamIds: [teamId, ...scopeIds, edge, pair],
      parentOf: [teamId, ...scopeIds, edge, pair].map(id => ({ teamId: id, playerId: 'player-a' })) });
    await create(edgeRows.filter(([key]) => key.startsWith('prefix-')).map(([key, date]) => [sessions(pair).doc(key), { date }]));
    const pairDirect = await list(pair);
    assert.equal(pairDirect.length, 2);
    assert(pairDirect.every(row => decode(row.date) === utc));
    assert.deepEqual((await drainStored(pair, { limit: 1 })).map(row => row.id), pairDirect.map(row => row.id));

    for (const actor of [env.unauthenticatedContext(), env.authenticatedContext(unrelated)]) {
      await assert.rejects(getDirect(actor.firestore(), 'getPracticeSessions')(edge), { code: 'permission-denied' });
    }
    assert.equal((await getDirect(env.authenticatedContext(owner).firestore(), 'getPracticeSessions')(edge)).length, direct.length);
    assert.deepEqual((await sessions(edge).get()).docs.map(doc => [doc.data(), doc.updateTime]),
      edgeBefore.docs.map(doc => [doc.data(), doc.updateTime]));
    assert.equal((await run({ teamId: other, eventId: 'duplicate' }, unrelated)).items[0].title, 'Other team');
  } finally {
    await env.cleanup();
  }
}

async function verifyHouseholdRemovals({ t, db, teamId, createDoc, seedProfile, seed, handlers, eventId }) {
  const { listParentPracticeSessions, revokeHouseholdMemberAccess, removeParentFromPlayer } = handlers;
  const secondTeam = teamId + '-unrelated';
  const known = 'canonical', legacy = 'legacy';
  const context = uid => ({ auth: { uid, token: { email_verified: true, firebase: { sign_in_provider: 'password' } } } });
  const own = (ref, fields) => createDoc(ref.path, fields);
  await seed(secondTeam, [['unrelated', { ...makePracticeData(), eventId }]]);
  await createDoc('securityPolicies/verifiedEmail', { mode: 'enforce' });
  const originalTransaction = db.runTransaction.bind(db);

  // Index-only profiles use team access only when parentOf is absent.
  for (const links of [{}, { parentOf: [] }, { parentOf: null }, { parentOf: 'invalid' }]) {
    for (const otherKeys of [[], [secondTeam + '::other']]) {
      const uid = randomUUID(), organizerUserId = randomUUID(), id = teamId + '-' + uid;
      const grant = { organizerUserId, teamId: id, playerId: known };
      const profile = await seedProfile(uid, { ...links, parentTeamIds: [id, secondTeam],
        parentPlayerKeys: [id + '::' + known, ...otherKeys], roles: ['parent'] });
      await createDoc('publicUserProfiles/' + uid, { discoveryTeamIds: [id, secondTeam] });
      await createDoc('teams/' + id, { ownerId: organizerUserId });
      await createDoc('teams/' + id + '/players/' + known, { active: true });
      const membership = await own(db.collection('users/' + organizerUserId + '/familyMemberships').doc(),
        { ...grant, userId: uid, status: 'active' });
      await own(db.collection('accessCodes').doc(), { ...grant, familyMembershipId: membership.id,
        type: 'household_invite', status: 'accepted', used: true, usedBy: uid });
      const read = (teamId, input) => listParentPracticeSessions.run({ teamId, ...input }, context(uid));
      const explicit = Object.hasOwn(links, 'parentOf');
      const readOther = async () => {
        const results = [];
        for (const input of [{}, { eventId }]) {
          if (explicit) await assert.rejects(read(secondTeam, input), { code: 'permission-denied' });
          else {
            const result = await read(secondTeam, input);
            assert.equal(result.items[0].id, 'unrelated');
            results.push(result);
          }
        }
        return results;
      };
      const before = await readOther();
      for (let attempt = 0; attempt < 2; attempt++) {
        await revokeHouseholdMemberAccess.run({ membershipId: membership.id }, context(organizerUserId));
        assert.deepEqual(await readOther(), before);
        const updated = (await profile.get()).data();
        assert.equal(Object.hasOwn(updated, 'parentOf'), explicit);
        assert.deepEqual(updated.parentTeamIds, [secondTeam]);
        assert.deepEqual(updated.parentPlayerKeys, otherKeys);
        for (const input of [{}, { eventId }]) await assert.rejects(read(id, input), { code: 'permission-denied' });
      }
    }
  }

  for (const isPublic of [false, true]) {
    for (const reverse of [false, true]) {
      for (const first of [known, legacy]) {
        for (const route of ['household', 'roster', ...(!isPublic && first === known ? ['both'] : [])]) {
          const uid = randomUUID(), organizer = randomUUID(), stranger = randomUUID();
          const id = teamId + '-' + uid;
          const knownLink = { teamId: id, playerId: known };
          const legacyLink = { teamId: id, childId: legacy };
          const links = reverse ? [legacyLink, knownLink] : [knownLink, legacyLink];
          const otherLink = { teamId: secondTeam, playerId: 'other' };
          const otherKey = secondTeam + '::other';
          const key = playerId => id + '::' + playerId;
          const grant = { parentOf: [...links, legacyLink, otherLink],
            parentTeamIds: [id, secondTeam], parentPlayerKeys: [key(known), otherKey, key(legacy)], roles: ['parent'] };
          const teamRef = await createDoc('teams/' + id, { ownerId: organizer, isPublic });
          const profile = await seedProfile(uid, grant);
          const projection = await createDoc('publicUserProfiles/' + uid, { discoveryTeamIds: [id, secondTeam] });
          const event = { ...makePracticeData(), eventId };
          await seed(id, [['practice', event], ['older', { ...event, eventId: 'other', date: at(1) }]]);
          const records = {};
          for (const playerId of [known, legacy]) {
            const player = await own(teamRef.collection('players').doc(playerId), { active: true });
            const contact = await own(player.collection('private').doc('profile'), { parents: [{ userId: uid }, { uid: stranger }] });
            const membership = await own(db.collection('users/' + organizer + '/familyMemberships').doc(),
              { organizerUserId: organizer, userId: uid, teamId: id, playerId, status: 'active' });
            const code = await own(db.collection('accessCodes').doc(), { organizerUserId: organizer, teamId: id,
              playerId, familyMembershipId: membership.id, type: 'household_invite', status: 'accepted', used: true, usedBy: uid });
            records[playerId] = { player, contact, membership, code };
          }
          const allRefs = [teamRef, profile, projection, ...Object.values(records).flatMap(Object.values)];
          const state = async () => (await db.getAll(...allRefs)).map(doc => [doc.data(), doc.updateTime]);
          const run = input => listParentPracticeSessions.run({ teamId: id, ...input }, context(uid));
          const household = (playerId, caller = organizer) => revokeHouseholdMemberAccess.run(
            { membershipId: records[playerId].membership.id }, context(caller));
          const roster = (playerId, caller = organizer) => removeParentFromPlayer.run(
            { teamId: id, playerId, parentUserId: uid }, context(caller));
          const next = first === known ? legacy : known;
          const expectedHit = await run({ eventId });
          const expectedMiss = await run({ eventId: 'missing' });
          const list = async () => {
            const pages = [];
            let cursor;
            do {
              const page = await run({ limit: 1, ...(cursor && { cursor }) });
              pages.push(page);
              assert(pages.length < 8);
              cursor = page.nextCursor;
            } while (cursor !== null);
            assert.deepEqual(pages.flatMap(page => page.items.map(item => item.id)), ['practice', 'older']);
            return pages;
          };
          const expectedPages = await list();
          if (!isPublic && !reverse && first === known && route === 'household') {
            const target = records[first];
            const unverified = context(organizer);
            Object.assign(unverified.auth.token, { email: 'fixture-email-claim', email_verified: false });
            const beforeUnverified = await state();
            await assert.rejects(revokeHouseholdMemberAccess.run({ membershipId: target.membership.id }, unverified),
              { code: 'failed-precondition' });
            assert.deepEqual(await state(), beforeUnverified);

            const pending = await own(db.collection('users/' + organizer + '/familyMemberships').doc(),
              { organizerUserId: organizer, teamId: id, playerId: first, status: 'pending' });
            const pendingGrant = await own(db.collection('accessCodes').doc(), { organizerUserId: organizer,
              familyMembershipId: pending.id, type: 'household_invite', status: 'pending', used: false });
            const shellResult = await revokeHouseholdMemberAccess.run({ membershipId: pending.id }, context(organizer));
            assert.equal(shellResult.revokedUserId, null);
            assert.equal((await pending.get()).get('status'), 'removed');
            assert.equal((await pendingGrant.get()).get('status'), 'revoked');
            assert.deepEqual(await state(), beforeUnverified);

            const grantRef = await own(db.collection('accessCodes').doc(), { type: 'parent_invite',
              teamId: id, playerId: first, status: 'accepted', used: true, usedBy: uid });
            const readBack = async refs => (await db.getAll(...refs)).map(doc => [doc.data(), doc.updateTime]);
            const untouched = [profile, projection, target.player, target.contact, grantRef];
            const beforeIndependent = await readBack(untouched);
            const previousAudit = (await db.getAll(target.membership, target.code)).map(doc => doc.data());
            assert.equal((await household(first)).preservedPlayerAccess, true);
            assert.equal((await target.membership.get()).get('status'), 'removed');
            assert.equal((await target.code.get()).get('status'), 'revoked');
            assert.deepEqual(await readBack(untouched), beforeIndependent);
            const reset = db.batch();
            reset.set(target.membership, previousAudit[0]);
            reset.set(target.code, previousAudit[1]);
            reset.delete(grantRef);
            await reset.commit();
          }
          const before = await state();
          await assert.rejects(household(first, stranger), { code: 'not-found' });
          await assert.rejects(roster(first, stranger), { code: 'permission-denied' });
          assert.deepEqual(await state(), before);

          const checkRemoval = async (playerId, revocation) => {
            const { contact, membership, code } = records[playerId];
            const [p, m, c] = await db.getAll(contact, membership, code);
            assert.deepEqual(p.get('parents'), [{ uid: stranger }]);
            assert.equal(m.get('status'), revocation ? 'removed' : 'active');
            assert.equal(c.get('status'), revocation ? 'revoked' : 'accepted');
          };
          const checkGrants = async expectedPlayer => {
            const updated = (await profile.get()).data();
            assert.deepEqual(updated.parentTeamIds, expectedPlayer ? [id, secondTeam] : [secondTeam]);
            assert.deepEqual(updated.parentPlayerKeys, grant.parentPlayerKeys.filter(k => k === otherKey ||
              (expectedPlayer && k === key(expectedPlayer))));
            assert.deepEqual(updated.parentOf, grant.parentOf.filter(link => link.teamId === secondTeam ||
              (expectedPlayer && (link.playerId ?? link.childId) === expectedPlayer)));
            assert.deepEqual(updated.roles, grant.roles);
          };

          if (route === 'both') {
            // Force a terminal callback rejection after real transaction writes are staged.
            // Neither the projection nor any grant/audit write may reach the emulator.
            const stop = new Error('fixture aborted before commit');
            const failed = t.mock.method(db, 'runTransaction', work => originalTransaction(async tx => {
              await work(tx);
              throw stop;
            }));
            try { await assert.rejects(household(first), stop); }
            finally { failed.mock.restore(); }
            assert.deepEqual(await state(), before);

            // Hold the first transaction before commit and start the other real writer.
            // Alternate which writer starts first for both child orders.
            const [writeFirst, writeSecond] = reverse ? [roster, household] : [household, roster];
            const staged = Promise.withResolvers(), release = Promise.withResolvers(), competing = Promise.withResolvers();
            let begun = 0;
            const barrier = t.mock.method(db, 'runTransaction', (work, options) => {
              const rank = ++begun;
              if (rank === 2) competing.resolve();
              return originalTransaction(async tx => {
                const result = await work(tx);
                if (rank === 1) { staged.resolve(); await release.promise; }
                return result;
              }, options);
            });
            const a = writeFirst(first);
            let b;
            try {
              await Promise.race([staged.promise, a.then(() => assert.fail('writer committed without staging'))]);
              b = writeSecond(next);
              await Promise.race([competing.promise, b.then(() => assert.fail('competing writer did not start'))]);
            } finally {
              release.resolve();
              try { await Promise.allSettled([a, b]); }
              finally { barrier.mock.restore(); }
            }
            await Promise.all([a, b]);
            await checkRemoval(first, !reverse);
            await checkRemoval(next, reverse);
          } else {
            const write = route === 'household' ? household : roster;
            await write(first);
            await checkRemoval(first, route === 'household');
            await checkGrants(next);
            assert.deepEqual((await records[next].contact.get()).get('parents'), [{ userId: uid }, { uid: stranger }]);
            assert.deepEqual((await projection.get()).get('discoveryTeamIds'), [id, secondTeam]);
            assert.deepEqual(await run({ eventId }), expectedHit);
            assert.deepEqual(await run({ eventId: 'missing' }), expectedMiss);
            assert.deepEqual(await list(), expectedPages);
            await write(first); // old removal can be retried without restoring or losing keys.
            await checkGrants(next);
            await write(next);
            await checkRemoval(next, route === 'household');
            if (route === 'household') assert.deepEqual((await projection.get()).get('discoveryTeamIds'), [secondTeam]);
          }
          const after = await state();
          for (const unchanged of [teamRef, ...Object.values(records).map(record => record.player)]) {
            assert.deepEqual(after[allRefs.indexOf(unchanged)], before[allRefs.indexOf(unchanged)]);
          }
          await checkGrants(null);
          for (const input of [{}, { eventId }, { limit: 1, cursor: expectedPages[0].nextCursor }]) {
            await assert.rejects(run(input), { code: 'permission-denied' });
          }
          assert.equal((await listParentPracticeSessions.run({ teamId: secondTeam, eventId },
            context(uid))).items[0].id, 'unrelated');
        }
      }
    }
  }
}


test('Classic uses versioned masked snapshot anchors and splits one persisted tick past 366 days', async () => {
  await withPracticeFixture(async ({ db, teamId, seed, sessions }) => {
    const start = Date.parse('2024-01-01') / 1000;
    const rows = [
      ['invalid', { date: 'invalid' }],
      ['upper', { date: at(start + WIDTH, 2000) }],
      ['edge', { date: at(start, 2000) }],
      ['overflow', { date: at(start, 1000) }],
      [' z ', { date: null }],
      [' a ', { date: null }],
      ['undated', {}]
    ];
    const collection = sessions(teamId);
    await seed(teamId, rows);
    const oracle = (await collection.orderBy('date', 'desc').get()).docs.map(doc => doc.id);
    const read = (limit, cursor) => readPracticePage({
      firestore: db, FirestoreTimestamp: Timestamp, documentId: FieldPath.documentId, HttpsError
    }, { teamId, projection: 'classic-v1', limit, ...(cursor && { cursor }) }, 'stored-v1');
    const first = await read(6);
    assert.deepEqual(ids(first), ['invalid', 'upper', 'edge']);
    const second = await read(2, roundTrip(first.nextCursor));
    assert.deepEqual(ids(second), ['overflow', ' z ']);
    const anchor = await collection.doc(' z ').get();
    assert.deepEqual(second.nextCursor, { kind: 'classicStored', teamId, afterId: ' z ',
      seconds: anchor.updateTime.seconds, nanoseconds: anchor.updateTime.nanoseconds });
    for (let retry = 0; retry < 2; retry++) {
      const last = await read(1, roundTrip(second.nextCursor));
      assert.deepEqual([...ids(first), ...ids(second), ...ids(last)], oracle);
      assert.equal(last.nextCursor, null);
    }
    await anchor.ref.update({ title: 'changed' });
    await assert.rejects(read(1, second.nextCursor), { code: 'invalid-argument' });
    const afterTitle = (await read(2, first.nextCursor)).nextCursor;
    await anchor.ref.update({ date: FieldValue.delete() });
    await assert.rejects(read(1, afterTitle), { code: 'invalid-argument' });
    await collection.doc('edge').delete();
    await assert.rejects(read(1, first.nextCursor), { code: 'invalid-argument' });
    const fresh = await read(6);
    assert.deepEqual(ids(fresh), ['invalid', 'upper']);
    assert.deepEqual(ids(await read(6, fresh.nextCursor)), ['overflow', ' a ']);
  });
});

// Last: the real index holds the default Firestore instance from this fixture.
test('T1–T7/T11: registered callable preserves mixed pages, exact parity and current household access', t =>
  withPracticeFixture(async ({ db, teamId, sessions, seed, seedProfile, create, createDoc }) => {
    const handlers = require('../index.js');
    const { listParentPracticeSessions } = handlers;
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
    const team = await createDoc('teams/' + teamId, { isPublic: false });
    const player = await createDoc(team.path + '/players/player-b', { active: true });
    const privateProfile = await createDoc(player.path + '/private/profile',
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
    const ordered = { ...req, order: 'stored-v1' };
    const orderedFirst = await run(ordered);
    assert(orderedFirst.nextCursor);
    const orderedResume = { ...ordered, cursor: roundTrip(orderedFirst.nextCursor) };
    const orderedItems = [];
    cursor = undefined;
    let orderedPages = 0;
    do {
      const input = { ...ordered, ...(cursor && { cursor }) };
      const page = await run(input);
      assert.deepEqual(await run(input, second), page);
      orderedItems.push(...page.items);
      cursor = roundTrip(page.nextCursor);
      assert(++orderedPages < 15);
    } while (cursor !== null);
    assert.deepEqual(orderedItems.map(item => item.id).sort(), items.map(item => item.id).sort());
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
    // Keep in sync with the indexed legacy proof table in docs/codebase/ARCHITECTURE.md.
    const matching = { userId: second };
    const unrelatedContact = { userId: unrelated, status: 'active' };
    const fields = ['userId', 'uid', 'authUid', 'accountUserId', 'memberUserId', 'parentUserId', 'guardianUserId'];
    const positiveFields = new Set(['userId', 'uid', 'accountUserId', 'parentUserId']);
    const proofCases = [
      ['no proof', {}, false],
      ['current contact', matching, true],
      ['active', { ...matching, status: 'active' }, true],
      ['accepted', { ...matching, status: 'accepted' }, true],
      ...['pending', 'Active', ' accepted ', '', null, 1].map(status =>
        ['non-grant status ' + JSON.stringify(status), { ...matching, status }, false]),
      ['matching aliases', Object.fromEntries(fields.map(field => [field, second])), true],
      ...fields.flatMap(field => [
        ['nested ' + field, { [field]: second }, positiveFields.has(field)],
        ['padded ' + field, { [field]: ' ' + second + ' ' }, false],
        ['other ' + field, { [field]: unrelated }, false],
        ['matching revocation ' + field, { [field]: second, status: 'Revoked' }, false, true],
        ['padded removal ' + field, { [field]: ' ' + second + ' ', status: ' removed ' }, false, true],
        ['other revocation ' + field, { [field]: unrelated, status: ' REVOKED ' }, true, true]
      ]),
      ...fields.filter(field => field !== 'userId').map(field =>
        ['contradictory ' + field, { ...matching, [field]: unrelated }, false]),
      ['guardian contradicts accountUserId', { accountUserId: second, guardianUserId: unrelated }, false],
      ['authUid takes precedence over accountUserId', { authUid: unrelated, accountUserId: second }, false],
      ['shadowed account', { authUid: unrelated, accountUserId: second, status: 'revoked' }, true, true],
      ['shadowed fallback', { parentUserId: unrelated, guardianUserId: second, status: 'removed' }, true, true],
      ['roster subject before fallback', { uid: second, parentUserId: unrelated, status: 'revoked' }, false, true],
      ['fallback subject before guardian', { parentUserId: second, guardianUserId: unrelated, revoked: true }, false, true],
      ['roster subject before guardian', { memberUserId: second, guardianUserId: unrelated, revokedAt: at(1) }, false, true],
      ['member removal timestamp', { memberUserId: second, removedAt: 0 }, false, true],
      ['lowercase removal', { ...matching, status: 'removed' }, false, true],
      ['lowercase revocation', { ...matching, status: 'revoked' }, false, true],
      ['padded mixed case revocation', { ...matching, status: ' ReVoKeD ' }, false, true]
    ];
    const controls = [[ordered, orderedFirst], [exact, await run(exact)]];
    const writeRoster = (publicFields, privateFields) => {
      const batch = db.batch();
      batch.set(player, publicFields);
      batch.set(privateProfile, privateFields);
      return batch.commit();
    };
    const resetRoster = () => writeRoster({ guardianUserId: second }, {});
    const check = async (call, response, allowed, label) => {
      if (allowed) assert.deepEqual(await call, response, label);
      else await assert.rejects(call, { code: 'permission-denied' }, label);
    };
    let matrixChecks = 0;
    for (const [label, contact, allowed, withPriorProof = false] of proofCases) {
      for (const onPublic of [true, false]) {
        for (const combined of [false, true]) {
          const apply = () => {
            const fields = { parents: [contact] };
            const otherContact = withPriorProof ? matching : unrelatedContact;
            const opposite = combined ? { parents: [otherContact] } : {};
            const pub = onPublic ? fields : opposite;
            const priv = onPublic ? opposite : fields;
            return writeRoster(withPriorProof ? { ...pub, guardianUserId: second } : pub, priv);
          };
          const placement = label + (onPublic ? ', public' : ', private') + (combined ? ', combined' : ', alone');
          await apply();
          for (const [input, response] of controls) {
            await check(run(input, second), response, allowed, placement + ', initial');
            ++matrixChecks;
          }
          for (const [input, response] of controls) {
            await resetRoster();
            // Count proof snapshots, not the stored list pager's transaction.
            // Change the fixture before the second proof's first real read.
            let verifications = 0;
            const transaction = db.runTransaction.bind(db);
            const held = t.mock.method(db, 'runTransaction', (read, options) => transaction(tx => {
              const getAll = tx.getAll.bind(tx);
              let counted = false;
              tx.getAll = async (...refs) => {
                if (!counted && refs[0]?.path === profiles[1].path) {
                  counted = true;
                  if (++verifications === 2) await apply();
                }
                return getAll(...refs);
              };
              return read(tx);
            }, options));
            try {
              await check(run(input, second), response, allowed, placement + ', final');
              assert.equal(verifications, 2, placement);
              ++matrixChecks;
            } finally {
              held.mock.restore();
            }
          }
        }
      }
    }
    assert.equal(matrixChecks, proofCases.length * 16);
    t.diagnostic(`${matrixChecks} indexed proof checks (list/exact, initial/final, both sources, alone/combined)`);
    await player.set({ active: true });
    await privateProfile.update({ parents: [{ uid: second, status: 'revoked' }] });
    await player.update({ parentUserId: second });
    for (const input of [req, orderedResume, exact]) await assert.rejects(run(input, second), { code: 'permission-denied' });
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
    await verifyHouseholdRemovals({ t, db, teamId, createDoc, seedProfile, seed, handlers,
      eventId: exact.eventId });
    await verifyStoredOrder({ db, teamId, sessions, create, run, first, profiles, other, unrelated });
  }));
