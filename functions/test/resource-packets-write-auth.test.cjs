'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  ROOT,
  accountBarrierId,
  createResourcePacketsService,
  taskId
} = require('../resource-packets-core.cjs');

function makeDb(initial = {}) {
  const store = new Map(Object.entries(initial).map(([path, data]) => [path, structuredClone(data)]));

  function doc(path) {
    return {
      path,
      id: path.split('/').pop(),
      collection(name) {
        return {
          doc(childId) {
            return doc(`${path}/${name}/${childId}`);
          }
        };
      },
      async get() {
        const data = store.get(path);
        return {
          exists: data !== undefined,
          id: path.split('/').pop(),
          ref: this,
          data: () => (data === undefined ? undefined : structuredClone(data))
        };
      }
    };
  }

  return {
    store,
    doc,
    async runTransaction(fn) {
      const pending = [];
      const tx = {
        get: (ref) => ref.get(),
        create(ref, data) {
          if (store.has(ref.path)) throw new Error(`Already exists: ${ref.path}`);
          pending.push({ op: 'set', path: ref.path, data: structuredClone(data) });
        },
        set(ref, data) {
          pending.push({ op: 'set', path: ref.path, data: structuredClone(data) });
        },
        update(ref, patch) {
          const existing = store.get(ref.path);
          if (!existing) throw new Error(`Missing document: ${ref.path}`);
          pending.push({ op: 'set', path: ref.path, data: { ...structuredClone(existing), ...structuredClone(patch) } });
        }
      };
      const result = await fn(tx);
      for (const write of pending) {
        store.set(write.path, write.data);
      }
      return result;
    }
  };
}

const assignmentPath = `${ROOT}/team-a/assignments/packet-1`;
const publishedPath = `${assignmentPath}/versions/1`;
const report = {
  action: 'report', teamId: 'team-a', assignmentId: 'packet-1', version: 1,
  playerId: 'child-a', resourceId: 'res-1', kind: 'opened', requestId: 'open-once'
};
const parent = { auth: { uid: 'parent-a' } };

function makeFixture() {
  const taskPathA = `${ROOT}/team-a/tasks/${taskId('packet-1', 'child-a')}`;
  const staleSiblingTaskPath = `${ROOT}/team-a/tasks/${taskId('packet-1', 'sibling')}`;
  const db = makeDb({
    'users/staff-a': { active: true },
    'users/parent-a': { active: true, parentTeamIds: ['team-a'], parentPlayerKeys: ['team-a::child-a', 'team-a::sibling'] },
    'users/parent-b': { active: true, parentTeamIds: ['team-a'], parentPlayerKeys: ['team-a::child-b'] },
    'users/parent-other-team': { active: true, parentTeamIds: ['team-b'], parentPlayerKeys: ['team-b::child-x'] },
    'teams/team-a': { active: true, ownerId: 'staff-a', name: 'Bears' },
    'teams/team-b': { active: true, ownerId: 'staff-b', name: 'Wolves' },
    'teams/team-a/players/child-a': { active: true, name: 'Child A' },
    'teams/team-a/players/sibling': { active: true, name: 'Sibling' },
    'teams/team-a/players/child-b': { active: true, name: 'Child B' },
    'teams/team-b/players/child-x': { active: true, name: 'Child X' },
    [publishedPath]: {
      assignmentId: 'packet-1', version: 1, playerIds: ['child-a'],
      items: [{ resourceId: 'res-1', resourceVersion: 1, url: 'https://example.com/drill-1' }]
    },
    [assignmentPath]: {
      schemaVersion: 1,
      assignmentId: 'packet-1',
      revision: 2,
      publishedVersion: 1,
      playerIds: ['child-a']
    },
    [taskPathA]: {
      schemaVersion: 1,
      teamId: 'team-a',
      assignmentId: 'packet-1',
      version: 1,
      playerId: 'child-a',
      withdrawn: false,
      items: [{ resourceId: 'res-1', resourceVersion: 1, url: 'https://example.com/drill-1' }],
      signals: {}
    },
    // Simulated stale unwithdrawn sibling task not present in assignment.playerIds
    [staleSiblingTaskPath]: {
      schemaVersion: 1,
      teamId: 'team-a',
      assignmentId: 'packet-1',
      version: 1,
      playerId: 'sibling',
      withdrawn: false,
      items: [{ resourceId: 'res-1', resourceVersion: 1, url: 'https://example.com/drill-1' }],
      signals: {}
    }
  });
  const auth = {
    async getUser(uid) {
      return { uid, email: `${uid}@example.com`, emailVerified: true, disabled: false };
    }
  };
  const service = createResourcePacketsService({
    db,
    auth,
    enabled: () => true,
    now: () => new Date('2026-08-01T12:00:00.000Z')
  });
  return { db, service, taskPathA, staleSiblingTaskPath };
}

