'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createListParentPracticeSessionsHandler } = require('../parent-practice-sessions-callable.cjs');
const { Timestamp } = require('firebase-admin/firestore');
const { HttpsError } = require('firebase-functions/v1/https');

const teamId = 'team';
const list = { teamId }, exact = { teamId, eventId: 'event' };
const ordered = { ...list, order: 'stored-v1' };
const storedTime = { teamId, kind: 'storedTime', startDate: null, endDate: null, upper: null, after: null };
const cursor = (kind = 'text', afterId = null) => ({ teamId, kind, startDate: null, endDate: null, afterId });
const context = (uid = 'parent', provider = 'password') =>
  ({ auth: { uid, token: { firebase: { sign_in_provider: provider }, email_verified: false } } });
const link = (teamId = 'team', playerId = 'player') => ({ teamId, playerId });
const valid = { parentTeamIds: [teamId], parentOf: [link()] };
const errors = {
  unauthenticated: 'Sign in to continue.',
  'permission-denied': 'Parent access required.',
  'invalid-argument': 'Invalid practice request.',
  unavailable: 'Practices are unavailable.'
};
const rejects = (promise, code) => assert.rejects(promise, error =>
  error instanceof HttpsError && error.code === code && error.message === errors[code] && error.details === undefined);
const row = (date = '2026-01-01T00:00:00.000Z', title = 'Practice') => ({
  id: 'session', exists: true, get: () => date, data: () => ({ date, title, eventId: exact.eventId }),
  ref: { path: 'teams/team/practiceSessions/session', parent: { parent: { id: teamId } } },
  updateTime: Timestamp.fromMillis(1)
});

function setup(steps = {}, profile = valid) {
  const stages = [], queries = [], profiles = { parent: profile, second: valid };
  async function read(stage, fallback) {
    stages.push(stage);
    return Object.hasOwn(steps, stage) ? await steps[stage]() : fallback();
  }
  function query(ops = []) {
    const result = { ops, get: async () => {
      queries.push(ops);
      const stage = ops[0][1] === 'eventId' ? 'exact' : ops.some(op => op[2] === '<') ? 'older' :
        ops.some(op => op[0] === 'select') ? 'seed' : 'page';
      return { docs: await read(stage, () => []) };
    } };
    for (const method of ['where', 'orderBy', 'select', 'limit', 'startAfter']) {
      result[method] = (...args) => query([...ops, [method, ...args]]);
    }
    return result;
  }
  const firestore = {
    doc(path) { return { get: () => read(path, () => {
      const data = profiles[path.split('/')[1]];
      return { exists: data !== undefined, data: () => data };
    }) }; },
    collection(path) {
      stages.push(path);
      return { ...query(), doc: id => ({ path: path + '/' + id }) };
    },
    async runTransaction(run, options) {
      assert.deepEqual(options, { readOnly: true });
      const result = await run({
        get: async q => ({ docs: await read(q.ops.at(-1)[1] === 1 ? 'numeric' : 'candidates', () => []) }),
        getAll: (...args) => read(args.at(-1).fieldMask ? 'anchor' : 'hydrate', () => [])
      });
      return read('complete', () => result);
    }
  };
  return { stages, queries, profiles, call: createListParentPracticeSessionsHandler({
    firestore, FirestoreTimestamp: Timestamp, HttpsError, documentId: () => '__name__'
  }) };
}

