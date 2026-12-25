'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  PARENT_INVITE_RECIPIENT_MAX_INVITES,
  PARENT_INVITE_SENDER_MAX_INVITES,
  createParentInviteHandler
} = require('../parent-invite-creation-core.cjs');
const { createInviteEmailOnCreateHandler } = require('../invite-email-trigger-core.cjs');

class TestHttpsError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const NOW_MILLIS = 1_777_777_777_000;
const NOW = Object.freeze({ seconds: NOW_MILLIS / 1000, nanoseconds: 0 });

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createFirestore(initialDocs = {}) {
  const docs = new Map(Object.entries(initialDocs).map(([path, value]) => [path, clone(value)]));
  const versions = new Map([...docs.keys()].map((path) => [path, 1]));
  const writes = [];

  function makeRef(path) {
    return { id: path.split('/').pop(), path };
  }

  function makeSnapshot(path) {
    const exists = docs.has(path);
    return {
      id: path.split('/').pop(),
      ref: makeRef(path),
      exists,
      data: () => exists ? clone(docs.get(path)) : undefined
    };
  }

  const firestore = {
    doc: makeRef,
    collection(path) {
      if (path !== 'accessCodes') {
        return { doc: (id) => makeRef(`${path}/${id}`) };
      }
      const filters = [];
      const query = {
        kind: 'query',
        path,
        filters,
        where(field, operator, expected) {
          assert.equal(operator, '==');
          filters.push({ field, expected });
          return query;
        },
        limit(value) {
          query.limitValue = value;
          return query;
        }
      };
      return query;
    },
    async runTransaction(handler) {
      for (;;) {
        const readVersions = new Map();
        const stagedCreates = [];
        const stagedSets = [];
        let writeStarted = false;
        const transaction = {
          async get(target) {
            assert.equal(writeStarted, false, 'transaction reads must precede writes');
            if (target.kind === 'query') {
              const matches = [...docs.entries()]
                .filter(([path, value]) => /^accessCodes\/[^/]+$/.test(path)
                  && target.filters.every(({ field, expected }) => value[field] === expected))
                .map(([path]) => makeSnapshot(path))
                .slice(0, target.limitValue ?? Number.POSITIVE_INFINITY);
              return { docs: matches, empty: matches.length === 0 };
            }
            readVersions.set(target.path, versions.get(target.path) || 0);
            return makeSnapshot(target.path);
          },
          create(ref, value) {
            writeStarted = true;
            stagedCreates.push([ref.path, clone(value)]);
          },
          set(ref, value) {
            writeStarted = true;
            stagedSets.push([ref.path, clone(value)]);
          }
        };
        const result = await handler(transaction);
        const hasConflict = [...readVersions]
          .some(([path, version]) => (versions.get(path) || 0) !== version);
        if (hasConflict) continue;

        for (const [path, value] of stagedCreates) {
          assert.equal(docs.has(path), false, `create target already exists: ${path}`);
          docs.set(path, value);
          versions.set(path, (versions.get(path) || 0) + 1);
          writes.push([path, clone(value)]);
        }
        for (const [path, value] of stagedSets) {
          docs.set(path, value);
          versions.set(path, (versions.get(path) || 0) + 1);
          writes.push([path, clone(value)]);
        }
        return result;
      }
    }
  };

  return { firestore, docs, writes };
}

