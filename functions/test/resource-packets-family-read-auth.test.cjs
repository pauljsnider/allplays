'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResourcePacketsService, ROOT, taskId } = require('../resource-packets-core.cjs');

function createInMemoryDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]));
  function docRef(path) {
    return {
      id: path.split('/').pop(),
      path,
      async get() {
        const exists = store.has(path);
        return {
          id: path.split('/').pop(),
          ref: docRef(path),
          exists,
          data: () => (exists ? structuredClone(store.get(path)) : undefined)
        };
      }
    };
  }
  function makeQuery(basePath, filters = [], max = Infinity) {
    return {
      where(field, op, value) { return makeQuery(basePath, [...filters, { field, op, value }], max); },
      orderBy() { return makeQuery(basePath, filters, max); },
      startAfter() { return makeQuery(basePath, filters, max); },
      limit(count) { return makeQuery(basePath, filters, count); },
      async get() {
        const prefix = `${basePath}/`;
        const docs = [];
        for (const [docPath, data] of [...store.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          if (!docPath.startsWith(prefix)) continue;
          const rest = docPath.slice(prefix.length);
          if (rest.includes('/')) continue;
          if (!filters.every(({ field, op, value }) => (op === '==' ? data[field] === value : true))) continue;
          docs.push({ id: rest, ref: docRef(docPath), exists: true, data: () => structuredClone(data) });
          if (docs.length >= max) break;
        }
        return { docs, size: docs.length, empty: docs.length === 0 };
      }
    };
  }
  return {
    doc: docRef,
    collection: (path) => ({ path, ...makeQuery(path) }),
    collectionGroup: () => makeQuery('__empty__'),
    async runTransaction(fn) {
      return fn({ get: (target) => target.get() });
    }
  };
}

function createFixture() {
  const childATask = taskId('packet-1', 'child-a');
  const siblingTask = taskId('packet-1', 'sibling');
  const childBTask = taskId('packet-1', 'child-b');
  const teamBTask = taskId('packet-2', 'other-team-child');

  const db = createInMemoryDb({
    'users/parent-a': { active: true, email: 'parent-a@example.com', parentPlayerKeys: ['team-a::child-a'] },
    'users/parent-b': { active: true, email: 'parent-b@example.com', parentPlayerKeys: ['team-a::child-b'] },
    'users/player-a': { active: true, email: 'player-a@example.com', playerKeys: ['team-a::child-a'] },
    'teams/team-a': { ownerId: 'coach-a', name: 'Wildcats', active: true },
    'teams/team-b': { ownerId: 'coach-b', name: 'Eagles', active: true },
    'teams/team-a/players/child-a': { name: 'Child A', active: true, userId: 'player-a' },
    'teams/team-a/players/sibling': { name: 'Sibling A', active: true },
    'teams/team-a/players/child-b': { name: 'Child B', active: true },
    'teams/team-b/players/child-a': { name: 'Different child with the same ID', active: true },
    'teams/team-b/players/other-team-child': { name: 'Team B Child', active: true },
    [`${ROOT}/team-a/tasks/${childATask}`]: {
      teamId: 'team-a', assignmentId: 'packet-1', playerId: 'child-a', title: 'Child A Packet', withdrawn: false
    },
    [`${ROOT}/team-a/tasks/${siblingTask}`]: {
      teamId: 'team-a', assignmentId: 'packet-1', playerId: 'sibling', title: 'Sibling Packet', withdrawn: false
    },
    [`${ROOT}/team-a/tasks/${childBTask}`]: {
      teamId: 'team-a', assignmentId: 'packet-1', playerId: 'child-b', title: 'Child B Packet', withdrawn: false
    },
    [`${ROOT}/team-b/tasks/${teamBTask}`]: {
      teamId: 'team-b', assignmentId: 'packet-2', playerId: 'other-team-child', title: 'Team B Packet', withdrawn: false
    }
  });
  const auth = {
    async getUser(uid) {
      return { uid, email: `${uid}@example.com`, emailVerified: true, disabled: false };
    }
  };
  const service = createResourcePacketsService({ db, auth, enabled: () => true });
  return {
    service,
    ctx: (uid) => ({ auth: { uid, token: { email: `${uid}@example.com`, auth_time: 1_700_000_000 } } })
  };
}

test('authorized family recipient reads explicitly authorized player packets for authorized team', async () => {
  const { service, ctx } = createFixture();
  const byAssignment = await service.query(
    { view: 'family', teamId: 'team-a', playerId: 'child-a', assignmentId: 'packet-1' },
    ctx('parent-a')
  );
  assert.deepEqual(byAssignment.tasks.map((t) => t.title), ['Child A Packet']);

  const listResult = await service.query(
    { view: 'family', teamId: 'team-a', playerId: 'child-a' },
    ctx('player-a')
  );
  assert.deepEqual(listResult.tasks.map((t) => t.title), ['Child A Packet']);
});

test('sibling-player family packet read access is rejected', async () => {
  const { service, ctx } = createFixture();
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-a', playerId: 'sibling', assignmentId: 'packet-1' }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-a', playerId: 'sibling' }, ctx('player-a')),
    (error) => error.code === 'permission-denied'
  );
});

test('cross-household-player family packet read access is rejected', async () => {
  const { service, ctx } = createFixture();
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-a', playerId: 'child-a', assignmentId: 'packet-1' }, ctx('parent-b')),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-a', playerId: 'child-b' }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
});

test('cross-team family packet read access is rejected', async () => {
  const { service, ctx } = createFixture();
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-b', playerId: 'other-team-child', assignmentId: 'packet-2' }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-b', playerId: 'child-a', assignmentId: 'packet-1' }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-b', playerId: 'child-a' }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
});
