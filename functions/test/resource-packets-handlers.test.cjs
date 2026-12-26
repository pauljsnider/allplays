'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResourcePacketHandlers, buildQueryInput } = require('../resource-packets-handlers.cjs');
const { ROOT, taskId } = require('../resource-packets-core.cjs');

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const fakeFunctions = {
  https: {
    HttpsError: FakeHttpsError,
    onCall: (fn) => fn
  }
};

function createHandlers({ getUser }) {
  return createResourcePacketHandlers({
    functions: fakeFunctions,
    db: {},
    auth: { getUser },
    enabled: () => true
  });
}

const context = { auth: { uid: 'parent-1', token: { auth_time: Math.floor(Date.now() / 1000) } } };

test('forwards a string provider error code for linkedPlayers failures', async () => {
  const failure = new Error('service unavailable');
  failure.code = 'unavailable';
  const handlers = createHandlers({ getUser: async () => { throw failure; } });

  await assert.rejects(
    handlers.query({ view: 'linkedPlayers' }, context),
    (error) => error.code === 'unavailable'
      && error.message === 'The packet could not be loaded or saved. Retry with the same request.'
  );
});

test('forwards a numeric gRPC provider error code for linkedPlayers failures', async () => {
  const failure = new Error('permission denied');
  failure.code = 7;
  const handlers = createHandlers({ getUser: async () => { throw failure; } });

  await assert.rejects(
    handlers.query({ view: 'linkedPlayers' }, context),
    (error) => error.code === 'permission-denied'
  );
});

test('keeps PacketError codes and messages unchanged', async () => {
  const handlers = createHandlers({ getUser: async () => ({ disabled: true, emailVerified: true }) });

  await assert.rejects(
    handlers.query({ view: 'linkedPlayers' }, context),
    (error) => error.code === 'permission-denied'
      && error.message === 'A verified active account is required.'
  );
});

test('collapses unknown provider error codes to internal', async () => {
  const failure = new Error('something odd');
  failure.code = 'totally-unknown';
  const handlers = createHandlers({ getUser: async () => { throw failure; } });

  await assert.rejects(
    handlers.query({ view: 'linkedPlayers' }, context),
    (error) => error.code === 'internal'
  );
});

test('limits provider diagnostics to linked player discovery, not commands or unrelated reads', async () => {
  const failure = Object.assign(new Error('private details'), { code: 'firestore/deadline-exceeded' });
  const handlers = createHandlers({ getUser: async () => { throw failure; } });
  for (const [method, view, expected] of [
    ['query', 'linkedPlayers', 'deadline-exceeded'],
    ['query', 'staff', 'internal'],
    ['command', 'linkedPlayers', 'internal']
  ]) {
    await assert.rejects(handlers[method]({ view }, context), (error) =>
      error.code === expected && !error.message.includes('private'));
  }
});

function createFakeDb(initialDocs = {}) {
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

test('buildQueryInput strips spoofed family fields and requires exact teamId and playerId', () => {
  assert.deepEqual(
    buildQueryInput({
      view: 'family',
      teamId: ' team-a ',
      playerId: ' player-1 ',
      assignmentId: 'assign-1',
      staff: true,
      uid: 'spoofed-uid',
      cursors: { tasks: 'cursor-1', assignments: 'ignored' }
    }),
    {
      view: 'family',
      teamId: 'team-a',
      playerId: 'player-1',
      assignmentId: 'assign-1',
      cursors: { tasks: 'cursor-1' }
    }
  );
  assert.throws(
    () => buildQueryInput({ view: 'family', teamId: 'team-a' }),
    (error) => error.code === 'invalid-argument'
  );
});

test('read handler allows exact authorized family player/team and rejects sibling, cross-household, and cross-team reads', async () => {
  const validTaskKey = taskId('assign-1', 'player-1');
  const siblingTaskKey = taskId('assign-1', 'player-2');
  const otherTeamTaskKey = taskId('assign-2', 'player-9');

  const db = createFakeDb({
    'users/parent-a': { active: true, email: 'parent-a@example.com', parentPlayerKeys: ['team-a::player-1'] },
    'users/parent-other': { active: true, email: 'parent-other@example.com', parentPlayerKeys: ['team-a::player-2'] },
    'teams/team-a': { ownerId: 'coach-a', name: 'Wildcats', active: true },
    'teams/team-b': { ownerId: 'coach-b', name: 'Eagles', active: true },
    'teams/team-a/players/player-1': { name: 'Sam', active: true },
    'teams/team-a/players/player-2': { name: 'Alex', active: true },
    'teams/team-b/players/player-9': { name: 'Jordan', active: true },
    [`${ROOT}/team-a/tasks/${validTaskKey}`]: {
      teamId: 'team-a', assignmentId: 'assign-1', playerId: 'player-1', title: 'Sam Packet', withdrawn: false
    },
    [`${ROOT}/team-a/tasks/${siblingTaskKey}`]: {
      teamId: 'team-a', assignmentId: 'assign-1', playerId: 'player-2', title: 'Alex Packet', withdrawn: false
    },
    [`${ROOT}/team-b/tasks/${otherTeamTaskKey}`]: {
      teamId: 'team-b', assignmentId: 'assign-2', playerId: 'player-9', title: 'Jordan Packet', withdrawn: false
    }
  });

  const auth = {
    async getUser(uid) {
      return { uid, email: `${uid}@example.com`, emailVerified: true, disabled: false };
    }
  };

  const handlers = createResourcePacketHandlers({
    functions: fakeFunctions,
    db,
    auth,
    enabled: () => true
  });

  const ctx = (uid) => ({ auth: { uid, token: { email: `${uid}@example.com`, auth_time: 1_700_000_000 } } });

  // Authorized exact team/player read succeeds.
  const allowed = await handlers.query(
    { view: 'family', teamId: 'team-a', playerId: 'player-1', assignmentId: 'assign-1' },
    ctx('parent-a')
  );
  assert.deepEqual(allowed.tasks.map((t) => t.title), ['Sam Packet']);

  // Sibling player on same team is rejected.
  await assert.rejects(
    () => handlers.query({ view: 'family', teamId: 'team-a', playerId: 'player-2' }, ctx('parent-a')),
    (error) => error instanceof FakeHttpsError && error.code === 'permission-denied'
  );

  // Cross-household player is rejected.
  await assert.rejects(
    () => handlers.query({ view: 'family', teamId: 'team-a', playerId: 'player-1', assignmentId: 'assign-1' }, ctx('parent-other')),
    (error) => error instanceof FakeHttpsError && error.code === 'permission-denied'
  );

  // Cross-team player is rejected.
  await assert.rejects(
    () => handlers.query({ view: 'family', teamId: 'team-b', playerId: 'player-9' }, ctx('parent-a')),
    (error) => error instanceof FakeHttpsError && error.code === 'permission-denied'
  );
});
