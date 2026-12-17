'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResourcePacketsService, ROOT, taskId } = require('../resource-packets-core.cjs');

function createInMemoryDb(seed = {}) {
  const store = new Map(Object.entries(seed));

  const makeDocRef = (path) => ({ path, id: path.split('/').pop() });
  const makeSnap = (path) => {
    const exists = store.has(path);
    const value = exists ? structuredClone(store.get(path)) : undefined;
    return {
      exists,
      id: path.split('/').pop(),
      ref: makeDocRef(path),
      data: () => value
    };
  };

  function makeQuery(collectionPath, filters = [], startAfterId = null, maxCount = Infinity) {
    return {
      where(field, op, expected) {
        return makeQuery(collectionPath, [...filters, { field, op, expected }], startAfterId, maxCount);
      },
      orderBy() {
        return makeQuery(collectionPath, filters, startAfterId, maxCount);
      },
      startAfter(cursorId) {
        return makeQuery(collectionPath, filters, cursorId, maxCount);
      },
      limit(count) {
        return makeQuery(collectionPath, filters, startAfterId, count);
      },
      _execute() {
        const prefix = `${collectionPath}/`;
        let docs = [];
        for (const [docPath] of store.entries()) {
          if (!docPath.startsWith(prefix)) continue;
          const rest = docPath.slice(prefix.length);
          if (rest.includes('/')) continue;
          const snap = makeSnap(docPath);
          const data = snap.data();
          const matches = filters.every(({ field, op, expected }) => {
            if (op === '==') return data?.[field] === expected;
            if (op === 'in') return Array.isArray(expected) && expected.includes(data?.[field]);
            return false;
          });
          if (matches) docs.push(snap);
        }
        docs.sort((a, b) => a.id.localeCompare(b.id));
        if (startAfterId) {
          docs = docs.filter((d) => d.id > startAfterId);
        }
        docs = docs.slice(0, maxCount);
        return { docs, size: docs.length };
      }
    };
  }

  return {
    doc(path) {
      return makeDocRef(path);
    },
    collection(path) {
      return makeQuery(path);
    },
    async runTransaction(fn) {
      const tx = {
        async get(target) {
          if (target && typeof target._execute === 'function') return target._execute();
          return makeSnap(target.path);
        }
      };
      return fn(tx);
    }
  };
}

function createAuth(users) {
  return {
    async getUser(uid) {
      const user = users[uid];
      if (!user) {
        const err = new Error('not found');
        err.code = 'auth/user-not-found';
        throw err;
      }
      return user;
    }
  };
}

function buildFixture() {
  const targetTaskId = taskId('packet-1', 'player-target');
  const siblingTaskId = taskId('packet-1', 'player-sibling');
  const teamBTaskId = taskId('packet-b', 'player-b');
  const db = createInMemoryDb({
    'users/coach-a': { active: true, email: 'coach-a@example.com' },
    'teams/team-a': { active: true, name: 'Team A', ownerId: 'coach-a', adminEmails: [] },
    'teams/team-b': { active: true, name: 'Team B', ownerId: 'coach-b', adminEmails: [] },
    'teams/team-a/players/player-target': { active: true, name: 'Target Player' },
    'teams/team-a/players/player-sibling': { active: true, name: 'Sibling Player' },
    'teams/team-b/players/player-b': { active: true, name: 'Other Team Player' },
    [`${ROOT}/team-a/assignments/packet-1`]: {
      teamId: 'team-a',
      assignmentId: 'packet-1',
      title: 'Ball Handling',
      playerIds: ['player-target']
    },
    [`${ROOT}/team-a/assignments/packet-corrupt`]: {
      teamId: 'team-b',
      assignmentId: 'packet-corrupt',
      title: 'Corrupt Cross-Team Packet',
      playerIds: ['player-target']
    },
    [`${ROOT}/team-a/tasks/${targetTaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'packet-1',
      version: 1,
      playerId: 'player-target',
      playerName: 'Target Player',
      title: 'Ball Handling',
      withdrawn: false,
      items: []
    },
    [`${ROOT}/team-a/tasks/${siblingTaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'packet-1',
      version: 1,
      playerId: 'player-sibling',
      playerName: 'Sibling Player',
      title: 'Ball Handling',
      withdrawn: false,
      items: []
    },
    [`${ROOT}/team-b/assignments/packet-b`]: {
      teamId: 'team-b',
      assignmentId: 'packet-b',
      title: 'Team B Packet',
      playerIds: ['player-b']
    },
    [`${ROOT}/team-b/tasks/${teamBTaskId}`]: {
      teamId: 'team-b',
      assignmentId: 'packet-b',
      version: 1,
      playerId: 'player-b',
      playerName: 'Other Team Player',
      title: 'Team B Packet',
      withdrawn: false,
      items: []
    }
  });
  const auth = createAuth({
    'coach-a': { uid: 'coach-a', email: 'coach-a@example.com', emailVerified: true, disabled: false }
  });
  const service = createResourcePacketsService({ db, auth, enabled: () => true });
  const coachContext = { auth: { uid: 'coach-a', token: { email: 'coach-a@example.com', auth_time: 1000 } } };
  return { service, coachContext };
}

test('allows an authorized coach to read a selected-team packet for an explicitly targeted player (#5294)', async () => {
  const { service, coachContext } = buildFixture();

  const result = await service.query(
    { teamId: 'team-a', view: 'staff', assignmentId: 'packet-1', playerId: 'player-target' },
    coachContext
  );

  assert.equal(result.assignments.length, 1);
  assert.equal(result.assignments[0].assignmentId, 'packet-1');
  assert.deepEqual(result.players, [{ id: 'player-target', name: 'Target Player' }]);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].playerId, 'player-target');
});

test('rejects cross-team coach packet reads (#5294)', async () => {
  const { service, coachContext } = buildFixture();

  await assert.rejects(
    () => service.query({ teamId: 'team-b', view: 'staff' }, coachContext),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ teamId: 'team-b', view: 'staff', assignmentId: 'packet-b', playerId: 'player-b' }, coachContext),
    (error) => error.code === 'permission-denied'
  );
});

test('rejects sibling-player and non-targeted player coach reads on an assignment (#5294)', async () => {
  const { service, coachContext } = buildFixture();

  await assert.rejects(
    () => service.query({ teamId: 'team-a', view: 'staff', assignmentId: 'packet-1', playerId: 'player-sibling' }, coachContext),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ teamId: 'team-a', view: 'staff', assignmentId: 'packet-1', playerId: 'player-b' }, coachContext),
    (error) => error.code === 'permission-denied'
  );
});

test('rejects player-scoped coach reads for players outside the selected team and fails closed on cross-team assignment metadata (#5294)', async () => {
  const { service, coachContext } = buildFixture();

  await assert.rejects(
    () => service.query({ teamId: 'team-a', view: 'staff', playerId: 'player-b' }, coachContext),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ teamId: 'team-a', view: 'staff', assignmentId: 'packet-corrupt' }, coachContext),
    (error) => error.code === 'permission-denied'
  );
});

test('omits non-targeted sibling players and tasks when reading an assignment by assignmentId (#5294)', async () => {
  const { service, coachContext } = buildFixture();

  const result = await service.query(
    { teamId: 'team-a', view: 'staff', assignmentId: 'packet-1' },
    coachContext
  );

  assert.deepEqual(result.players, [{ id: 'player-target', name: 'Target Player' }]);
  assert.deepEqual(result.tasks.map((t) => t.playerId), ['player-target']);
});