function createHarness({
  initialDocs = {},
  createInviteCode = () => 'PARENT12',
  senderMaxInvites = 10,
  globalSenderMaxInvites,
  recipientMaxInvites = 3
} = {}) {
  let nowMillis = NOW_MILLIS;
  const store = createFirestore({
    'users/owner-1': {},
    'users/admin-1': {},
    'users/platform-admin': { isAdmin: true },
    'users/unrelated-1': {},
    'teams/team-1': {
      name: 'Tigers',
      ownerId: 'owner-1',
      adminEmails: ['admin@example.com']
    },
    'teams/team-1/players/player-1': { name: 'Sam', number: '8' },
    'teams/team-1/players/player-2': { name: 'Alex', number: '9' },
    ...initialDocs
  });
  const createHandler = (overrides = {}) => createParentInviteHandler({
    firestore: store.firestore,
    Timestamp: {
      now: () => ({ seconds: nowMillis / 1000, nanoseconds: 0 }),
      fromMillis: (millis) => ({ millis })
    },
    HttpsError: TestHttpsError,
    createInviteCode,
    senderMaxInvites,
    globalSenderMaxInvites,
    recipientMaxInvites,
    ...overrides
  });
  return {
    ...store,
    handler: createHandler(),
    createHandler,
    setNowMillis: (value) => { nowMillis = value; },
    ownerContext: {
      auth: { uid: 'owner-1', token: { email: 'owner@example.com', email_verified: true } }
    },
    adminContext: {
      auth: { uid: 'admin-1', token: { email: 'admin@example.com', email_verified: true } }
    },
    platformAdminContext: {
      auth: { uid: 'platform-admin', token: { email: 'platform@example.com', email_verified: true } }
    },
    unrelatedContext: {
      auth: { uid: 'unrelated-1', token: { email: 'other@example.com', email_verified: true } }
    }
  };
}

function getDocsWithPrefix(docs, prefix) {
  return [...docs.entries()]
    .filter(([path]) => path.startsWith(prefix))
    .map(([path, value]) => [path, clone(value)]);
}

function inviteInput(overrides = {}) {
  return {
    teamId: 'team-1',
    playerId: 'player-1',
    email: 'parent@example.com',
    relation: 'Guardian',
    ...overrides
  };
}

for (const [role, uid, email, team] of [
  ['owner', 'owner-1', 'owner@example.com', { ownerId: 'owner-1' }],
  ['team admin', 'unrelated-1', 'admin@example.com', { adminEmails: ['admin@example.com'] }],
  ['legacy owner', 'unrelated-1', 'owner@example.com', { ownerEmail: 'owner@example.com' }]
]) {
  test(`rejects a shareable invite from an unverified ${role} without writes`, async () => {
    const harness = createHarness({ initialDocs: { 'teams/team-1': team } });

    await assert.rejects(
      harness.handler(inviteInput({ email: '' }), {
        auth: { uid, token: { email, email_verified: false } }
      }),
      (error) => error.code === 'failed-precondition'
    );
    assert.deepEqual(harness.writes, []);
  });
}

test('rejects unverified managers without persisting invite, limiter, or mail state', async () => {
  const harness = createHarness();

  await assert.rejects(
    harness.handler(inviteInput(), {
      auth: { uid: 'owner-1', token: { email: 'owner@example.com', email_verified: false } }
    }),
    (error) => error.code === 'failed-precondition'
  );

  assert.deepEqual(harness.writes, []);
});

test('rejects unrelated and stale managers without persistence', async () => {
  const harness = createHarness();

  await assert.rejects(
    harness.handler(inviteInput(), harness.unrelatedContext),
    (error) => error.code === 'permission-denied'
  );
  harness.docs.set('teams/team-1', {
    name: 'Tigers',
    ownerId: 'new-owner',
    adminEmails: []
  });
  await assert.rejects(
    harness.handler(inviteInput(), harness.ownerContext),
    (error) => error.code === 'permission-denied'
  );

  assert.deepEqual(harness.writes, []);
});

test('permits verified current owners, team admins, and platform admins', async () => {
  const codes = ['PARENT12', 'PARENT34', 'PARENT56'];
  const harness = createHarness({ createInviteCode: () => codes.shift() });

  const ownerResult = await harness.handler(inviteInput(), harness.ownerContext);
  const adminResult = await harness.handler(
    inviteInput({ playerId: 'player-2', email: 'second@example.com' }),
    harness.adminContext
  );
  const platformResult = await harness.handler(
    inviteInput({ email: 'third@example.com' }),
    harness.platformAdminContext
  );

  assert.equal(ownerResult.created, true);
  assert.equal(adminResult.created, true);
  assert.equal(platformResult.created, true);
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 3);
});

