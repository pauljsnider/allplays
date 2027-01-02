'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Timestamp } = require('firebase-admin/firestore');
const { HttpsError } = require('firebase-functions/v1/https');
const { readPracticePage } = require('../parent-practice-pages.cjs');

const teamId = 'team';
const position = (kind, afterId = null, scope = {}) =>
  ({ kind, teamId, startDate: null, endDate: null, afterId, ...scope });
const row = (id, date) => ({
  id, exists: true, get: () => date, ref: { path: 'teams/team/practiceSessions/' + id },
  updateTime: Timestamp.fromMillis(1)
});
const iso = ms => new Date(ms).toISOString();

function fake({ pages = [], anchors = [], hydrate, fault } = {}) {
  const calls = [];
  const collection = {
    doc: id => ({ path: 'teams/team/practiceSessions/' + id }),
    where: (...args) => chain([['where', ...args]]),
    orderBy: (...args) => chain([['orderBy', ...args]])
  };
  function chain(ops) {
    const query = { ops, get: () => get('time', ops) };
    for (const method of ['where', 'orderBy', 'select', 'limit', 'startAfter']) {
      query[method] = (...args) => chain([...ops, [method, ...args]]);
    }
    return query;
  }
  async function get(stage, ops) {
    calls.push([stage, ops]);
    if (fault === stage) throw new Error(stage);
    return { docs: await pages.shift() };
  }
  const firestore = {
    collection(path) { calls.push(['collection', path]); return collection; },
    runTransaction(run, options) {
      calls.push(['transaction', options]);
      return run({
        get: query => get(query.ops.at(-1)[1] === 1 ? 'probe' : 'candidates', query.ops),
        async getAll(...refs) {
          const masked = refs.at(-1).fieldMask;
          calls.push([masked ? 'anchor' : 'hydrate', refs]);
          if (fault === calls.at(-1)[0]) throw new Error(fault);
          return masked ? anchors : hydrate;
        }
      });
    }
  };
  return { deps: { firestore, FirestoreTimestamp: Timestamp, HttpsError, documentId: () => '__name__' }, calls };
}

test('T9: an exhausted Timestamp reader hands off without additional reads', async () => {
  const { deps, calls } = fake({ pages: [[]] });
  assert.deepEqual(await readPracticePage(deps, { teamId }), { docs: [], limit: 100, nextCursor: position('text') });
  assert.deepEqual(calls.map(([stage]) => stage), ['collection', 'time']);
});

test('T8b/T9: masked ID scan consumes skips, not lookahead or the row widening the span', async () => {
  const width = 366 * 86400000;
  const rows = [row('a', 0), row('b', iso(0)), row('c', iso(width)), row('d', iso(width + 1))];
  const { deps, calls } = fake({ pages: [rows], anchors: [row(' prior ', null)], hydrate: rows.slice(1, 3) });
  assert.deepEqual(await readPracticePage(deps, { teamId, limit: 4, cursor: position('text', ' prior ') }),
    { docs: rows.slice(1, 3), limit: 4, nextCursor: position('text', 'c') });
  assert.deepEqual(calls, [
    ['collection', 'teams/team/practiceSessions'], ['transaction', { readOnly: true }],
    ['anchor', [row(' prior ').ref, { fieldMask: ['date'] }]],
    ['candidates', [['orderBy', '__name__', 'asc'], ['select', 'date'],
      ['startAfter', calls[3][1][2][1]], ['limit', 5]]],
    ['hydrate', rows.slice(1, 3).map(doc => doc.ref)]
  ]);
  assert.equal(calls[3][1][2][1].id, ' prior ');

  const skips = [row('a'), row('b', 0), row('c', 'invalid'), row('d', 1)];
  for (const [rows, afterId, expected, probe] of [
    [skips.slice(0, 3), null, position('text', 'b'), false],
    [skips.slice(2), 'b', position('millis'), true],
    [[], null, null, true]
  ]) {
    const { deps, calls } = fake({ pages: [rows, rows.slice(-1)], anchors: [skips[1]] });
    assert.deepEqual(await readPracticePage(deps, { teamId, limit: 2, cursor: position('text', afterId) }),
      { docs: [], limit: 2, nextCursor: expected });
    assert.deepEqual(calls.filter(([s]) => s === 'probe' || s === 'hydrate').map(([s]) => s), probe ? ['probe'] : []);
  }
});

