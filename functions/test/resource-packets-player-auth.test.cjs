'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createResourcePacketsService, ROOT, taskId } = require('../resource-packets-core.cjs');

function makeDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));
  const makeSnap = (path) => {
    const data = store.get(path);
    const id = path.split('/').pop();
    return { id, exists: data !== undefined, data: () => data, ref: { path } };
  };
  const makeQuery = (collectionPath, filters = []) => ({
    where(field, _op, value) { return makeQuery(collectionPath, [...filters, { field, value }]); },
    orderBy() { return this; },
    startAfter() { return this; },
    limit(n) { return { __query: true, collectionPath, filters, limit: n }; }
  });
  return {
    doc(path) { return { path }; },
    collection(path) { return makeQuery(path); },
    async runTransaction(fn) {
      const tx = {
        async get(target) {
          if (target?.__query) {
            const prefix = `${target.collectionPath}/`;
            const docs = [...store.entries()]
              .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
              .map(([path]) => makeSnap(path))
              .filter((snap) => target.filters.every((f) => snap.data()?.[f.field] === f.value))
              .slice(0, target.limit);
            return { docs, size: docs.length };
          }
          return makeSnap(target.path);
        }
      };
      return fn(tx);
    }
  };
}

function makeFixture(extraDocs = {}) {
  const p1TaskId = taskId('assign-1', 'player-1');
  const p2TaskId = taskId('assign-1', 'player-2');
  const p3TaskId = taskId('assign-1', 'player-3');
  const db = makeDb({
    'users/parent-1': { active: true, parentPlayerKeys: ['team-a::player-1'] },
    'users/player-user-1': { active: true, playerKeys: ['team-a::player-1'] },
    'users/coach-1': { active: true },
    'teams/team-a': { active: true, name: 'Team A', ownerId: 'coach-1' },
    'teams/team-a/players/player-1': { active: true, name: 'Pat One', userId: 'player-user-1' },
    'teams/team-a/players/player-2': { active: true, name: 'Sibling Two', userId: 'player-user-2' },
    'teams/team-a/players/player-3': { active: true, name: 'Other Household', userId: 'player-user-3' },
    [`${ROOT}/team-a/tasks/${p1TaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-1',
      playerId: 'player-1',
      title: 'Pat packet',
      withdrawn: false,
      items: []
    },
    [`${ROOT}/team-a/tasks/${p2TaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-1',
      playerId: 'player-2',
      title: 'Sibling packet',
      withdrawn: false,
      items: []
    },
    [`${ROOT}/team-a/tasks/${p3TaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-1',
      playerId: 'player-3',
      title: 'Cross-household packet',
      withdrawn: false,
      items: []
    },
    ...extraDocs
  });
  const auth = {
    async getUser(uid) {
      return { uid, email: `${uid}@example.com`, emailVerified: true, disabled: false };
    }
  };
  return createResourcePacketsService({ db, auth, enabled: () => true });
}

test('allows an authorized family recipient to read an assignment packet for the exact authorized player (#5409)', async () => {
  const service = makeFixture();
  const result = await service.query(
    { view: 'family', teamId: 'team-a', playerId: 'player-1', assignmentId: 'assign-1' },
    { auth: { uid: 'parent-1', token: { email: 'parent-1@example.com' } } }
  );
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].playerId, 'player-1');
});

test('rejects sibling-player and cross-household-player assignment packet reads within the same team (#5409)', async () => {
  const service = makeFixture();
  await assert.rejects(
    () => service.query(
      { view: 'family', teamId: 'team-a', playerId: 'player-2', assignmentId: 'assign-1' },
      { auth: { uid: 'player-user-1', token: { email: 'player-user-1@example.com' } } }
    ),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query(
      { view: 'family', teamId: 'team-a', playerId: 'player-3', assignmentId: 'assign-1' },
      { auth: { uid: 'parent-1', token: { email: 'parent-1@example.com' } } }
    ),
    (error) => error.code === 'permission-denied'
  );
});

test('fails closed when a stored assignment task record belongs to a different playerId (#5409)', async () => {
  const p1TaskId = taskId('assign-1', 'player-1');
  const service = makeFixture({
    [`${ROOT}/team-a/tasks/${p1TaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-1',
      playerId: 'player-2',
      title: 'Mismatched sibling packet',
      withdrawn: false,
      items: []
    }
  });
  await assert.rejects(
    () => service.query(
      { view: 'family', teamId: 'team-a', playerId: 'player-1', assignmentId: 'assign-1' },
      { auth: { uid: 'parent-1', token: { email: 'parent-1@example.com' } } }
    ),
    (error) => error.code === 'permission-denied'
  );
});

test('preserves staff reads and non-assignment family task-list reads (#5409)', async () => {
  const service = makeFixture({
    [`${ROOT}/team-a/assignments/assign-1`]: {
      assignmentId: 'assign-1', playerIds: ['player-1', 'player-2', 'player-3']
    }
  });
  const familyList = await service.query(
    { view: 'family', teamId: 'team-a', playerId: 'player-1' },
    { auth: { uid: 'parent-1', token: { email: 'parent-1@example.com' } } }
  );
  assert.equal(familyList.tasks.length, 1);

  const staffView = await service.query(
    { view: 'staff', teamId: 'team-a' },
    { auth: { uid: 'coach-1', token: { email: 'coach-1@example.com' } } }
  );
  assert.equal(staffView.tasks.length, 3);
});