test('normalizes the recipient and reuses one active team, player, and recipient invite', async () => {
  const harness = createHarness({ senderMaxInvites: 1, recipientMaxInvites: 1 });
  const first = await harness.handler(
    inviteInput({ email: ' Parent@Example.COM ' }),
    harness.ownerContext
  );
  const repeated = await harness.handler(
    inviteInput({ email: 'parent@example.com' }),
    harness.ownerContext
  );

  assert.equal(first.created, true);
  assert.deepEqual(repeated, {
    id: first.id,
    code: first.code,
    teamName: 'Tigers',
    playerName: 'Sam',
    email: 'parent@example.com',
    existingUser: false,
    autoLinked: false,
    completed: false,
    completedBy: null,
    completedAt: null,
    created: false,
    reused: true
  });
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 1);
  assert.equal(getDocsWithPrefix(harness.docs, 'parentInviteRateLimits/').length, 3);
});

test('replays the completed auto-linked outcome for the same operation without quota or mail duplication', async () => {
  const codes = ['PARENT12', 'PARENT34'];
  const harness = createHarness({
    createInviteCode: () => codes.shift(),
    senderMaxInvites: 1,
    recipientMaxInvites: 1
  });
  const input = inviteInput({ idempotencyKey: 'bulk-42:invite:player-1:parent@example.com' });
  const first = await harness.handler(input, harness.ownerContext);
  const accessPath = `accessCodes/${first.code}`;
  harness.docs.set(accessPath, {
    ...harness.docs.get(accessPath),
    used: true,
    usedBy: 'parent-1',
    status: 'accepted',
    autoAccepted: true,
    usedAt: NOW
  });
  const limitsBeforeRetry = clone(getDocsWithPrefix(harness.docs, 'parentInviteRateLimits/'));

  const repeated = await harness.handler(input, harness.ownerContext);

  assert.deepEqual(repeated, {
    id: first.id,
    code: first.code,
    teamName: 'Tigers',
    playerName: 'Sam',
    email: 'parent@example.com',
    existingUser: true,
    autoLinked: true,
    completed: true,
    completedBy: 'parent-1',
    completedAt: NOW,
    created: false,
    reused: true
  });
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 1);
  assert.deepEqual(getDocsWithPrefix(harness.docs, 'parentInviteRateLimits/'), limitsBeforeRetry);
  assert.equal(getDocsWithPrefix(harness.docs, 'mail/').length, 0);
});

test('renews an expired or revoked invite for the same operation', async (t) => {
  for (const terminalState of ['expired', 'revoked']) {
    await t.test(terminalState, async () => {
      const codes = ['PARENT12', 'PARENT34'];
      const harness = createHarness({ createInviteCode: () => codes.shift() });
      const input = inviteInput({ idempotencyKey: 'legacy-roster-import:team-1:player-1:parent@example.com' });
      const first = await harness.handler(input, harness.ownerContext);
      const accessPath = `accessCodes/${first.code}`;

      if (terminalState === 'expired') {
        harness.setNowMillis(NOW_MILLIS + (8 * 24 * 60 * 60 * 1000));
      } else {
        harness.docs.set(accessPath, {
          ...harness.docs.get(accessPath),
          active: false,
          revoked: true,
          status: 'revoked'
        });
      }

      const renewed = await harness.handler(input, harness.ownerContext);

      assert.equal(renewed.created, true);
      assert.equal(renewed.code, 'PARENT34');
      assert.notEqual(renewed.code, first.code);
      assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 2);
      assert.deepEqual(
        getDocsWithPrefix(harness.docs, 'teams/team-1/inviteIdempotency/')
          .map(([, value]) => value.accessCode),
        ['PARENT34', 'PARENT34']
      );
    });
  }
});