test('T8b/T10a: numeric predicate and anchor include truncated epoch fractions and skipped zero', async () => {
  const scope = { startDate: iso(-1), endDate: iso(0) };
  const rows = [row('fraction', 0.75), row('zero', 0), row('negative', -1.75)];
  const { deps, calls } = fake({ pages: [rows], anchors: [row('anchor', 0)], hydrate: [rows[0], rows[2]] });
  const page = await readPracticePage(deps, { teamId, ...scope, cursor: position('millis', 'anchor', scope) });
  assert.deepEqual(page, { docs: [rows[0], rows[2]], limit: 100, nextCursor: null });
  assert.deepEqual(calls[3][1].slice(0, 5), [['where', 'date', '>', -2], ['where', 'date', '<', 1],
    ['orderBy', 'date', 'desc'], ['orderBy', '__name__', 'desc'], ['select', 'date']]);
  for (const anchors of [[], [row('anchor', null)], [row('anchor', -2)], [row('anchor', 1)], [row('anchor', Infinity)]]) {
    const { deps, calls } = fake({ anchors });
    await assert.rejects(readPracticePage(deps, { teamId, ...scope, cursor: position('millis', 'anchor', scope) }),
      { code: 'invalid-argument', message: 'Invalid practice request.' });
    assert.deepEqual(calls.map(([s]) => s), ['collection', 'transaction', 'anchor']);
  }
});

test('T10a: rejects invalid envelopes and positions before collection access without invoking getters', async () => {
  const getter = () => assert.fail('accessor invoked');
  const valid = position('text');
  for (const input of [
    { get cursor() { return getter(); } }, { limit: '1' }, { teamId: ' team' }, { unexpected: true },
    { startDate: iso(0), endDate: iso(366 * 86400000 + 1) }, { cursor: null }, { cursor: 2 },
    ...[{ ...valid, get kind() { return getter(); } }, { ...valid, get afterId() { return getter(); } },
      { ...valid, kind: 'time' }, { ...valid, kind: 'other' }, { ...valid, teamId: 'other' },
      { ...valid, [Symbol()]: true }, { ...valid, endDate: iso(0) }, { ...valid, afterId: '/' },
      { ...valid, afterId: '\uD800' }, Object.create(valid)].map(cursor => ({ cursor }))
  ]) {
    const { deps, calls } = fake();
    await assert.rejects(readPracticePage(deps, Object.defineProperties({ teamId }, Object.getOwnPropertyDescriptors(input))),
      { code: 'invalid-argument', message: 'Invalid practice request.' });
    assert.deepEqual(calls, []);
  }
});

test('T10b: read failures and partial, reordered, wrong-path or stale hydration never return a page', async () => {
  const a = row('a', iso(0)), b = row('b', iso(1));
  for (const fault of ['time', 'anchor', 'candidates', 'probe', 'hydrate']) {
    const { deps } = fake({ fault, anchors: [row('old')], pages: [[a, b], []] });
    const input = fault === 'time' ? {} : { cursor: position('text', 'old') };
    await assert.rejects(readPracticePage(deps, { teamId, ...input }), { message: fault });
  }
  for (const hydrate of [[a], [a, b, b], [b, a], [a, row('other')], [a, { ...b, exists: false }],
    [a, { ...b, updateTime: Timestamp.fromMillis(2) }]]) {
    const { deps } = fake({ pages: [[a, b], []], hydrate });
    await assert.rejects(readPracticePage(deps, { teamId, cursor: position('text') }),
      /Practice page snapshot changed/);
  }
});

test('T10b: overlapping teams settle in either order and failures leave a fresh retry', async () => {
  for (const kind of ['time', 'text', 'millis']) for (const first of [true, false]) for (const fail of [true, false]) {
    const failure = new Error('older read failed');
    const still = Promise.withResolvers(), current = Promise.withResolvers();
    const value = row('old', kind === 'text' ? iso(1) : kind === 'time' ? Timestamp.fromMillis(1) : 1);
    const old = fake({ pages: [still.promise, kind === 'time' ? [value] : [], []], hydrate: [value] });
    const newer = fake({ pages: [current.promise] });
    const oldInput = { teamId, ...(kind !== 'time' && { cursor: position(kind) }) };
    const oldDone = readPracticePage(old.deps, oldInput).then(page => page, error => error);
    const newDone = readPracticePage(newer.deps, { teamId: 'newer' });
    const settleOld = () => fail ? still.reject(failure) : still.resolve([value]);
    if (first) {
      settleOld();
      await oldDone;
    }
    current.resolve([]);
    assert.deepEqual(await newDone, { docs: [], limit: 100, nextCursor: position('text', null, { teamId: 'newer' }) });
    if (!first) settleOld();
    const result = await oldDone;
    if (fail) assert.equal(result, failure);
    else assert.deepEqual(result.docs, [value]);
    const retry = fake({ pages: [[value], kind === 'time' ? [value] : [], []], hydrate: [value] });
    assert.deepEqual((await readPracticePage(retry.deps, oldInput)).docs, [value]);
  }
});

