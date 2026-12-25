'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResourcePacketsService, ROOT, taskId } = require('../resource-packets-core.cjs');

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

  function makeQuery(basePath, filters = [], afterId = null, max = Infinity) {
    return {
      where(field, op, value) {
        return makeQuery(basePath, [...filters, { field, op, value }], afterId, max);
      },
      orderBy() {
        return makeQuery(basePath, filters, afterId, max);
      },
      startAfter(cursor) {
        return makeQuery(basePath, filters, cursor, max);
      },
      limit(count) {
        return makeQuery(basePath, filters, afterId, count);
      },
      async get() {
        const prefix = `${basePath}/`;
        const docs = [];
        for (const [docPath, data] of [...store.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          if (!docPath.startsWith(prefix)) continue;
          const rest = docPath.slice(prefix.length);
          if (rest.includes('/')) continue;
          if (afterId !== null && rest <= afterId) continue;
          const matches = filters.every(({ field, op, value }) => (op === '==' ? data[field] === value : true));
          if (!matches) continue;
          docs.push({
            id: rest,
            ref: docRef(docPath),
            exists: true,
            data: () => structuredClone(data)
          });
          if (docs.length >= max) break;
        }
        return { docs, size: docs.length, empty: docs.length === 0 };
      }
    };
  }

  return {
    store,
    doc: docRef,
    collection: (path) => ({ path, ...makeQuery(path) }),
    collectionGroup: () => makeQuery('__empty__'),
    async runTransaction(fn) {
      return fn({ get: (target) => target.get() });
    }
  };
}