test('rejects reusing an operation key for a different parent invite request', async () => {
  const codes = ['PARENT12', 'PARENT34'];
  const harness = createHarness({ createInviteCode: () => codes.shift() });
  const idempotencyKey = 'legacy-roster-import:team-1:player-1:parent@example.com';
  await harness.handler(inviteInput({ idempotencyKey }), harness.ownerContext);

  await assert.rejects(
    harness.handler(
      inviteInput({ email: 'other@example.com', idempotencyKey }),
      harness.ownerContext
    ),
    (error) => error.code === 'failed-precondition'
  );

  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 1);
});

test('reuses the server-owned active coordinate beyond ten historical invites', async () => {
  const historical = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [
    `accessCodes/HISTORY${String(index).padStart(2, '0')}`,
    {
      code: `HISTORY${String(index).padStart(2, '0')}`,
      type: 'parent_invite',
      teamId: 'team-1',
      playerId: 'player-1',
      email: 'parent@example.com',
      used: true,
      status: 'accepted'
    }
  ]));
  const harness = createHarness({ initialDocs: historical });
  const active = await harness.handler(inviteInput(), harness.ownerContext);

  const repeated = await harness.handler(
    inviteInput({ idempotencyKey: 'new-bulk-operation' }),
    harness.ownerContext
  );

  assert.equal(repeated.code, active.code);
  assert.equal(repeated.reused, true);
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 13);
});

test('sender exhaustion creates no access code, mail, or partial recipient reservation', async () => {
  const codes = ['PARENT12', 'PARENT34'];
  const harness = createHarness({
    createInviteCode: () => codes.shift(),
    senderMaxInvites: 1,
    recipientMaxInvites: 10
  });
  await harness.handler(inviteInput({ email: 'first@example.com' }), harness.ownerContext);
  const before = clone([...harness.docs.entries()]);

  await assert.rejects(
    harness.handler(inviteInput({ email: 'second@example.com' }), harness.ownerContext),
    (error) => error.code === 'resource-exhausted'
  );

  assert.deepEqual([...harness.docs.entries()], before);
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 1);
  assert.equal(getDocsWithPrefix(harness.docs, 'mail/').length, 0);
  assert.equal(getDocsWithPrefix(harness.docs, 'parentInviteRateLimits/').length, 3);
});

test('normalized-recipient exhaustion creates no access code, mail, or partial sender reservation', async () => {
  const codes = ['PARENT12', 'PARENT34'];
  const harness = createHarness({
    createInviteCode: () => codes.shift(),
    senderMaxInvites: 10,
    recipientMaxInvites: 1
  });
  await harness.handler(inviteInput({ email: ' Shared@Example.com ' }), harness.ownerContext);
  const before = clone([...harness.docs.entries()]);

  await assert.rejects(
    harness.handler(
      inviteInput({ playerId: 'player-2', email: 'shared@EXAMPLE.COM' }),
      harness.adminContext
    ),
    (error) => error.code === 'resource-exhausted'
  );

  assert.deepEqual([...harness.docs.entries()], before);
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 1);
  assert.equal(getDocsWithPrefix(harness.docs, 'mail/').length, 0);
  assert.equal(getDocsWithPrefix(harness.docs, 'parentInviteRateLimits/').length, 3);
});