test('T6: only current parent links grant list, continuation and exact access', async () => {
  for (const input of [list, { ...list, cursor: cursor() }, ordered, { ...ordered, cursor: storedTime }, exact]) {
    for (const auth of [undefined, {}, { auth: { uid: 'parent' } }, context('parent', 'anonymous'),
      context('parent', ''), context('parent', ' padded'), context('bad/id'), context(' ')]) {
      const { call, stages } = setup();
      await rejects(call(input, auth), 'unauthenticated');
      assert.deepEqual(stages, []);
    }
    for (const profile of [null, {}, { role: 'admin' }, { role: 'coach' }, { role: 'assistant' },
      { role: 'volunteer' }, { role: 'owner' }, { role: 'player' }, { role: 'scorekeeper' },
      { ...valid, parentTeamIds: [] }, { ...valid, parentTeamIds: ['other'] },
      ...[[], null, {}, [link('other')], [{ teamId, childId: 'player' }], [link(teamId, '__bad__'), link()],
        [link(teamId, 'p/1')], [link(teamId, ' p')], [link(teamId, 'p\u0000')]].map(parentOf => ({ ...valid, parentOf }))]) {
      const { call, stages } = setup({}, profile);
      await rejects(call(input, context()), 'permission-denied');
      assert.deepEqual(stages, ['users/parent']);
    }
    for (const profile of [{ parentTeamIds: [teamId] }, { ...valid, role: 'coach' },
      { parentTeamIds: [teamId, 'other'], parentOf: [link(), link('other'), link('irrelevant', null)] }]) {
      const { call, stages } = setup({}, profile);
      assert.equal((await call(input, context())).teamId, teamId);
      assert.equal(stages.at(-1), 'users/parent');
    }
  }
  const { call, profiles, stages } = setup();
  delete profiles.parent;
  const auth = context();
  Object.assign(auth.auth.token, valid, { admin: true });
  await rejects(call(list, auth), 'permission-denied');
  assert.deepEqual(stages, ['users/parent']);
});

test('T10/T11: strict envelopes and scoped, bounded exact results', async () => {
  const getter = () => assert.fail('accessor was called');
  const iso = ms => new Date(ms).toISOString();
  const startDate = iso(0), endDate = iso(366 * 86400000);
  const callableCursor = () => {};
  delete callableCursor.name;
  delete callableCursor.length;
  Object.assign(Object.setPrototypeOf(callableCursor, null), cursor());
  for (const input of [null, [], Object.create(list), {}, { ...list, uid: 'parent' }, { ...list, ...valid },
    { ...list, [Symbol()]: 1 }, { get teamId() { return getter(); } },
    ...['/', '.', '__all__', '\uD800', 'x'.repeat(129), ' x', 'a\n'].map(teamId => ({ teamId })),
    ...[null, undefined, 0, 151, 1.5, '1'].map(limit => ({ ...list, limit })),
    { ...list, startDate, endDate: iso(366 * 86400000 + 1) }, { ...list, startDate: endDate, endDate: startDate },
    ...[null, undefined, '2026-02-30T00:00:00.000Z', '2026-01-01T00:00:00+00:00'].map(startDate => ({ ...list, startDate })),
    ...[null, undefined, 1, callableCursor, { ...cursor(), teamId: 'other' }, { ...cursor(), endDate },
      { ...cursor(), get kind() { return getter(); } },
      { ...cursor(), kind: 'time', upper: { get seconds() { return getter(); } } }].map(cursor => ({ ...list, cursor })),
    { ...exact, startDate }, { ...exact, cursor: cursor() }, { ...exact, limit: 2 },
    ...[null, undefined, '', ' ', 'a/b', '..', '__bad__', 'x'.repeat(257)].map(eventId => ({ ...exact, eventId }))]) {
    const { call, stages } = setup();
    await rejects(call(input, context()), 'invalid-argument');
    assert(stages.every(stage => stage === 'users/parent'));
  }
  for (const limit of [1, 150, undefined]) {
    const { call } = setup();
    const input = Object.assign(Object.create(null), list, { startDate, endDate }, limit === undefined ? {} : { limit });
    assert.equal((await call(input, context())).limit, limit ?? 100);
  }
  for (const input of [exact, { ...exact, limit: 1 }]) {
    const { call, queries, stages } = setup();
    assert.deepEqual(await call(input, context()), { teamId, items: [], limit: 1, nextCursor: null });
    assert.deepEqual(queries, [[['where', 'eventId', '==', 'event'], ['limit', 1]]]);
    assert.deepEqual(stages, ['users/parent', 'teams/team/practiceSessions', 'exact', 'users/parent']);
  }
  for (const kind of ['text', 'millis']) {
    const { call, stages } = setup();
    await rejects(call({ ...list, cursor: cursor(kind, 'gone') }, context()), 'invalid-argument');
    assert.deepEqual(stages, ['users/parent', 'teams/team/practiceSessions', 'anchor']);
  }
});

