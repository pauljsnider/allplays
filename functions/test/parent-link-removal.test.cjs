'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildUpdatedUserParentGrants,
  createRemoveParentFromPlayerHandler
} = require('../parent-link-removal-core.cjs');
const { isEligibleTeamFeePayer } = require('../team-fees-core.cjs');

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createTransactionalFakeFirestore(initialDocs = {}, { failOnCommit = false } = {}) {
  const store = new Map();
  for (const [docPath, data] of Object.entries(initialDocs)) {
    store.set(docPath, deepClone(data));
  }
  const writeLog = [];

  return {
    store,
    writeLog,
    doc(docPath) {
      return { path: docPath };
    },
    async runTransaction(fn) {
      const stagedWrites = [];
      const tx = {
        async get(ref) {
          const data = store.get(ref.path);
          return {
            exists: data !== undefined,
            data: () => deepClone(data)
          };
        },
        update(ref, patch) {
          if (!store.has(ref.path)) {
            throw new Error(`Document does not exist: ${ref.path}`);
          }
          stagedWrites.push({ path: ref.path, patch: deepClone(patch) });
        }
      };

      const result = await fn(tx);
      if (failOnCommit) {
        throw new Error('Simulated Firestore transaction commit failure');
      }
      for (const write of stagedWrites) {
        const current = store.get(write.path) || {};
        store.set(write.path, { ...current, ...write.patch });
        writeLog.push(write);
      }
      return result;
    }
  };
}

test('buildUpdatedUserParentGrants table-driven revocation, sibling preservation, and parentTeamIds recomputation', () => {
  const cases = [
    {
      name: 'removes sole link and clears parentTeamIds and parentPlayerKeys',
      user: {
        parentOf: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Avery' }],
        parentTeamIds: ['team-1'],
        parentPlayerKeys: ['team-1::player-1']
      },
      teamId: 'team-1',
      playerId: 'player-1',
      expected: {
        parentOf: [],
        parentTeamIds: [],
        parentPlayerKeys: [],
        changed: true
      }
    },
    {
      name: 'preserves sibling on same team and keeps teamId in parentTeamIds',
      user: {
        parentOf: [
          { teamId: 'team-1', playerId: 'player-1' },
          { teamId: 'team-1', playerId: 'player-2' }
        ],
        parentTeamIds: ['team-1'],
        parentPlayerKeys: ['team-1::player-1', 'team-1::player-2']
      },
      teamId: 'team-1',
      playerId: 'player-1',
      expected: {
        parentOf: [{ teamId: 'team-1', playerId: 'player-2' }],
        parentTeamIds: ['team-1'],
        parentPlayerKeys: ['team-1::player-2'],
        changed: true
      }
    },
    {
      name: 'preserves other-team link and removes revoked teamId from parentTeamIds',
      user: {
        parentOf: [
          { teamId: 'team-1', playerId: 'player-1' },
          { teamId: 'team-2', playerId: 'player-9' }
        ],
        parentTeamIds: ['team-1', 'team-2'],
        parentPlayerKeys: ['team-1::player-1', 'team-2::player-9']
      },
      teamId: 'team-1',
      playerId: 'player-1',
      expected: {
        parentOf: [{ teamId: 'team-2', playerId: 'player-9' }],
        parentTeamIds: ['team-2'],
        parentPlayerKeys: ['team-2::player-9'],
        changed: true
      }
    },
    {
      name: 'removes sparse key-only parentPlayerKeys entry even when parentOf is absent',
      user: {
        parentTeamIds: ['team-1'],
        parentPlayerKeys: ['team-1::player-1']
      },
      teamId: 'team-1',
      playerId: 'player-1',
      expected: {
        parentOf: [],
        parentTeamIds: [],
        parentPlayerKeys: [],
        changed: true
      }
    },
    {
      name: 'is idempotent when the link is already absent',
      user: {
        parentOf: [{ teamId: 'team-2', playerId: 'player-9' }],
        parentTeamIds: ['team-2'],
        parentPlayerKeys: ['team-2::player-9']
      },
      teamId: 'team-1',
      playerId: 'player-1',
      expected: {
        parentOf: [{ teamId: 'team-2', playerId: 'player-9' }],
        parentTeamIds: ['team-2'],
        parentPlayerKeys: ['team-2::player-9'],
        changed: false
      }
    }
  ];

  for (const tc of cases) {
    const actual = buildUpdatedUserParentGrants(tc.user, tc.teamId, tc.playerId);
    assert.deepEqual(actual, tc.expected, tc.name);
  }
});

