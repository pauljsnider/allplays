'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResourcePacketsService, ROOT, taskId } = require('../resource-packets-core.cjs');
const { cleanupResourcePacketAccount } = require('../resource-packets-deletion.cjs');

function createFakeDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]));

  function docRef(path) {
    return {
      id: path.split('/').pop(),
      path,
      collection(sub) {
        return collectionRef(`${path}/${sub}`);
      },
      async get() {
        const exists = store.has(path);
        return {
          id: path.split('/').pop(),
          ref: docRef(path),
          exists,
          data: () => (exists ? structuredClone(store.get(path)) : undefined)
        };
      },
      async set(data) {
        store.set(path, structuredClone(data));
      }
    };
  }

  function makeQuery(basePath, filters = [], max = Infinity, cursor = null) {
    return {
      where(field, op, value) {
        return makeQuery(basePath, [...filters, { field, op, value }], max, cursor);
      },
      orderBy() {
        return makeQuery(basePath, filters, max, cursor);
      },
      startAfter(key) {
        return makeQuery(basePath, filters, max, key);
      },
      limit(count) {
        return makeQuery(basePath, filters, count, cursor);
      },
      async get() {
        const prefix = `${basePath}/`;
        const docs = [];
        for (const [docPath, data] of [...store.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          if (!docPath.startsWith(prefix)) continue;
          const rest = docPath.slice(prefix.length);
          if (rest.includes('/') || (cursor && rest.localeCompare(cursor) <= 0)) continue;
          const matches = filters.every(({ field, op, value }) => {
            if (op === '==') return data[field] === value;
            if (op === 'in') return Array.isArray(value) && value.includes(data[field]);
            return true;
          });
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

  function collectionRef(path) {
    return {
      path,
      doc(id) {
        return docRef(`${path}/${id}`);
      },
      ...makeQuery(path)
    };
  }

  return {
    store,
    doc: docRef,
    collection: collectionRef,
    collectionGroup() {
      return makeQuery('__empty__');
    },
    async runTransaction(fn) {
      const staged = [];
      const tx = {
        async get(target) {
          assert.equal(staged.length, 0, 'complete transaction reads before writing');
          return target.get();
        },
        set(ref, data) {
          staged.push({ op: 'set', path: ref.path, data: structuredClone(data) });
        },
        create(ref, data) {
          if (store.has(ref.path) || staged.some((s) => s.path === ref.path && s.op !== 'delete')) {
            throw new Error(`Document already exists: ${ref.path}`);
          }
          staged.push({ op: 'set', path: ref.path, data: structuredClone(data) });
        },
        update(ref, patch) {
          const current = store.get(ref.path);
          if (!current) throw new Error(`Document missing: ${ref.path}`);
          staged.push({ op: 'update', path: ref.path, data: structuredClone(patch) });
        },
        delete(ref) {
          staged.push({ op: 'delete', path: ref.path });
        }
      };
      const result = await fn(tx);
      for (const item of staged) {
        if (item.op === 'delete') store.delete(item.path);
        else if (item.op === 'update') store.set(item.path, { ...(store.get(item.path) || {}), ...item.data });
        else store.set(item.path, item.data);
      }
      return result;
    }
  };
}

function createHarness(initialDocs = {}) {
  let currentNow = new Date('2026-06-01T12:00:00.000Z');
  const db = createFakeDb({
    'users/coach-1': { active: true, email: 'coach@example.com' },
    'users/parent-1': { active: true, email: 'parent@example.com', parentPlayerKeys: ['team-1::player-1'] },
    'teams/team-1': { ownerId: 'coach-1', name: 'Wildcats', active: true },
    'teams/team-1/players/player-1': { name: 'Sam', active: true },
    'teams/team-1/players/player-2': { name: 'Alex', active: true },
    ...initialDocs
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
    now: () => currentNow
  });
  return {
    db,
    service,
    setNow(iso) {
      currentNow = new Date(iso);
    },
    ctx(uid) {
      return { auth: { uid, token: { email: `${uid}@example.com`, auth_time: 1_700_000_000 } } };
    }
  };
}

test('supports idempotent saveDraft, publish, archive, and explicit reassign without verifiedPlayback claims', async () => {
  const { db, service, ctx } = createHarness();
  const coachCtx = ctx('coach-1');

  await service.command({
    teamId: 'team-1',
    requestId: 'req-res-1',
    action: 'saveResource',
    resourceId: 'res-1',
    expectedRevision: 0,
    title: 'Shooting form',
    teachingPoint: 'Keep elbow tucked',
    url: 'https://example.com/drill-1'
  }, coachCtx);

  const draft1 = await service.command({
    teamId: 'team-1',
    requestId: 'req-draft-1',
    action: 'saveDraft',
    assignmentId: 'assign-1',
    expectedRevision: 0,
    title: 'Week 1 Shooting',
    resourceIds: ['res-1'],
    playerIds: ['player-1']
  }, coachCtx);
  assert.equal(draft1.revision, 1);

  // Repeated equivalent saveDraft with a fresh requestId converges idempotently without bumping revision.
  const draftRetry = await service.command({
    teamId: 'team-1',
    requestId: 'req-draft-1-retry',
    action: 'saveDraft',
    assignmentId: 'assign-1',
    expectedRevision: 0,
    title: 'Week 1 Shooting',
    resourceIds: ['res-1'],
    playerIds: ['player-1']
  }, coachCtx);
  assert.equal(draftRetry.revision, 1);
  assert.deepEqual(draftRetry.playerIds, ['player-1']);

  const pub1 = await service.command({
    teamId: 'team-1',
    requestId: 'req-pub-1',
    action: 'publish',
    assignmentId: 'assign-1',
    expectedRevision: 1,
    confirm: true,
    notify: true
  }, coachCtx);
  assert.equal(pub1.version, 1);
  assert.equal(pub1.revision, 2);

  // Repeated equivalent publish with a fresh requestId converges idempotently without duplicate outbox.
  const pubRetry = await service.command({
    teamId: 'team-1',
    requestId: 'req-pub-1-retry',
    action: 'publish',
    assignmentId: 'assign-1',
    expectedRevision: 1,
    confirm: true,
    notify: true
  }, coachCtx);
  assert.equal(pubRetry.version, 1);
  assert.equal(pubRetry.revision, 2);

  const task1 = db.store.get(`${ROOT}/team-1/tasks/${taskId('assign-1', 'player-1')}`);
  assert.equal(task1.verifiedPlayback, false);
  assert.equal(task1.videoWatchCompleted, undefined);
  assert.equal(db.store.has(`${ROOT}/team-1/tasks/${taskId('assign-1', 'player-2')}`), false);

  // Archive withdraws active tasks and is idempotent on retry.
  const archived = await service.command({
    teamId: 'team-1',
    requestId: 'req-arch-1',
    action: 'archive',
    assignmentId: 'assign-1',
    expectedRevision: 2
  }, coachCtx);
  assert.equal(archived.archived, true);
  assert.equal(archived.withdrawnCount, 1);
  assert.equal(db.store.get(`${ROOT}/team-1/tasks/${taskId('assign-1', 'player-1')}`).withdrawn, true);

  const archivedRetry = await service.command({
    teamId: 'team-1',
    requestId: 'req-arch-1-retry',
    action: 'archive',
    assignmentId: 'assign-1',
    expectedRevision: 2
  }, coachCtx);
  assert.deepEqual(archivedRetry, archived);
  const repeatAtCurrentRevision = await service.command({
    teamId: 'team-1', requestId: 'archive-current', action: 'archive', assignmentId: 'assign-1', expectedRevision: 3
  }, coachCtx);
  assert.deepEqual(repeatAtCurrentRevision, archived);
  await assert.rejects(service.command({
    teamId: 'team-1', requestId: 'stale-save', action: 'saveDraft', assignmentId: 'assign-1', expectedRevision: 2,
    title: 'Week 1 Shooting', resourceIds: ['res-1'], playerIds: ['player-1']
  }, coachCtx), { code: 'aborted' });

  // Accidental saveDraft on archived assignment fails unless reassign: true is explicitly passed.
  await assert.rejects(
    () => service.command({
      teamId: 'team-1',
      requestId: 'req-accidental-save',
      action: 'saveDraft',
      assignmentId: 'assign-1',
      expectedRevision: 3,
      title: 'Week 2 Shooting',
      resourceIds: ['res-1'],
      playerIds: ['player-2']
    }, coachCtx),
    (error) => error.code === 'failed-precondition'
  );

  // Explicit reassign reactivates for the newly selected recipient only.
  const reassigned = await service.command({
    teamId: 'team-1',
    requestId: 'req-reassign-1',
    action: 'saveDraft',
    assignmentId: 'assign-1',
    expectedRevision: 3,
    reassign: true,
    title: 'Week 2 Shooting',
    resourceIds: ['res-1'],
    playerIds: ['player-2']
  }, coachCtx);
  assert.equal(reassigned.archived, false);
  assert.deepEqual(reassigned.playerIds, ['player-2']);

  await assert.rejects(service.command({
    teamId: 'team-1', requestId: 'unconfirmed', action: 'publish', assignmentId: 'assign-1', expectedRevision: 4, notify: false
  }, coachCtx), { code: 'failed-precondition' });
  assert.equal(db.store.get(`${ROOT}/team-1/tasks/${taskId('assign-1', 'player-1')}`).withdrawn, true);
  assert.equal(db.store.has(`${ROOT}/team-1/tasks/${taskId('assign-1', 'player-2')}`), false);
  const published = await service.command({
    teamId: 'team-1', requestId: 'confirm-reassign', action: 'publish', assignmentId: 'assign-1', expectedRevision: 4, confirm: true, notify: false
  }, coachCtx);
  assert.equal(published.version, 2);
  const snapshot = db.store.get(`${ROOT}/team-1/assignments/assign-1/versions/2`);
  assert.equal(snapshot.lastMutation, undefined);
  assert.deepEqual(snapshot.playerIds, ['player-2']);
});

test('preserves legacy open-to-complete records without migration and recovers outbox deliveries safely', async () => {
  const legacyTaskKey = taskId('legacy-assign', 'player-1');
  const { db, service, ctx, setNow } = createHarness({
    [`${ROOT}/team-1/tasks/${legacyTaskKey}`]: {
      teamId: 'team-1',
      assignmentId: 'legacy-assign',
      playerId: 'player-1',
      resourceId: 'legacy-res',
      url: 'https://example.com/legacy-video',
      title: 'Legacy Drill'
    },
    [`${ROOT}/team-1/outbox/delivery-pending`]: {
      teamId: 'team-1',
      assignmentId: 'legacy-assign',
      version: 1,
      state: 'pending'
    },
    [`${ROOT}/team-1/outbox/delivery-stuck`]: {
      teamId: 'team-1',
      assignmentId: 'legacy-assign',
      version: 1,
      state: 'dispatching',
      attemptedAt: '2026-06-01T11:00:00.000Z'
    }
  });

  // Family can read and report on legacy open-to-complete task without version/items/withdrawn fields.
  const familyRead = await service.query({
    view: 'family',
    teamId: 'team-1',
    playerId: 'player-1',
    assignmentId: 'legacy-assign'
  }, ctx('parent-1'));
  assert.equal(familyRead.tasks.length, 1);

  const reportInput = {
    teamId: 'team-1',
    requestId: 'req-legacy-report',
    action: 'report',
    assignmentId: 'legacy-assign',
    version: 1,
    playerId: 'player-1',
    resourceId: 'legacy-res',
    kind: 'opened'
  };
  const report = await service.command(reportInput, ctx('parent-1'));
  assert.equal(report.url, 'https://example.com/legacy-video');
  assert.equal(report.verifiedPlayback, false);
  assert.deepEqual(await service.command(reportInput, ctx('parent-1')), report);
  await service.command({ ...reportInput, requestId: 'practice', kind: 'practiced', value: true }, ctx('parent-1'));
  const list = { view: 'family', teamId: 'team-1', playerId: 'player-1' };
  const [legacy] = (await service.query(list, ctx('parent-1'))).tasks;
  assert.equal(legacy.version, 1);
  assert.equal(legacy.withdrawn, false);
  assert.equal(legacy.items[0].title, 'Legacy Drill');
  assert.equal(legacy.signals['legacy-res'].opened.verifiedPlayback, false);
  assert.equal(legacy.signals['legacy-res'].practiced.value, true);
  assert.equal(legacy.signals['legacy-res'].watched, undefined);
  const stored = db.store.get(`${ROOT}/team-1/tasks/${legacyTaskKey}`);
  assert.equal(stored.version, undefined);
  assert.equal(stored.withdrawn, undefined);
  const staff = await service.query({ view: 'staff', teamId: 'team-1' }, ctx('coach-1'));
  assert.deepEqual(staff.tasks[0].items, legacy.items);
  db.store.set('users/parent-1', { active: true, parentPlayerKeys: [] });
  await assert.rejects(service.command(reportInput, ctx('parent-1')), { code: 'permission-denied' });
  db.store.set('users/parent-1', { active: true, parentPlayerKeys: ['team-1::player-1'] });
  db.store.get('teams/team-1/players/player-1').active = false;
  await assert.rejects(service.command(reportInput, ctx('parent-1')), { code: 'permission-denied' });
  db.store.get('teams/team-1/players/player-1').active = true;
  // A withdrawn history page cannot hide the legacy active row from archive.
  for (let i = 0; i < 110; i++) {
    db.store.set(`${ROOT}/team-1/tasks/000${i}`, { assignmentId: 'legacy-assign', withdrawn: true });
  }
  const archive = { teamId: 'team-1', action: 'archive', assignmentId: 'legacy-assign', expectedRevision: 0, requestId: 'archive-legacy' };
  await assert.rejects(service.command(archive, ctx('parent-1')), { code: 'permission-denied' });
  const archived = await service.command(archive, ctx('coach-1'));
  assert.equal(archived.withdrawnCount, 1);
  assert.deepEqual(await service.command({ ...archive, requestId: 'archive-legacy-again' }, ctx('coach-1')), archived);
  assert.equal(db.store.get(`${ROOT}/team-1/tasks/${legacyTaskKey}`).withdrawn, true);
  const afterArchive = await service.query({ view: 'staff', teamId: 'team-1' }, ctx('coach-1'));
  assert.deepEqual(afterArchive.assignments, []);
  assert.deepEqual((await service.query(list, ctx('parent-1'))).tasks, []);
  assert.deepEqual((await service.query({ ...list, assignmentId: 'legacy-assign' }, ctx('parent-1'))).tasks, []);
  await assert.rejects(service.command(reportInput, ctx('parent-1')), { code: 'failed-precondition' });

  // Outbox recovery retries unattempted pending delivery and reconciles stale dispatching to uncertain without blind resend.
  const pendingRetry = await service.command({
    teamId: 'team-1',
    requestId: 'req-retry-pending',
    action: 'retryNotification',
    deliveryId: 'delivery-pending',
    confirm: true
  }, ctx('coach-1'));
  assert.equal(pendingRetry.notification, 'pending');

  setNow('2026-06-01T12:30:00.000Z');
  const stuckRetry = await service.command({
    teamId: 'team-1',
    requestId: 'req-retry-stuck',
    action: 'retryNotification',
    deliveryId: 'delivery-stuck',
    confirm: true
  }, ctx('coach-1'));
  assert.deepEqual(stuckRetry, { notification: 'uncertain', resent: false });
  assert.equal(db.store.get(`${ROOT}/team-1/outbox/delivery-stuck`).state, 'uncertain');
  const legacyAssignment = `${ROOT}/team-1/assignments/legacy-assign`;
  assert.equal(db.store.get(legacyAssignment).archivedBy, 'coach-1');
  await cleanupResourcePacketAccount(db, 'coach-1');
  assert.equal(db.store.get(legacyAssignment).archivedBy, undefined);
  assert.equal(db.store.get(legacyAssignment).archived, true);
});

test('legacy item arrays preserve pinned versions and reject invalid versions', async () => {
  const teamId = 'team-1';
  const playerId = 'player-1';
  const assignmentId = 'legacy-items';
  const path = `${ROOT}/${teamId}/tasks/${taskId(assignmentId, playerId)}`;
  const item = { resourceId: 'legacy-resource', url: 'https://example.com/practice' };
  const { db, service, ctx } = createHarness({
    [path]: { teamId, playerId, assignmentId, items: [item, { ...item, resourceId: 'pinned', resourceVersion: 3 }] }
  });
  const input = { teamId, playerId, assignmentId, view: 'family' };
  const parent = ctx('parent-1');
  const { tasks } = await service.query(input, parent);
  assert.deepEqual(tasks[0].items.map((row) => row.resourceVersion), [1, 3]);
  for (const resourceVersion of [null, 0, -1, 1.5, '2']) {
    db.store.get(path).items = [{ ...item, resourceVersion }];
    await assert.rejects(service.query(input, parent), { code: 'permission-denied' });
  }
});