function evidencePaths(db, teamId = 'team-a') {
  return [...db.store.keys()].filter((path) => path.startsWith(`${ROOT}/${teamId}/evidence/`));
}

test('rejects cross-team, sibling-player, and cross-household report writes with zero evidence created', async () => {
  const { db, service } = makeFixture();
  const baseReport = {
    action: 'report',
    teamId: 'team-a',
    assignmentId: 'packet-1',
    version: 1,
    resourceId: 'res-1',
    kind: 'practiced',
    value: true
  };

  // Cross-household parent cannot write for child-a
  await assert.rejects(
    () => service.command(
      { ...baseReport, playerId: 'child-a', requestId: 'req-cross-household' },
      { auth: { uid: 'parent-b', token: { email: 'parent-b@example.com' } } }
    ),
    { code: 'permission-denied' }
  );

  // Cross-team parent cannot write against team-a even when passing playback flags
  await assert.rejects(
    () => service.command(
      { ...baseReport, playerId: 'child-a', requestId: 'req-cross-team', watched: true, verifiedPlayback: true },
      { auth: { uid: 'parent-other-team', token: { email: 'parent-other-team@example.com' } } }
    ),
    { code: 'permission-denied' }
  );

  // Linked parent cannot write for a sibling player excluded from assignment.playerIds
  await assert.rejects(
    () => service.command(
      { ...baseReport, playerId: 'sibling', requestId: 'req-sibling-excluded' },
      { auth: { uid: 'parent-a', token: { email: 'parent-a@example.com' } } }
    ),
    { code: 'permission-denied' }
  );

  assert.equal(evidencePaths(db).length, 0);
});

test('rejects tampered task records whose teamId or playerId does not match the authorized target', async () => {
  const { db, service, taskPathA } = makeFixture();
  db.store.set(taskPathA, {
    ...db.store.get(taskPathA),
    teamId: 'team-b'
  });

  await assert.rejects(
    () => service.command(
      {
        action: 'report',
        teamId: 'team-a',
        assignmentId: 'packet-1',
        version: 1,
        playerId: 'child-a',
        resourceId: 'res-1',
        kind: 'opened',
        requestId: 'req-tampered-team'
      },
      { auth: { uid: 'parent-a', token: { email: 'parent-a@example.com' } } }
    ),
    { code: 'permission-denied' }
  );
  assert.equal(evidencePaths(db).length, 0);
});