test('stored order starts with masked descending strings and advances past a malformed anchor', async () => {
  const valid = row('z', '2024-02-29T01:00:00.000+01:00');
  const skip = row('skip', 'invalid');
  const { deps, calls } = fake({ pages: [[skip, valid], [valid]], anchors: [skip], hydrate: [valid] });
  const request = { teamId, limit: 1 };
  const first = await readPracticePage(deps, request, 'stored-v1');
  assert.deepEqual(first, { docs: [], limit: 1, nextCursor: position('storedText', 'skip') });
  assert.deepEqual(calls[2], ['candidates', [['where', 'date', '>=', ''],
    ['orderBy', 'date', 'desc'], ['orderBy', '__name__', 'desc'], ['select', 'date'], ['limit', 2]]]);
  const page = await readPracticePage(deps, { ...request, cursor: first.nextCursor }, 'stored-v1');
  assert.deepEqual(page, { docs: [valid], limit: 1,
    nextCursor: { kind: 'storedTime', teamId, startDate: null, endDate: null, upper: null, after: null } });
  assert.deepEqual(calls.slice(3).map(([stage]) => stage), ['collection', 'transaction', 'anchor', 'candidates', 'hydrate']);
  assert.deepEqual(calls[5][1], [skip.ref, { fieldMask: ['date'] }]);
  assert.deepEqual(calls[6][1].at(-2), ['startAfter', skip]);
});

const classic = { teamId, projection: 'classic-v1' };
const readClassic = (deps, input) => readPracticePage(deps, { ...classic, ...input }, 'stored-v1');
const classicCursor = afterId => ({ kind: 'classicStored', teamId, afterId, seconds: 0, nanoseconds: 1000000 });

test('Classic pages keep malformed positions and split immediately before the first nanosecond beyond 366 days', async () => {
  const min = Date.parse('2024-01-01') / 1000;
  const edge = min + 366 * 86400;
  const a = row('invalid', 'no date'), b = row('upper', new Timestamp(edge, 2));
  const c = row(' edge ', new Timestamp(min, 2)), d = row('overflow', new Timestamp(min, 1));
  const { deps, calls } = fake({ pages: [[a, b, c, d]], hydrate: [a, b, c] });
  assert.deepEqual(await readClassic(deps, { limit: 4 }), {
    docs: [a, b, c], limit: 4, nextCursor: classicCursor(c.id)
  });
  assert.deepEqual(calls[2], ['candidates', [['orderBy', 'date', 'desc'], ['orderBy', '__name__', 'desc'],
    ['select', 'date'], ['limit', 5]]]);
  assert.deepEqual(calls[3], ['hydrate', [a.ref, b.ref, c.ref]]);
  const next = fake({ pages: [[d]], anchors: [c], hydrate: [d] });
  assert.deepEqual(await readClassic(next.deps, { limit: 1, cursor: classicCursor(c.id) }),
    { docs: [d], limit: 1, nextCursor: null });
  assert.deepEqual(next.calls[3][1].at(-2), ['startAfter', c]);
});

test('Classic rejects missing, wrong-path, undated or edited anchors and fails incomplete hydration', async () => {
  const anchor = row(' anchor ', null);
  const next = row('next', 'bad date');
  for (const anchors of [[], [{ ...anchor, exists: false }], [row('wrong', null)], [row(anchor.id)],
    [{ ...anchor, updateTime: Timestamp.fromMillis(2) }]]) {
    const { deps, calls } = fake({ anchors });
    await assert.rejects(readClassic(deps, { cursor: classicCursor(anchor.id) }), { code: 'invalid-argument' });
    assert.deepEqual(calls.map(([stage]) => stage), ['collection', 'transaction', 'anchor']);
  }
  const { deps } = fake({ pages: [[next]], anchors: [anchor], hydrate: [] });
  await assert.rejects(readClassic(deps, { cursor: classicCursor(anchor.id) }), /Practice page snapshot changed/);
});