test('non-platform team admin atomically revokes private profile parent and user payment/player grants while preserving sibling', async () => {
  const syncedUids = [];
  const firestore = createTransactionalFakeFirestore({
    'teams/team-1': {
      ownerId: 'owner-1',
      adminEmails: ['assistant@example.com']
    },
    'users/admin-uid': {
      isAdmin: false,
      email: 'assistant@example.com'
    },
    'teams/team-1/players/player-1': {
      name: 'Avery',
      number: '7'
    },
    'teams/team-1/players/player-1/private/profile': {
      parents: [
        { userId: 'parent-1', email: 'parent1@example.com', relation: 'Parent' },
        { userId: 'parent-2', email: 'parent2@example.com', relation: 'Parent' }
      ],
      medicalInfo: 'Peanut allergy'
    },
    'users/parent-1': {
      parentOf: [
        { teamId: 'team-1', playerId: 'player-1', playerName: 'Avery' },
        { teamId: 'team-1', playerId: 'player-2', playerName: 'Sam' }
      ],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1', 'team-1::player-2']
    }
  });

  const handler = createRemoveParentFromPlayerHandler({
    firestore,
    HttpsError: FakeHttpsError,
    nowProvider: () => '2026-12-01T00:00:00.000Z',
    syncPublicUserProfile: async (uid) => {
      syncedUids.push(uid);
    }
  });

  // Before removal, parent-1 is eligible for both player-1 and sibling player-2 fee checkout
  const team = firestore.store.get('teams/team-1');
  const recipientPlayer1 = { teamId: 'team-1', playerId: 'player-1', playerKey: 'team-1::player-1' };
  const recipientPlayer2 = { teamId: 'team-1', playerId: 'player-2', playerKey: 'team-1::player-2' };
  assert.equal(
    isEligibleTeamFeePayer({ team, user: firestore.store.get('users/parent-1'), uid: 'parent-1', recipient: recipientPlayer1 }),
    true
  );

  // Non-platform team admin invokes callable
  const res = await handler(
    { teamId: 'team-1', playerId: 'player-1', parentUserId: 'parent-1' },
    { auth: { uid: 'admin-uid', token: { email: 'assistant@example.com' } } }
  );

  assert.equal(res.ok, true);
  assert.equal(res.removed, true);
  assert.equal(res.alreadyRemoved, false);
  assert.deepEqual(res.parentTeamIds, ['team-1']);
  assert.deepEqual(res.parentPlayerKeys, ['team-1::player-2']);
  assert.deepEqual(syncedUids, ['parent-1']);

  // Private profile removed parent-1 while keeping parent-2; public player doc untouched
  assert.deepEqual(
    firestore.store.get('teams/team-1/players/player-1/private/profile').parents,
    [{ userId: 'parent-2', email: 'parent2@example.com', relation: 'Parent' }]
  );
  assert.equal(firestore.store.get('teams/team-1/players/player-1').parents, undefined);

  // Post-removal: fee checkout authorization fails for removed player-1 before Stripe call, succeeds for sibling player-2
  const updatedParent = firestore.store.get('users/parent-1');
  assert.equal(
    isEligibleTeamFeePayer({ team, user: updatedParent, uid: 'parent-1', recipient: recipientPlayer1 }),
    false
  );
  assert.equal(
    isEligibleTeamFeePayer({ team, user: updatedParent, uid: 'parent-1', recipient: recipientPlayer2 }),
    true
  );

  // Idempotent second call performs no extra writes
  const writesBefore = firestore.writeLog.length;
  const second = await handler(
    { teamId: 'team-1', playerId: 'player-1', parentUserId: 'parent-1' },
    { auth: { uid: 'admin-uid', token: { email: 'assistant@example.com' } } }
  );
  assert.equal(second.ok, true);
  assert.equal(second.removed, false);
  assert.equal(second.alreadyRemoved, true);
  assert.equal(firestore.writeLog.length, writesBefore);
});

test('denies unrelated coaches/parents and leaves both player and user records unchanged', async () => {
  const firestore = createTransactionalFakeFirestore({
    'teams/team-1': {
      ownerId: 'owner-1',
      adminEmails: ['admin@example.com']
    },
    'users/other-coach': {
      isAdmin: false,
      email: 'other@example.com'
    },
    'teams/team-1/players/player-1/private/profile': {
      parents: [{ userId: 'parent-1', email: 'parent1@example.com' }]
    },
    'users/parent-1': {
      parentOf: [{ teamId: 'team-1', playerId: 'player-1' }],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1']
    }
  });
  const handler = createRemoveParentFromPlayerHandler({
    firestore,
    HttpsError: FakeHttpsError
  });

  await assert.rejects(
    () => handler({ teamId: 'team-1', playerId: 'player-1', parentUserId: 'parent-1' }, {}),
    (err) => err.code === 'unauthenticated'
  );
  await assert.rejects(
    () => handler(
      { teamId: 'team-1', playerId: 'player-1', parentUserId: 'parent-1' },
      { auth: { uid: 'other-coach', token: { email: 'other@example.com' } } }
    ),
    (err) => err.code === 'permission-denied'
  );

  assert.equal(firestore.writeLog.length, 0);
  assert.equal(firestore.store.get('teams/team-1/players/player-1/private/profile').parents.length, 1);
  assert.deepEqual(firestore.store.get('users/parent-1').parentPlayerKeys, ['team-1::player-1']);
});

test('transaction commit failure leaves neither player private profile nor user grants partially mutated', async () => {
  const firestore = createTransactionalFakeFirestore({
    'teams/team-1': { ownerId: 'owner-1', adminEmails: [] },
    'users/owner-1': { isAdmin: false },
    'teams/team-1/players/player-1/private/profile': {
      parents: [{ userId: 'parent-1', email: 'parent1@example.com' }]
    },
    'users/parent-1': {
      parentOf: [{ teamId: 'team-1', playerId: 'player-1' }],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1']
    }
  }, { failOnCommit: true });

  const handler = createRemoveParentFromPlayerHandler({
    firestore,
    HttpsError: FakeHttpsError
  });

  await assert.rejects(
    () => handler(
      { teamId: 'team-1', playerId: 'player-1', parentUserId: 'parent-1' },
      { auth: { uid: 'owner-1', token: { email: 'owner@example.com' } } }
    ),
    /transaction commit failure/
  );

  assert.equal(firestore.writeLog.length, 0);
  assert.deepEqual(
    firestore.store.get('teams/team-1/players/player-1/private/profile').parents,
    [{ userId: 'parent-1', email: 'parent1@example.com' }]
  );
  assert.deepEqual(firestore.store.get('users/parent-1').parentPlayerKeys, ['team-1::player-1']);
  assert.deepEqual(firestore.store.get('users/parent-1').parentTeamIds, ['team-1']);
});