test('one callable creation triggers one initial mail while reuse and rejection add nothing', async () => {
  const codes = ['PARENT12', 'PARENT34'];
  const harness = createHarness({
    createInviteCode: () => codes.shift(),
    senderMaxInvites: 1,
    recipientMaxInvites: 10
  });
  const trigger = createInviteEmailOnCreateHandler({
    shouldQueueInviteEmail: (invite) => invite.type === 'parent_invite' && Boolean(invite.email),
    autoLinkParentInvite: async () => {},
    loadLatestInvite: async (snapshot) => snapshot.data(),
    queueInviteEmail: async (codeId, invite) => {
      const path = `mail/invite_${codeId}`;
      if (!harness.docs.has(path)) {
        harness.docs.set(path, { to: [invite.email], accessCodeId: codeId });
        harness.writes.push([path, clone(harness.docs.get(path))]);
      }
    }
  });

  const created = await harness.handler(inviteInput(), harness.ownerContext);
  const accessPath = `accessCodes/${created.code}`;
  await trigger({
    id: created.code,
    data: () => clone(harness.docs.get(accessPath))
  }, { params: { codeId: created.code } });
  const reused = await harness.handler(
    inviteInput({ email: ' PARENT@example.com ' }),
    harness.ownerContext
  );
  await assert.rejects(
    harness.handler(inviteInput({ email: 'other@example.com' }), harness.ownerContext),
    (error) => error.code === 'resource-exhausted'
  );

  assert.equal(created.created, true);
  assert.equal(reused.reused, true);
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 1);
  assert.equal(getDocsWithPrefix(harness.docs, 'mail/').length, 1);
});

test('surfaces an asynchronous trigger queue failure after invite creation', async () => {
  const harness = createHarness();
  const trigger = createInviteEmailOnCreateHandler({
    shouldQueueInviteEmail: () => true,
    autoLinkParentInvite: async () => {},
    loadLatestInvite: async (snapshot) => snapshot.data(),
    queueInviteEmail: async () => {
      throw new Error('mail queue unavailable');
    }
  });
  const created = await harness.handler(inviteInput(), harness.ownerContext);
  const accessPath = `accessCodes/${created.code}`;

  await assert.rejects(
    trigger({
      id: created.code,
      data: () => clone(harness.docs.get(accessPath))
    }, { params: { codeId: created.code } }),
    /mail queue unavailable/
  );

  assert.equal(created.created, true);
  assert.equal(getDocsWithPrefix(harness.docs, 'mail/').length, 0);
});

test('manual share invites remain bounded and reusable without creating mail', async () => {
  const harness = createHarness({ senderMaxInvites: 1 });
  const first = await harness.handler(inviteInput({ email: '' }), harness.ownerContext);
  const repeated = await harness.handler(inviteInput({ email: '  ' }), harness.ownerContext);

  assert.equal(first.created, true);
  assert.equal(repeated.reused, true);
  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 1);
  assert.equal(getDocsWithPrefix(harness.docs, 'parentInviteRateLimits/').length, 2);
  assert.equal(getDocsWithPrefix(harness.docs, 'mail/').length, 0);
});

function createDefaultLimitHarness(initialDocs) {
  let counter = 0;
  const harness = createHarness({
    initialDocs,
    createInviteCode: () => `C${String(counter++).padStart(7, '0')}`
  });
  // Production defaults: no sender/recipient overrides.
  return { ...harness, handler: harness.createHandler({ senderMaxInvites: undefined, recipientMaxInvites: undefined }) };
}

test('default limits let one coach invite two contacts for every player on a 20-player roster', async () => {
  const players = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [
    `teams/team-1/players/roster-${index}`,
    { name: `Player ${index}`, number: String(index) }
  ]));
  const harness = createDefaultLimitHarness(players);

  for (let index = 0; index < 20; index += 1) {
    for (const contact of ['a', 'b']) {
      const result = await harness.handler(
        inviteInput({ playerId: `roster-${index}`, email: `family${index}${contact}@example.com` }),
        harness.ownerContext
      );
      assert.equal(result.created, true);
    }
  }

  assert.equal(getDocsWithPrefix(harness.docs, 'accessCodes/').length, 40);
  assert.equal(PARENT_INVITE_SENDER_MAX_INVITES, 40);
  await assert.rejects(
    harness.handler(inviteInput(), harness.ownerContext),
    { code: 'resource-exhausted' }
  );
});