function createHarness(extraDocs = {}) {
  const db = createFakeDb({
    'users/parent-a': { active: true, email: 'parent-a@example.com', parentPlayerKeys: ['team-a::player-1'] },
    'users/parent-sibling': { active: true, email: 'parent-sibling@example.com', parentPlayerKeys: ['team-a::player-2'] },
    'users/parent-b': { active: true, email: 'parent-b@example.com', parentPlayerKeys: ['team-b::player-9'] },
    'teams/team-a': { ownerId: 'coach-a', name: 'Wildcats', active: true },
    'teams/team-b': { ownerId: 'coach-b', name: 'Eagles', active: true },
    'teams/team-a/players/player-1': { name: 'Sam', active: true },
    'teams/team-a/players/player-2': { name: 'Alex', active: true },
    'teams/team-b/players/player-9': { name: 'Jordan', active: true },
    ...extraDocs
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

test('returns only exact authorized team/player tasks in paginated family reads and excludes cross-team/stale-recipient tasks', async () => {
  const validTaskId = taskId('assign-1', 'player-1');
  const staleRecipientTaskId = taskId('assign-removed', 'player-1');
  const wrongTeamTaskId = taskId('assign-wrong-team', 'player-1');
  const siblingTaskId = taskId('assign-1', 'player-2');

  const { service, ctx } = createHarness({
    [`${ROOT}/team-a/assignments/assign-1`]: { assignmentId: 'assign-1', playerIds: ['player-1', 'player-2'] },
    [`${ROOT}/team-a/assignments/assign-removed`]: { assignmentId: 'assign-removed', playerIds: ['player-2'] },
    [`${ROOT}/team-a/tasks/${validTaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-1',
      playerId: 'player-1',
      title: 'Authorized Packet',
      withdrawn: false
    },
    [`${ROOT}/team-a/tasks/${staleRecipientTaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-removed',
      playerId: 'player-1',
      title: 'Removed Recipient Packet',
      withdrawn: false
    },
    [`${ROOT}/team-a/tasks/${wrongTeamTaskId}`]: {
      teamId: 'team-b',
      assignmentId: 'assign-wrong-team',
      playerId: 'player-1',
      title: 'Mismatched Team Packet',
      withdrawn: false
    },
    [`${ROOT}/team-a/tasks/${siblingTaskId}`]: {
      teamId: 'team-a',
      assignmentId: 'assign-1',
      playerId: 'player-2',
      title: 'Sibling Packet',
      withdrawn: false
    }
  });

  const page = await service.query({ view: 'family', teamId: 'team-a', playerId: 'player-1' }, ctx('parent-a'));
  assert.deepEqual(page.tasks.map((t) => t.title), ['Authorized Packet']);
  assert.deepEqual(page.cursors, { tasks: null });

  // Null cursor short-circuits cleanly with empty results.
  const donePage = await service.query({ view: 'family', teamId: 'team-a', playerId: 'player-1', cursors: { tasks: null } }, ctx('parent-a'));
  assert.deepEqual(donePage, { tasks: [], cursors: { tasks: null } });

  // Cursor belonging to another player is rejected.
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-a', playerId: 'player-1', cursors: { tasks: siblingTaskId } }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
});

test('rejects sibling-player, cross-household, and cross-team paginated family reads while preserving empty unknown-assignment behavior', async () => {
  const { service, ctx } = createHarness();

  // Sibling-player / cross-household paginated read denied.
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-a', playerId: 'player-2' }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );

  // Cross-team paginated read denied.
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-b', playerId: 'player-9' }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    () => service.query({ view: 'family', teamId: 'team-a', playerId: 'player-1' }, ctx('parent-b')),
    (error) => error.code === 'permission-denied'
  );

  // Authorized player with unknown assignment still returns empty tasks.
  const emptyUnknown = await service.query({ view: 'family', teamId: 'team-a', playerId: 'player-1', assignmentId: 'does-not-exist' }, ctx('parent-a'));
  assert.deepEqual(emptyUnknown, { tasks: [], cursors: { tasks: null } });
});

const familyQuery = { view: 'family', teamId: 'team-a', playerId: 'player-1' };

test('uses the current published audience, not draft edits, and excludes invalid publications', async () => {
  const docs = {};
  for (const key of ['live', 'draft-only', 'old', 'withdrawn', 'archived', 'missing-parent', 'missing-version']) {
    const assignment = `${ROOT}/team-a/assignments/${key}`;
    docs[`${ROOT}/team-a/tasks/${taskId(key, 'player-1')}`] = {
      teamId: 'team-a', playerId: 'player-1', assignmentId: key, version: 1, withdrawn: key === 'withdrawn'
    };
    if (key !== 'missing-parent') docs[assignment] = {
      assignmentId: key, publishedVersion: key === 'old' ? 2 : 1, archived: key === 'archived',
      playerIds: [key === 'live' ? 'player-2' : 'player-1']
    };
    if (key !== 'missing-version') docs[`${assignment}/versions/1`] = {
      assignmentId: key, version: 1, playerIds: [key === 'draft-only' ? 'player-2' : 'player-1']
    };
  }
  const { service, ctx } = createHarness(docs);
  const page = await service.query(familyQuery, ctx('parent-a'));
  assert.deepEqual(page.tasks.map((task) => task.assignmentId), ['live']);
});

test('continues an exact-player page across a foreign team row and rejects foreign or unknown cursors', async () => {
  const docs = {};
  const keys = Array.from({ length: 102 }, (_, i) => 'packet-' + i)
    .sort((a, b) => taskId(a, 'player-1').localeCompare(taskId(b, 'player-1')));
  for (const key of keys) {
    docs[`${ROOT}/team-a/tasks/${taskId(key, 'player-1')}`] = {
      teamId: key === keys[99] ? 'team-b' : 'team-a', playerId: 'player-1', assignmentId: key, withdrawn: false
    };
  }
  const { service, ctx } = createHarness(docs);
  const first = await service.query(familyQuery, ctx('parent-a'));
  assert.equal(first.cursors.tasks, taskId(keys[100], 'player-1'));
  const last = await service.query({ ...familyQuery, cursors: first.cursors }, ctx('parent-a'));
  assert.equal(last.cursors.tasks, null);
  assert.deepEqual([...first.tasks, ...last.tasks].map((t) => t.assignmentId), keys.filter((key) => key !== keys[99]));
  for (const tasks of [taskId(keys[99], 'player-1'), taskId('unknown', 'player-1')]) {
    await assert.rejects(service.query({ ...familyQuery, cursors: { tasks } }, ctx('parent-a')), { code: 'permission-denied' });
  }
});