test('T10: captures scope, auth and nested Timestamp tuples before the first profile read', async () => {
  const held = Promise.withResolvers();
  const snap = { exists: true, data: () => valid };
  const input = { ...list, limit: 1, cursor: {
    teamId, startDate: null, endDate: null, kind: 'time',
    upper: { seconds: 10, nanoseconds: 1 }, after: { seconds: 9, nanoseconds: 2, id: ' prior ' }
  } };
  const auth = context();
  const { call, queries, stages } = setup({ 'users/parent': () => held.promise });
  const pending = call(input, auth);
  assert.deepEqual(stages, ['users/parent']);
  input.teamId = 'other';
  input.cursor.upper.seconds = 100;
  input.cursor.after.id = 'moved';
  input.limit = 150;
  auth.auth.uid = 'second';
  held.resolve(snap);
  assert.equal((await pending).limit, 1);
  assert(queries[0].some(op => op[0] === 'startAfter' && op[1].seconds === 9 && op[2] === ' prior '));
  assert.equal(queries[0][1][3].seconds, 10);
  assert.equal(stages.at(-1), 'users/parent');
});

test('T7: held list, advancing and exhausted continuations, and exact hit/miss recheck the original household', async () => {
  for (const [input, stage, docs] of [[list, 'seed', []],
    [{ ...list, cursor: cursor('text', 'old') }, 'candidates', [row()]],
    [{ ...list, limit: 1, cursor: cursor() }, 'candidates', [row(null), row(null)]],
    [{ ...list, cursor: cursor('millis') }, 'candidates', []],
    [{ ...ordered, cursor: cursor('storedText', 'old') }, 'hydrate', [row()]],
    [{ ...ordered, limit: 1 }, 'candidates', [row(null), row(null)]],
    [{ ...ordered, cursor: storedTime }, 'seed', []],
    [{ ...ordered, cursor: cursor('storedMillis') }, 'candidates', []], [exact, 'exact', [row()]], [exact, 'exact', []]]) {
    for (const [first, fail, changed] of [[true, false, { ...valid, parentOf: [] }],
      [false, false, undefined], [true, true, { ...valid, parentTeamIds: [] }], [false, true, {}],
      [false, false, { ...valid, parentOf: [link(teamId, 'remaining')] }]]) {
      const waiting = Promise.withResolvers(), held = Promise.withResolvers();
      let reads = 0;
      const steps = { page: () => [row(Timestamp.fromMillis(1704067200000), 'Second household')],
        anchor: () => [row()], candidates: () => [row()], hydrate: () => [row()],
        [stage]: () => {
        if (reads++) return [row(undefined, 'Revised')];
        waiting.resolve();
        return held.promise;
      } };
      const { call, stages, profiles } = setup(steps);
      const old = call(input, context());
      await waiting.promise;
      profiles.parent = changed;
      const keptLink = changed?.parentOf?.length === 1;
      const checked = !fail && keptLink ? old : rejects(old, fail ? 'unavailable' : 'permission-denied');
      const release = () => fail ? held.reject(new Error('read interrupted')) : held.resolve(docs);
      assert.equal(stages.filter(op => op === 'users/parent').length, 1);
      if (first) { release(); await checked; }
      const second = await call({ ...list, startDate: '2024-01-01T00:00:00.000Z',
        endDate: '2024-01-02T00:00:00.000Z' }, context('second'));
      assert.deepEqual(second.items.map(item => item.title), ['Second household']);
      assert.equal(stages.at(-1), 'users/second');
      if (!first) { release(); await checked; }
      if (!fail && keptLink) assert.equal(stages.at(-1), 'users/parent');
      if (!keptLink) {
        const before = stages.length;
        await rejects(call(input, context()), 'permission-denied');
        assert.deepEqual(stages.slice(before), ['users/parent']);
      }
      profiles.parent = valid;
      steps.exact = () => [row(undefined, 'Revised')];
      assert.deepEqual((await call(exact, context())).items.map(item => item.title), ['Revised']);
      assert.equal(stages.at(-1), 'users/parent');
    }
  }
});