test('default limits let one family email be invited for several children on the same day', async () => {
  const harness = createDefaultLimitHarness({
    'teams/team-1/players/player-3': { name: 'Jo', number: '10' },
    'teams/team-1/players/player-4': { name: 'Max', number: '11' },
    'teams/team-1/players/player-5': { name: 'Lee', number: '12' },
    'teams/team-1/players/player-6': { name: 'Kit', number: '13' }
  });

  for (const playerId of ['player-1', 'player-2', 'player-3', 'player-4', 'player-5']) {
    const result = await harness.handler(inviteInput({ playerId }), harness.ownerContext);
    assert.equal(result.created, true);
  }
  assert.equal(PARENT_INVITE_RECIPIENT_MAX_INVITES, 5);
  await assert.rejects(
    harness.handler(inviteInput({ playerId: 'player-6' }), harness.ownerContext),
    { code: 'resource-exhausted' }
  );
});

test('the sender budget is counted per team', async () => {
  const codes = ['TEAMONE1', 'TEAMTWO2', 'TEAMONE3'];
  const harness = createHarness({
    createInviteCode: () => codes.shift(),
    senderMaxInvites: 1,
    globalSenderMaxInvites: 3,
    recipientMaxInvites: 10,
    initialDocs: {
      'teams/team-2': { name: 'Lions', ownerId: 'owner-1', adminEmails: [] },
      'teams/team-2/players/player-9': { name: 'Kit', number: '4' }
    }
  });

  await harness.handler(inviteInput({ email: 'first@example.com' }), harness.ownerContext);
  const otherTeam = await harness.handler(
    inviteInput({ teamId: 'team-2', playerId: 'player-9', email: 'second@example.com' }),
    harness.ownerContext
  );
  assert.equal(otherTeam.created, true);

  await assert.rejects(
    harness.handler(inviteInput({ playerId: 'player-2', email: 'third@example.com' }), harness.ownerContext),
    (error) => error.code === 'resource-exhausted'
  );
});

test('two full team budgets exhaust the same sender across teams without partial writes', async () => {
  const harness = createDefaultLimitHarness({
    'teams/team-2': { ownerId: 'owner-1' },
    'teams/team-2/players/player-1': { name: 'Kit' },
    'teams/team-3': { ownerId: 'owner-1' },
    'teams/team-3/players/player-1': { name: 'Jo' }
  });
  for (const teamId of ['team-1', 'team-2']) {
    for (let i = 0; i < 40; i += 1) {
      const input = inviteInput({ teamId, email: `family${i}@example.com` });
      assert.equal((await harness.handler(input, harness.ownerContext)).created, true);
    }
  }

  const before = clone([...harness.docs.entries()]);
  const third = inviteInput({ teamId: 'team-3' });
  await assert.rejects(harness.handler(third, harness.ownerContext), {
    code: 'resource-exhausted',
    details: { retryAfterSeconds: 86400 }
  });
  const retry = await harness.handler(inviteInput({ email: 'family0@example.com' }), harness.ownerContext);
  assert.equal(retry.reused, true);
  assert.deepEqual([...harness.docs.entries()], before);

  harness.setNowMillis(NOW_MILLIS + 86400000);
  assert.equal((await harness.handler(third, harness.ownerContext)).created, true);
});

test('an existing sender override still limits new invites across teams', async () => {
  const harness = createHarness({
    senderMaxInvites: '1',
    initialDocs: {
      'teams/team-2': { ownerId: 'owner-1' },
      'teams/team-2/players/player-1': { name: 'Kit' }
    }
  });
  await harness.handler(inviteInput(), harness.ownerContext);
  await assert.rejects(
    harness.handler(inviteInput({ teamId: 'team-2' }), harness.ownerContext),
    { code: 'resource-exhausted' }
  );
});
