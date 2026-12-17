'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResourcePacketsService } = require('../resource-packets-core.cjs');

function createInMemoryFirestore(seed = {}) {
  const store = new Map(Object.entries(seed).map(([path, data]) => [path, { ...data }]));

  function docRef(path) {
    const parts = path.split('/');
    return {
      path,
      id: parts[parts.length - 1],
      collection(sub) {
        return collectionRef(`${path}/${sub}`);
      },
      async get() {
        const exists = store.has(path);
        return {
          exists,
          id: parts[parts.length - 1],
          ref: this,
          data: () => (exists ? { ...store.get(path) } : undefined)
        };
      },
      async set(data) {
        store.set(path, { ...data });
      },
      async create(data) {
        if (store.has(path)) throw Object.assign(new Error('already exists'), { code: 6 });
        store.set(path, { ...data });
      },
      async update(patch) {
        const current = store.get(path) || {};
        store.set(path, { ...current, ...patch });
      }
    };
  }

  function collectionRef(prefix, filters = [], orderField = null, startAfterId = null, maxLimit = null) {
    return {
      where(field, op, value) {
        return collectionRef(prefix, [...filters, { field, op, value }], orderField, startAfterId, maxLimit);
      },
      orderBy(field) {
        return collectionRef(prefix, filters, field, startAfterId, maxLimit);
      },
      startAfter(id) {
        return collectionRef(prefix, filters, orderField, id, maxLimit);
      },
      limit(count) {
        return collectionRef(prefix, filters, orderField, startAfterId, count);
      },
      doc(id) {
        return docRef(`${prefix}/${id}`);
      },
      async get() {
        const depth = prefix.split('/').length + 1;
        let docs = [...store.entries()]
          .filter(([path]) => path.startsWith(`${prefix}/`) && path.split('/').length === depth)
          .map(([path, data]) => {
            const ref = docRef(path);
            return { id: ref.id, ref, exists: true, data: () => ({ ...data }) };
          });
        for (const filter of filters) {
          docs = docs.filter((doc) => {
            const value = doc.data()[filter.field];
            if (filter.op === '==') return value === filter.value;
            if (filter.op === 'in') return Array.isArray(filter.value) && filter.value.includes(value);
            return false;
          });
        }
        docs.sort((a, b) => a.id.localeCompare(b.id));
        if (startAfterId) {
          docs = docs.filter((doc) => doc.id > startAfterId);
        }
        if (typeof maxLimit === 'number') {
          docs = docs.slice(0, maxLimit);
        }
        return { docs, size: docs.length };
      }
    };
  }

  return {
    store,
    doc: docRef,
    collection: (prefix) => collectionRef(prefix),
    async runTransaction(fn) {
      const tx = {
        get: (target) => target.get(),
        set: (ref, data) => { store.set(ref.path, { ...data }); },
        create: (ref, data) => {
          if (store.has(ref.path)) throw Object.assign(new Error('already exists'), { code: 6 });
          store.set(ref.path, { ...data });
        },
        update: (ref, patch) => {
          const current = store.get(ref.path) || {};
          store.set(ref.path, { ...current, ...patch });
        }
      };
      return fn(tx);
    }
  };
}

function createHarness() {
  const db = createInMemoryFirestore({
    'users/staff': { active: true, parentPlayerKeys: [] },
    'users/parent-a': { active: true, parentPlayerKeys: ['team-a::child-a'] },
    'users/co-guardian': { active: true, parentPlayerKeys: ['team-a::child-a', 'team-a::sibling'] },
    'users/parent-b': { active: true, parentPlayerKeys: ['team-a::child-b'] },
    'users/player-a': { active: true, parentPlayerKeys: [], playerKeys: [] },
    'teams/team-a': { active: true, ownerId: 'staff', name: 'Team A' },
    'teams/team-b': { active: true, ownerId: 'parent-b', name: 'Team B' },
    'teams/team-a/players/child-a': { active: true, name: 'Child A', userId: 'player-a' },
    'teams/team-a/players/sibling': { active: true, name: 'Sibling A' },
    'teams/team-a/players/child-b': { active: true, name: 'Child B' },
    'teams/team-b/players/child-a': { active: true, name: 'Other Team Child A' }
  });
  const auth = {
    async getUser(uid) {
      return { uid, disabled: false, emailVerified: true };
    }
  };
  const service = createResourcePacketsService({
    db,
    auth,
    enabled: () => true,
    now: () => new Date('2026-11-30T12:00:00.000Z')
  });
  const ctx = (uid) => ({ auth: { uid } });
  return { db, service, ctx };
}