test('T12: every reader failure is atomic and only deliberate validation has that code', async () => {
  const time = row(Timestamp.fromMillis(1700000000000));
  const text = { ...list, cursor: cursor('text', 'old') };
  const storedText = { ...ordered, cursor: cursor('storedText', 'old') };
  const failure = () => { throw Object.assign(new Error('private backend text'), { code: 'invalid-argument' }); };
  for (const [stage, input] of [['users/parent', list], ['final', exact], ['seed', list], ['page', list],
    ['older', list], ['anchor', text], ['candidates', text], ['numeric', text], ['hydrate', text],
    ['complete', text], ['exact', exact], ['final', storedText], ['anchor', storedText], ['candidates', storedText],
    ['hydrate', storedText], ['partial hydration', storedText], ['seed', { ...ordered, cursor: storedTime }],
    ['candidates', { ...ordered, cursor: cursor('storedMillis') }], ['projection', text], ['partial hydration', text]]) {
    let reads = 0;
    const steps = { seed: () => [time], page: () => [time], candidates: () => [row()],
      anchor: () => [row()], hydrate: () => [row()], exact: () => [row()] };
    if (stage === 'final') steps['users/parent'] = () => reads++ ? failure() : { exists: true, data: () => valid };
    else if (stage === 'projection' || stage === 'partial hydration') {
      steps.hydrate = () => stage === 'projection' ? [{ ...row(), data: failure }] : [];
    } else steps[stage] = failure;
    const { call, stages } = setup(steps);
    await rejects(call(input, context()), 'unavailable');
    const profileReads = stage === 'final' ? 2 : 1;
    assert.equal(stages.filter(op => op === 'users/parent').length, profileReads);
    assert(stages.includes(({ final: 'users/parent', projection: 'complete', 'partial hydration': 'hydrate' })[stage] ?? stage));
    delete steps['users/parent'];
    steps.exact = () => [row(undefined, 'Recovered')];
    assert.equal((await call(exact, context())).items[0].title, 'Recovered');
    assert.equal(stages.at(-1), 'users/parent');
  }
});

test('stored-v1 positions are strict and cannot cross request modes, bounds or teams', async () => {
  const badGetter = () => assert.fail('getters cannot run');
  const text = cursor('storedText', 'anchor');
  const { upper, ...missingUpper } = storedTime;
  const { after, ...missingAfter } = storedTime;
  const lower = { seconds: 10, nanoseconds: 999999999 };
  for (const input of [
    { ...exact, order: 'stored-v1' }, { ...ordered, order: 'stored-v2' }, { ...ordered, order: undefined },
    { ...ordered, get order() { return badGetter(); } },
    ...[text, storedTime, cursor('storedMillis')].map(cursor => ({ ...list, cursor })),
    ...[cursor(), cursor('millis'), { ...storedTime, kind: 'time', upper: lower }].map(cursor => ({ ...ordered, cursor })),
    { ...ordered, endDate: '2024-02-29T00:00:00.000Z', cursor: text },
    ...[missingUpper, missingAfter, { ...storedTime, after: { ...lower, id: 'a' } },
      { ...storedTime, upper: { ...lower, extra: true } },
      { ...storedTime, upper: { ...lower, nanoseconds: 1000000000 } },
      { ...storedTime, upper: lower, after: { ...lower, seconds: 11, id: 'a' } },
      { ...storedTime, upper: { ...lower, get seconds() { return badGetter(); } } },
      { ...text, afterId: undefined }, { ...text, extra: true }, { ...text, teamId: 'other' },
      { ...text, get afterId() { return badGetter(); } }].map(cursor => ({ ...ordered, cursor }))
  ]) {
    const { call, stages } = setup();
    await rejects(call(input, context()), 'invalid-argument');
    assert(stages.every(stage => stage === 'users/parent'));
  }
  for (const anchors of [[], [row(1)], [row(null)], [row(Timestamp.fromMillis(1))]]) {
    const { call, stages } = setup({ anchor: () => anchors });
    await rejects(call({ ...ordered, cursor: text }, context()), 'invalid-argument');
    assert.deepEqual(stages, ['users/parent', 'teams/team/practiceSessions', 'anchor']);
  }
});
