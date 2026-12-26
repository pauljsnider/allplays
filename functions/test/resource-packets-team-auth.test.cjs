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
  const tId = taskId('assign-1', 'player-1');
  const db = makeDb({
    'users/parent-1': { active: true, parentPlayerKeys: ['team-a::player-1'] },
    'users/coach-1': { active: true },
    'teams/team-a': { active: true, name: 'Team A', ownerId: 'coach-1' },
    'teams/team-b': { active: true, name: 'Team B', ownerId: 'coach-2' },
    'teams/team-a/players/player-1': { active: true, name: 'Pat Star' },
    'teams/team-b/players/player-1': { active: true, name: 'Other Pat' },
    [`${ROOT}/team-a/tasks/${tId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-1',
      playerId: 'player-1',
      title: 'Ball handling',
      withdrawn: false,
      items: []
    },
    [`${ROOT}/team-b/tasks/${tId}`]: {
      teamId: 'team-b',
      assignmentId: 'assign-1',
      playerId: 'player-1',
      title: 'Other team packet',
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

test('allows an authorized family recipient to read an assignment packet for their authorized team (#5408)', async () => {
  const service = makeFixture();
  const result = await service.query(
    { view: 'family', teamId: 'team-a', playerId: 'player-1', assignmentId: 'assign-1' },
    { auth: { uid: 'parent-1', token: { email: 'parent-1@example.com' } } }
  );
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].teamId, 'team-a');
  assert.equal(result.tasks[0].assignmentId, 'assign-1');
});

test('rejects a family recipient reading an assignment packet for a different team (#5408)', async () => {
  const service = makeFixture();
  await assert.rejects(
    () => service.query(
      { view: 'family', teamId: 'team-b', playerId: 'player-1', assignmentId: 'assign-1' },
      { auth: { uid: 'parent-1', token: { email: 'parent-1@example.com' } } }
    ),
    (error) => error.code === 'permission-denied'
  );
});

test('fails closed when a stored assignment task record carries a mismatched teamId (#5408)', async () => {
  const tId = taskId('assign-1', 'player-1');
  const service = makeFixture({
    [`${ROOT}/team-a/tasks/${tId}`]: {
      teamId: 'team-b',
      assignmentId: 'assign-1',
      playerId: 'player-1',
      title: 'Mismatched team packet',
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

test('preserves staff reads and non-assignment family task-list reads (#5408)', async () => {
  const service = makeFixture({
    [`${ROOT}/team-a/assignments/assign-1`]: { assignmentId: 'assign-1', playerIds: ['player-1'] }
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
  assert.equal(staffView.teamName, 'Team A');
  assert.equal(staffView.tasks.length, 1);
});