test('family packet exact-pair authorization allows exact pair and rejects sibling, cross-household, and cross-team reads while keeping staff reads and command writes intact', async () => {
  const { service, ctx } = createHarness();

  // Staff command writes: author resource, draft packet for child-a and sibling, and publish.
  const saved = await service.command({
    teamId: 'team-a',
    requestId: 'req-resource-1',
    action: 'saveResource',
    resourceId: 'res-1',
    expectedRevision: 0,
    title: 'Ball mastery',
    teachingPoint: 'Keep knees bent',
    url: 'https://www.youtube.com/watch?v=example123'
  }, ctx('staff'));
  assert.equal(saved.version, 1);

  await service.command({
    teamId: 'team-a',
    requestId: 'req-draft-1',
    action: 'saveDraft',
    assignmentId: 'packet-1',
    expectedRevision: 0,
    title: 'Week 1 homework',
    resourceIds: ['res-1'],
    playerIds: ['child-a', 'sibling']
  }, ctx('staff'));

  const published = await service.command({
    teamId: 'team-a',
    requestId: 'req-publish-1',
    action: 'publish',
    assignmentId: 'packet-1',
    expectedRevision: 1,
    confirm: true,
    notify: false
  }, ctx('staff'));
  assert.equal(published.published, true);
  assert.equal(published.version, 1);

  // Authorized exact (teamId, playerId, assignmentId) family reads succeed.
  for (const uid of ['parent-a', 'co-guardian', 'player-a']) {
    const res = await service.query({
      teamId: 'team-a',
      view: 'family',
      playerId: 'child-a',
      assignmentId: 'packet-1'
    }, ctx(uid));
    assert.equal(res.tasks.length, 1);
    assert.equal(res.tasks[0].assignmentId, 'packet-1');
    assert.equal(res.tasks[0].playerId, 'child-a');
  }

  // Sibling-player assignment-specific reads are rejected for principals not linked to that sibling.
  await assert.rejects(
    service.query({
      teamId: 'team-a',
      view: 'family',
      playerId: 'sibling',
      assignmentId: 'packet-1'
    }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );
  await assert.rejects(
    service.query({
      teamId: 'team-a',
      view: 'family',
      playerId: 'sibling',
      assignmentId: 'packet-1'
    }, ctx('player-a')),
    (error) => error.code === 'permission-denied'
  );

  // Cross-household assignment-specific read is rejected.
  await assert.rejects(
    service.query({
      teamId: 'team-a',
      view: 'family',
      playerId: 'child-a',
      assignmentId: 'packet-1'
    }, ctx('parent-b')),
    (error) => error.code === 'permission-denied'
  );

  // Cross-team assignment-specific read is rejected even when another team has the same playerId.
  await assert.rejects(
    service.query({
      teamId: 'team-b',
      view: 'family',
      playerId: 'child-a',
      assignmentId: 'packet-1'
    }, ctx('parent-a')),
    (error) => error.code === 'permission-denied'
  );

  // Staff reads and family progress command writes remain authorized.
  const staffView = await service.query({ teamId: 'team-a', view: 'staff' }, ctx('staff'));
  assert.equal(staffView.assignments.length, 1);
  assert.equal(staffView.tasks.length, 2);

  const report = await service.command({
    teamId: 'team-a',
    requestId: 'req-report-1',
    action: 'report',
    assignmentId: 'packet-1',
    version: 1,
    playerId: 'child-a',
    resourceId: 'res-1',
    kind: 'watched',
    value: true
  }, ctx('parent-a'));
  assert.equal(report.recorded, true);
});
