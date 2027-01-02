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

function setup(steps = {}, profile = valid, roster = {}) {
  const verifications = [];
  const stages = [], queries = [], profiles = { parent: profile, second: valid };
  async function read(stage, fallback) {
    stages.push(stage);
    return Object.hasOwn(steps, stage) ? await steps[stage](fallback) : fallback();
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
    doc(path) { return { path, get: () => read(path, () => {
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
        getAll: (...args) => {
          const { fieldMask } = args.pop();
          const paths = args.map(ref => ref.path);
          if (!paths[0]?.startsWith('users/')) return read(fieldMask ? 'anchor' : 'hydrate', () => []);
          verifications.push({ paths, fieldMask });
          return read('verify', () => paths.map(path => {
            const data = path.startsWith('users/') ? profiles[path.split('/')[1]] : roster[path];
            return { ref: { path }, exists: data !== undefined, data: () => data };
          }));
        }
      });
      return read('complete', () => result);
    }
  };
  return { stages, queries, profiles, roster, verifications, call: createListParentPracticeSessionsHandler({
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

const aliasProfile = { parentTeamIds: [teamId], parentPlayerKeys: ['team::player'],
  parentOf: [{ teamId, childId: 'player' }] };

test('legacy relationship returns the identical projection in all modes', async () => {
  const roster = {
    'teams/team': {},
    'teams/team/players/player': {},
    'teams/team/players/player/private/profile': { parents: [{ accountUserId: 'parent', status: 'accepted' }] }
  };
  for (const input of [list, { ...list, cursor: cursor() }, exact, { ...exact, eventId: 'missing' }]) {
    const steps = { exact: () => input.eventId === 'event' ? [row()] : [] };
    const legacy = setup(steps, aliasProfile, roster);
    const canonical = setup(steps);
    assert.deepEqual(await legacy.call(input, context()), await canonical.call(input, context()));
    assert.equal(legacy.verifications.length, 2);
    assert.equal(canonical.verifications.length, 0);
  }
});

const teamPath = 'teams/team';
const playerPath = teamPath + '/players/player';
const privatePath = playerPath + '/private/profile';
const liveRoster = () => ({
  [teamPath]: { isPublic: true },
  [playerPath]: { guardianUserId: 'parent' }
});

test('legacy access needs an exact indexed, active and uncontradicted roster relationship', async () => {
  const alias = aliasProfile.parentOf[0];
  for (const [profile, changes] of [
    [{ ...aliasProfile, parentPlayerKeys: ['team::other'] }, {}],
    [{ ...aliasProfile, parentTeamIds: [] }, {}],
    [{ ...aliasProfile, parentOf: [{ ...alias, playerId: null }, alias] }, {}],
    [{ ...aliasProfile, parentOf: [{ ...alias, playerId: 'other' }, { teamId, childId: 'different' }] }, {}],
    [{ ...aliasProfile, parentOf: [link('other')] }, {}],
    [{ ...aliasProfile, parentOf: [] }, {}],
    [aliasProfile, { [teamPath]: undefined }],
    [aliasProfile, { [teamPath]: { status: ' Disabled ' } }],
    [aliasProfile, { [playerPath]: undefined }],
    [aliasProfile, { [playerPath]: { guardianUserId: 'parent', archived: true } }],
    [aliasProfile, { [playerPath]: { parentUserId: 'parent', status: 'inactive' } }],
    [aliasProfile, { [playerPath]: { parents: [{ userId: 'parent', uid: 'other' }] } }],
    [aliasProfile, { [playerPath]: {}, [privatePath]: { parents: [{ uid: 'parent', status: 'pending' }] } }],
    ...[{ status: 'removed' }, { status: 'revoked' }, { revoked: true }, { removedAt: 0 },
      { revokedAt: Timestamp.fromMillis(1) }].map(fields => [aliasProfile, {
      [privatePath]: { parents: [{ parentUserId: 'parent', ...fields }] }
    }])
  ]) {
    const { call, queries } = setup({}, profile, { ...liveRoster(), ...changes });
    await rejects(call(exact, context()), 'permission-denied');
    assert.deepEqual(queries, []);
  }
  for (const parentOf of [[alias, link()], [link(), alias], [link(), { ...alias, childId: 'other' }]]) {
    const { call, verifications } = setup({}, { ...aliasProfile, parentOf }, {
      ...liveRoster(), [privatePath]: { parents: [{ userId: 'different-parent', uid: 'parent', status: 'revoked' }] }
    });
    assert.equal((await call(exact, context())).teamId, teamId);
    assert.deepEqual(verifications.map(({ paths }) => paths),
      Array(2).fill(['users/parent', teamPath, playerPath, privatePath]));
  }
});

test('legacy roster proof matches roster reader and removal writer identities across 2,187 contact shapes', async () => {
  const { normalizeRosterParentContact } = await import('../../js/roster-profile-fields.js');
  const { createRemoveParentFromPlayerHandler } = require('../parent-link-removal-core.cjs');
  const { buildRosterParentScrubPlan } = require('../account-deletion-core.cjs');
  const fields = ['userId', 'uid', 'authUid', 'accountUserId', 'memberUserId', 'parentUserId', 'guardianUserId'];
  const positiveFields = ['userId', 'uid', 'parentUserId', 'accountUserId'];
  const parent = 'parent';
  const contacts = Array.from({ length: 3 ** fields.length }, (_, index) => Object.fromEntries(
    fields.map((field, i) => [field, [undefined, parent, 'second'][Math.floor(index / 3 ** i) % 3]])
      .filter(([, value]) => value !== undefined)
  ));
  const removed = new Map(contacts.map(contact => [contact, new Set()]));
  const remove = createRemoveParentFromPlayerHandler({ HttpsError, firestore: {
    doc: path => ({ path }),
    runTransaction: run => run({
      get: async ({ path }) => ({
        exists: path === teamPath || path === playerPath,
        data: () => path === teamPath ? { ownerId: 'owner' } : path === playerPath ? { parents: contacts } : undefined
      }),
      update: ({ path }, { parents }) => {
        assert.equal(path, playerPath);
        const retained = new Set(parents);
        for (const contact of contacts) if (!retained.has(contact)) removed.get(contact).add(removing);
      }
    })
  } });
  let removing;
  for (removing of [parent, 'second']) {
    await remove({ teamId, playerId: 'player', parentUserId: removing }, context('owner'));
  }
  for (const [index, contact] of contacts.entries()) {
    const rosterUid = normalizeRosterParentContact(contact)?.userId;
    assert.deepEqual([...removed.get(contact)], rosterUid ? [rosterUid] : [], 'writer contact ' + index);
    const revokesParent = rosterUid ? rosterUid === parent :
      buildRosterParentScrubPlan({ parents: [contact] }, parent).parentsChanged;
    const positive = positiveFields.some(field => contact[field] === parent) &&
      Object.values(contact).every(id => id === parent);
    for (const [base, extra, allowed] of [
      [{}, {}, positive],
      [{ guardianUserId: parent }, { status: 'revoked' }, !revokesParent]
    ]) {
      const { call, queries } = setup({}, aliasProfile, {
        [teamPath]: {}, [playerPath]: base, [privatePath]: { parents: [{ ...contact, ...extra }] }
      });
      const outcome = await call(exact, context()).catch(error => error.code);
      assert.equal(typeof outcome === 'string' ? outcome : outcome.teamId,
        allowed ? teamId : 'permission-denied', JSON.stringify({ index, contact, extra }));
      assert.equal(queries.length, allowed ? 1 : 0);
    }
  }
});

test('negative status decision agrees with the household helper without normalizing grants', async () => {
  const { hasIndependentPlayerAccessReference } = require('../household-access-core.cjs');
  for (const word of ['removed', 'revoked', 'active', 'accepted', 'pending', '']) {
    for (const status of [word, word.toUpperCase(), ' ' + word + ' ', ' ' + word.toUpperCase() + ' ']) {
      for (const id of ['parent', 'second']) {
        const contact = { userId: id, status };
        const independent = hasIndependentPlayerAccessReference({
          invitedUserId: id, teamId, playerId: 'player', player: { parents: [contact] }
        });
        for (const path of [playerPath, privatePath]) {
          for (const scalar of [false, true]) {
            const roster = { [teamPath]: {}, [playerPath]: scalar ? { guardianUserId: 'parent' } : {} };
            roster[path] = { ...roster[path], parents: [contact] };
            const allowed = scalar ? id !== 'parent' || independent :
              id === 'parent' && (status === 'active' || status === 'accepted');
            const { call, queries } = setup({}, aliasProfile, roster);
            if (allowed) assert.equal((await call(exact, context())).teamId, teamId);
            else await rejects(call(exact, context()), 'permission-denied');
            assert.equal(queries.length, allowed ? 1 : 0);
          }
        }
      }
    }
  }
});

test('snapshot proof uses masked, exact unique refs, batches and current profile only', async () => {
  const aliases = Array.from({ length: 10 }, (_, i) => ({ teamId, childId: 'nonmatch-' + i }));
  for (const reverse of [false, true]) {
    const parentOf = [...aliases, aliasProfile.parentOf[0], aliasProfile.parentOf[0]];
    if (reverse) parentOf.reverse();
    const profile = { ...aliasProfile, parentOf, parentPlayerKeys: parentOf.map(l => teamId + '::' + l.childId) };
    const { call, verifications } = setup({}, profile, liveRoster());
    await call(exact, context());
    assert.deepEqual(verifications.map(({ paths }) => paths.length), reverse ? [22, 4] : [22, 4, 4]);
    for (const { paths, fieldMask } of verifications) {
      assert.equal(new Set(paths).size, paths.length);
      assert.deepEqual(fieldMask, ['parentTeamIds', 'parentOf', 'parentPlayerKeys', 'active', 'archived',
        'status', 'parentUserId', 'guardianUserId', 'parents']);
    }
  }
  const { call, queries } = setup({ 'users/parent': () => ({ exists: true, data: () => aliasProfile }) },
    { ...aliasProfile, parentPlayerKeys: [] }, liveRoster());
  await rejects(call(exact, context()), 'permission-denied');
  assert.deepEqual(queries, []);
});

test('verification fails closed on incomplete, wrong-path, duplicate and undecodable SDK reads', async () => {
  for (const failRead of [1, 2]) {
    for (const corrupt of [() => { throw new Error('transport'); }, docs => docs.slice(1),
      docs => docs.map(d => ({ ...d, ref: { path: 'unexpected' } })),
      docs => docs.fill(docs[0], 1), docs => docs.map(d => ({ ...d, data: () => 'undecodable' }))]) {
      let reads = 0;
      const steps = { verify: fallback => {
        const snapshots = fallback();
        return ++reads === failRead ? corrupt(snapshots) : snapshots.reverse();
      } };
      const { call, queries } = setup(steps, aliasProfile, liveRoster());
      await rejects(call(exact, context()), 'unavailable');
      assert.equal(queries.length, failRead - 1);
      assert.equal((await call(exact, context())).teamId, teamId);
    }
  }
});

test('held legacy success requires the same independently verified child after selection', async () => {
  const changes = [
    ({ profiles }) => { delete profiles.parent; },
    ({ profiles }) => { profiles.parent = { parentTeamIds: [teamId] }; },
    ({ profiles }) => { profiles.parent = { ...aliasProfile, parentOf: [link(teamId, 'other')] }; },
    ({ profiles }) => { profiles.parent = { ...aliasProfile, parentTeamIds: [] }; },
    ({ profiles }) => { profiles.parent = { ...aliasProfile, parentPlayerKeys: [] }; },
    ({ roster }) => { roster[teamPath] = { archived: true }; },
    ({ roster }) => { roster[playerPath] = { ...roster[playerPath], active: false }; },
    ({ roster }) => { roster[playerPath] = {}; },
    ({ roster }) => { roster[privatePath] = { parents: [{ uid: 'parent', revoked: true }] }; },
    ({ roster }) => { roster[privatePath] = { parents: [{ authUid: 'parent', status: 'revoked' }] }; },
    ({ roster }) => { roster[playerPath].parents = [{ memberUserId: 'parent', removedAt: 123 }]; },
    ({ roster }) => { roster[playerPath] = { parents: [{ userId: 'parent', memberUserId: 'second' }] }; },
    ({ roster }) => {
      roster[playerPath] = {};
      roster[privatePath] = { parents: [{ authUid: 'second', accountUserId: 'parent' }] };
    },
    ({ profiles }) => { profiles.parent = { ...aliasProfile, parentOf: [link()] }; }
  ];
  for (const [input, stage, docs] of [[list, 'seed', []],
    [{ ...list, cursor: cursor('text', 'old') }, 'candidates', [row()]],
    [{ ...list, cursor: cursor('millis') }, 'candidates', []],
    [exact, 'exact', [row()]], [{ ...exact, eventId: 'missing' }, 'exact', []]]) {
    for (const [index, change] of changes.entries()) {
      for (const fail of [false, true]) {
        const started = Promise.withResolvers(), held = Promise.withResolvers();
        const steps = { [stage]: () => { started.resolve(); return held.promise; },
          anchor: () => [row()], hydrate: () => [row()] };
        const fixture = setup(steps, aliasProfile, liveRoster());
        const auth = context();
        const old = fixture.call(input, auth);
        await started.promise;
        auth.auth.uid = 'second';
        change(fixture);
        const normalizes = index === changes.length - 1;
        const checked = !fail && normalizes ? old : rejects(old, fail ? 'unavailable' : 'permission-denied');
        const release = () => fail ? held.reject(new Error('interrupted page')) : held.resolve(docs);
        delete steps[stage];
        if (index % 2 === 0) { release(); await checked; }
        const changedProfile = fixture.profiles.parent;
        const retry = fixture.call(exact, context());
        const hasCanonicalAccess = changedProfile &&
          (changedProfile.parentOf === undefined || changedProfile.parentOf[0]?.playerId);
        if (hasCanonicalAccess) assert.equal((await retry).teamId, teamId);
        else await rejects(retry, 'permission-denied');
        assert.equal((await fixture.call(exact, auth)).teamId, teamId);
        if (index % 2 === 1) { release(); await checked; }
        fixture.profiles.parent = aliasProfile;
        delete fixture.roster[privatePath];
        Object.assign(fixture.roster, liveRoster());
        assert.equal((await fixture.call(exact, context())).teamId, teamId);
      }
    }
  }
});

test('frozen historical output cannot establish a missing legacy player key', async () => {
  const historical = { ...aliasProfile, parentPlayerKeys: [] };
  const fixture = setup({}, historical, liveRoster());
  for (const input of [list, { ...list, cursor: cursor('text', 'old') }, exact, { ...exact, eventId: 'missing' }]) {
    await rejects(fixture.call(input, context()), 'permission-denied');
  }
});

test('both removal writers preserve current indexed survivors without switching held proof', async () => {
  const { buildUpdatedUserParentGrants } = require('../parent-link-removal-core.cjs');
  const { buildHouseholdAccessRevocationPlan } = require('../household-access-core.cjs');
  const canonical = link(teamId, 'sibling'), alias = aliasProfile.parentOf[0];
  const uid = 'parent', organizer = 'organizer';
  const rosterRemoval = (profile, playerId) => ({
    userUpdate: buildUpdatedUserParentGrants(profile, teamId, playerId),
    privateProfileUpdate: { parents: [] }
  });
  const householdRemoval = (userData, playerId, privateProfile) => buildHouseholdAccessRevocationPlan({
    organizerUserId: organizer, membershipId: 'member', userData, privateProfile,
    membership: { organizerUserId: organizer, status: 'active', userId: uid, teamId, playerId },
    accessCodes: [{ id: 'code', type: 'household_invite', organizerUserId: organizer,
      familyMembershipId: 'member', used: true, usedBy: uid, status: 'accepted' }]
  });
  for (const remove of [householdRemoval, rosterRemoval]) {
    for (const parentOf of [[canonical, alias], [alias, canonical]]) {
      for (const first of ['sibling', 'player']) {
        for (const [input, stage, docs] of [[list, 'seed', []],
          [{ ...list, cursor: cursor('text', 'old') }, 'candidates', [row()]],
          [exact, 'exact', [row()]], [{ ...exact, eventId: 'missing' }, 'exact', []]]) {
          const mixed = { ...aliasProfile, parentOf,
            parentPlayerKeys: [...aliasProfile.parentPlayerKeys, 'team::sibling'] };
          const reference = setup({}, { parentOf: [canonical], parentTeamIds: [teamId] });
          const waiting = Promise.withResolvers(), held = Promise.withResolvers();
          const steps = { [stage]: () => { waiting.resolve(); return held.promise; },
            anchor: () => [row()], hydrate: () => [row()] };
          const oldContact = { parents: [{ userId: uid }] };
          const roster = { [teamPath]: {}, [playerPath]: {}, [privatePath]: oldContact,
            [teamPath + '/players/sibling']: {}, [teamPath + '/players/sibling/private/profile']: oldContact };
          const fixture = setup(steps, mixed, roster);
          const pending = fixture.call(input, context());
          const checked = parentOf[0] === (first === 'player' ? alias : canonical)
            ? rejects(pending, 'permission-denied') : pending;
          await waiting.promise;
          const removeChild = id => {
            const path = teamPath + '/players/' + id + '/private/profile';
            const change = remove(fixture.profiles.parent, id, fixture.roster[path]);
            fixture.profiles.parent = change.userUpdate;
            fixture.roster[path] = change.privateProfileUpdate;
          };
          removeChild(first);
          delete steps[stage];
          held.resolve(docs);
          await checked;
          const survivor = first === 'player' ? 'sibling' : 'player';
          assert.deepEqual(fixture.profiles.parent.parentPlayerKeys, [teamId + '::' + survivor]);
          for (const fresh of [list, exact, { ...exact, eventId: 'missing' }]) {
            assert.deepEqual(await fixture.call(fresh, context()), await reference.call(fresh, context()));
          }
          removeChild(survivor);
          for (const fresh of [list, input, exact]) await rejects(fixture.call(fresh, context()), 'permission-denied');
        }
      }
    }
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

const projection = 'classic-v1';
const classicList = { ...ordered, projection };
const classicExact = { ...exact, projection };
const classicCursor = { kind: 'classicStored', teamId, afterId: ' session ', seconds: 0, nanoseconds: 1000000 };

test('Classic mode has independent exact and list envelopes, including genuine empties', async () => {
  const { call } = setup({ exact: () => [row()] });
  const exactHit = await call(classicExact, context());
  assert.deepEqual(Object.keys(exactHit).sort(), ['items', 'limit', 'nextCursor', 'projection', 'teamId']);
  assert.equal(exactHit.projection, projection);
  assert.deepEqual(exactHit.items[0].date, { kind: 'text', value: '2026-01-01T00:00:00.000Z' });
  assert.equal(exactHit.nextCursor, null);
  assert.equal(Object.hasOwn(await call(exact, context()), 'projection'), false);
  const empty = setup().call;
  assert.deepEqual(await empty(classicList, context()), { teamId, items: [], limit: 100, nextCursor: null, projection });
  assert.deepEqual(await empty(classicExact, context()), { teamId, items: [], limit: 1, nextCursor: null, projection });
});

test('Classic rejects malformed envelopes and cursors before any reads', async () => {
  for (const input of [
    { ...list, projection }, { ...classicList, projection: undefined }, { ...classicList, projection: 'Classic-v1' },
    { ...classicList, startDate: null }, { ...classicList, endDate: null }, { ...classicExact, order: ordered.order },
    { ...classicExact, cursor: classicCursor }, { ...classicExact, limit: 2 }, { ...classicExact, eventId: ' event ' },
    { ...classicExact, eventId: 'a'.repeat(257) }, ...[0, 151, 1.5].map(limit => ({ ...classicList, limit })),
    ...[null, cursor(), storedTime, { ...classicCursor, teamId: 'other' }, { ...classicCursor, afterId: 'a/b' },
      { ...classicCursor, seconds: -62135596801 }, { ...classicCursor, seconds: 253402300800 },
      { ...classicCursor, nanoseconds: 1e9 }, { ...classicCursor, nanoseconds: -1 },
      { ...classicCursor, extra: true }, { ...classicCursor, [Symbol()]: true },
      { ...classicCursor, get seconds() { assert.fail('accessor ran'); } }]
      .map(cursor => ({ ...classicList, cursor }))
  ]) {
    const { call, stages } = setup();
    await rejects(call(input, context()), 'invalid-argument');
    assert.deepEqual(stages, []);
  }
  const ordinary = setup();
  await rejects(ordinary.call({ ...ordered, cursor: classicCursor }, context()), 'invalid-argument');
  assert(!ordinary.stages.some(stage => stage.includes('/practiceSessions')));
});

test('Classic captures a valid continuation before waiting for the first profile', async () => {
  const held = Promise.withResolvers();
  const anchor = row(null);
  anchor.id = classicCursor.afterId;
  anchor.ref.path = 'teams/team/practiceSessions/' + anchor.id;
  const next = row('3/8/2026 1:55 AM');
  let first = true;
  const { call, stages } = setup({
    'users/parent': async fallback => {
      if (first) { first = false; await held.promise; }
      return fallback();
    },
    anchor: () => [anchor], candidates: () => [next], hydrate: () => [next]
  });
  const input = { ...classicList, cursor: { ...classicCursor } };
  const pending = call(input, context());
  Object.assign(input, { teamId: 'other', projection: 'unknown', order: 'unknown', limit: 1 });
  Object.assign(input.cursor, { afterId: 'wrong', nanoseconds: 0 });
  held.resolve();
  const page = await pending;
  assert.deepEqual([page.teamId, page.projection, page.limit, page.nextCursor], [teamId, projection, 100, null]);
  assert.equal(page.items[0].date.value, '3/8/2026 1:55 AM');
  assert.deepEqual(stages.filter(stage => stage.includes('/practiceSessions')), ['teams/team/practiceSessions']);
});

test('Classic fails closed during held first, continuation, terminal-empty and independent exact reads', async () => {
  const prior = row(null);
  prior.id = classicCursor.afterId;
  prior.ref.path = 'teams/team/practiceSessions/' + prior.id;
  for (const [input, stage, docs] of [
    [classicList, 'candidates', [row()]],
    [{ ...classicList, cursor: classicCursor }, 'candidates', [row()]],
    [{ ...classicList, cursor: classicCursor }, 'candidates', []],
    [classicExact, 'exact', [row()]],
    [{ ...classicExact, eventId: 'miss' }, 'exact', []]
  ]) {
    for (const fault of ['removed', 'replaced', 'verify', 'read']) {
      const started = Promise.withResolvers(), held = Promise.withResolvers();
      let failFinal = false;
      const steps = { [stage]: () => { started.resolve(); return held.promise; },
        anchor: () => [prior], hydrate: () => docs,
        verify: fallback => { if (failFinal) throw Error('read failed'); return fallback(); } };
      const fixture = setup(steps, aliasProfile, liveRoster());
      fixture.profiles.second = { parentTeamIds: ['other'] };
      const running = rejects(fixture.call(input, context()), ['verify', 'read'].includes(fault)
        ? 'unavailable' : 'permission-denied');
      await started.promise;
      delete steps[stage];
      if (fault === 'removed') fixture.profiles.parent = { ...aliasProfile, parentTeamIds: [] };
      if (fault === 'replaced') {
        fixture.profiles.parent = { parentTeamIds: [teamId], parentOf: [link(teamId, 'replacement')] };
      }
      failFinal = fault === 'verify';
      assert.deepEqual(await fixture.call({ ...classicList, teamId: 'other' }, context('second')),
        { teamId: 'other', projection, items: [], limit: 100, nextCursor: null });
      if (fault === 'read') held.reject(Error('read failed')); else held.resolve(docs);
      await running;
      if (fault === 'removed') await rejects(fixture.call(input, context()), 'permission-denied');
      fixture.profiles.parent = aliasProfile;
      failFinal = false;
      assert.equal((await fixture.call(input, context())).projection, projection);
    }
  }
});