test('authorized household write creates evidence with verifiedPlayback: false, records actor cleanup index, and enforces account barriers', async () => {
  const { db, service, taskPathA } = makeFixture();

  const res = await service.command(
    {
      action: 'report',
      teamId: 'team-a',
      assignmentId: 'packet-1',
      version: 1,
      playerId: 'child-a',
      resourceId: 'res-1',
      kind: 'opened',
      requestId: 'req-open-valid'
    },
    { auth: { uid: 'parent-a', token: { email: 'parent-a@example.com' } } }
  );

  assert.equal(res.recorded, true);
  assert.equal(res.url, 'https://example.com/drill-1');

  const createdEvidence = evidencePaths(db);
  assert.equal(createdEvidence.length, 1);
  assert.deepEqual(db.store.get(createdEvidence[0]), {
    schemaVersion: 1,
    teamId: 'team-a',
    assignmentId: 'packet-1',
    version: 1,
    playerId: 'child-a',
    resourceId: 'res-1',
    resourceVersion: 1,
    actorUid: 'parent-a',
    kind: 'opened',
    value: true,
    verifiedPlayback: false,
    at: '2026-08-01T12:00:00.000Z'
  });

  // Authorization and opened handoff never infer watched or practiced completion state
  const updatedTask = db.store.get(taskPathA);
  assert.equal(updatedTask.signals['res-1'].opened.value, true);
  assert.equal(updatedTask.signals['res-1'].watched, undefined);
  assert.equal(updatedTask.signals['res-1'].practiced, undefined);

  // Actor cleanup index preserves account-deletion tracking
  const actorIndex = [...db.store.keys()].filter((p) => p.startsWith('resourcePacketActors/parent-a/records/'));
  assert.ok(actorIndex.length >= 2);

  // Account barrier immediately blocks replay and subsequent writes
  db.store.set(`resourcePacketAccountBarriers/${accountBarrierId('parent-a')}`, { blocked: true });
  await assert.rejects(
    () => service.command(
      {
        action: 'report',
        teamId: 'team-a',
        assignmentId: 'packet-1',
        version: 1,
        playerId: 'child-a',
        resourceId: 'res-1',
        kind: 'opened',
        requestId: 'req-open-valid'
      },
      { auth: { uid: 'parent-a', token: { email: 'parent-a@example.com' } } }
    ),
    { code: 'permission-denied' }
  );
});

test('staff can report only while independently linked to the targeted player', async () => {
  const { db, service } = makeFixture();
  const staff = { auth: { uid: 'staff-a' } };
  const profile = db.store.get('users/staff-a');
  await assert.rejects(service.command(report, staff), { code: 'permission-denied' });
  profile.parentPlayerKeys = ['team-a::child-a'];
  const result = await service.command(report, staff);
  assert.deepEqual(await service.command(report, staff), result);
  assert.equal(db.store.get(evidencePaths(db)[0]).actorUid, 'staff-a');
  profile.parentPlayerKeys = [];
  await assert.rejects(service.command(report, staff), { code: 'permission-denied' });
  assert.equal(evidencePaths(db).length, 1);
});

test('saving a different draft neither revokes published access nor grants draft-only access', async () => {
  const { db, service } = makeFixture();
  db.store.get(assignmentPath).playerIds = ['sibling'];
  await assert.rejects(service.command({ ...report, playerId: 'sibling' }, parent), { code: 'permission-denied' });
  assert.equal((await service.command(report, parent)).recorded, true);
  assert.equal(evidencePaths(db).length, 1);
});

test('fresh reports and replays require the same current publication, recipient and task', async () => {
  for (const change of [
    (db) => { db.store.get(assignmentPath).publishedVersion = 2; },
    (db) => { db.store.delete(publishedPath); },
    (db) => { db.store.get(publishedPath).playerIds = ['sibling']; },
    (db) => { db.store.get(publishedPath).assignmentId = 'other'; },
    (db) => { db.store.get(publishedPath).version = 2; },
    (db) => { db.store.get(assignmentPath).teamId = 'team-b'; },
    (db, path) => { db.store.get(path).playerId = 'sibling'; },
    (db, path) => { db.store.get(path).assignmentId = 'other'; },
    (db, path) => { db.store.get(path).items[0].url = 'https://example.com/other'; }
  ]) {
    const { db, service, taskPathA } = makeFixture();
    const first = await service.command(report, parent);
    assert.deepEqual(await service.command(report, parent), first);
    change(db, taskPathA);
    const before = structuredClone(db.store);
    for (const requestId of [report.requestId, 'new-report']) {
      await assert.rejects(service.command({ ...report, requestId }, parent), { code: 'permission-denied' }, String(change));
    }
    assert.deepEqual(db.store, before);
  }
});
