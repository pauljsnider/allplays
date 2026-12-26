'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  GENERIC_FRIEND_REQUEST_ERROR,
  buildCanonicalFriendshipId,
  createSendFriendRequestHandler,
  extractServerTeamIds
} = require('../friend-request-core.cjs');

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function cloneDoc(data) {
  return data && typeof data === 'object' ? { ...data } : data;
}

function createFakeFirestore(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs).map(([path, data]) => [path, cloneDoc(data)]));

  function makeDocRef(path) {
    const id = path.split('/').pop();
    return {
      id,
      path,
      async get() {
        return {
          id,
          exists: store.has(path),
          data: () => (store.has(path) ? cloneDoc(store.get(path)) : undefined)
        };
      }
    };
  }

  return {
    store,
    doc: makeDocRef,
    collection(name) {
      return {
        doc(id) {
          return makeDocRef(`${name}/${id}`);
        }
      };
    },
    async runTransaction(callback) {
      const staged = new Map();
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data) {
          staged.set(ref.path, cloneDoc(data));
        }
      };
      const result = await callback(tx);
      for (const [path, data] of staged.entries()) {
        store.set(path, data);
      }
      return result;
    }
  };
}

const FakeTimestamp = {
  fromMillis(ms) {
    return { _ms: ms, toMillis: () => ms, toDate: () => new Date(ms) };
  }
};

function createHandler(firestore, overrides = {}) {
  return createSendFriendRequestHandler({
    firestore,
    HttpsError: FakeHttpsError,
    assertEmailVerified: overrides.assertEmailVerified || (async () => {}),
    loadPublicUserProfileAuthIdentity: async () => ({ emailVerified: true }),
    Timestamp: FakeTimestamp,
    nowMsFn: overrides.nowMsFn || (() => 1_700_000_000_000),
    requesterMaxRequests: overrides.requesterMaxRequests ?? 20,
    recipientMaxRequests: overrides.recipientMaxRequests ?? 30,
    ...overrides
  });
}

test('creates canonical pending friendship with server-derived shared teams and ignores caller-forged teams', async () => {
  const firestore = createFakeFirestore({
    'users/user-a': { parentTeamIds: ['team-1', 'team-2'] },
    'publicUserProfiles/user-a': { discoveryTeamIds: ['team-1'] },
    'users/user-b': { coachOf: ['team-2', 'team-3'] },
    'publicUserProfiles/user-b': { discoveryTeamIds: ['team-2'] },
    'teams/team-2': { name: 'Wildcats', ownerId: 'user-b' },
    'teams/team-9': { name: 'Forged Team' }
  });
  const handler = createHandler(firestore);

  const result = await handler({
    recipientId: 'user-b',
    sharedTeamIds: ['team-9', 'team-1'],
    sharedTeamNames: ['Forged Team']
  }, { auth: { uid: 'user-a', token: { email_verified: true } } });

  assert.equal(result.friendshipId, 'user-a__user-b');
  assert.equal(result.status, 'pending');
  assert.deepEqual(result, { friendshipId: 'user-a__user-b', status: 'pending' });

  const stored = firestore.store.get('friendships/user-a__user-b');
  assert.deepEqual(Object.keys(stored).sort(), [
    'blockedBy',
    'createdAt',
    'memberIds',
    'recipientId',
    'requesterId',
    'respondedAt',
    'sharedTeamIds',
    'sharedTeamNames',
    'status',
    'updatedAt'
  ]);
  assert.deepEqual(stored.memberIds, ['user-a', 'user-b']);
  assert.deepEqual(stored.sharedTeamIds, ['team-2']);
  assert.deepEqual(stored.sharedTeamNames, ['Wildcats']);
  assert.equal(stored.respondedAt, null);
});

test('returns identical generic error for cross-team, nonexistent, deleted, malformed, self, and blocked requests without mutating friendships', async () => {
  const firestore = createFakeFirestore({
    'users/user-a': { parentTeamIds: ['team-1'] },
    'users/user-other-team': { parentTeamIds: ['team-2'] },
    'users/user-deleted': { parentTeamIds: ['team-1'], deleted: true },
    'users/user-blocked': { parentTeamIds: ['team-1'] },
    'friendships/user-a__user-blocked': {
      requesterId: 'user-blocked',
      recipientId: 'user-a',
      memberIds: ['user-a', 'user-blocked'],
      status: 'blocked',
      blockedBy: ['user-blocked']
    }
  });
  const handler = createHandler(firestore);

  const cases = [
    { recipientId: 'user-other-team' },
    { recipientId: 'nonexistent-user' },
    { recipientId: 'user-deleted' },
    { recipientId: 'user-a' },
    { recipientId: 'bad/id' },
    { recipientId: 'a'.repeat(129) },
    { recipientId: 'user-blocked' }
  ];

  for (const payload of cases) {
    await assert.rejects(
      () => handler(payload, { auth: { uid: 'user-a', token: { email_verified: true } } }),
      (error) => error instanceof FakeHttpsError &&
        error.code === 'failed-precondition' &&
        error.message === GENERIC_FRIEND_REQUEST_ERROR
    );
  }

  assert.equal(firestore.store.has('friendships/user-a__user-other-team'), false);
  assert.equal(firestore.store.has('friendships/nonexistent-user__user-a'), false);
  assert.equal(firestore.store.get('friendships/user-a__user-blocked').status, 'blocked');
});

test('re-requesting after declined or removed resets to pending while already-pending or accepted does not mutate', async () => {
  const originalCreatedAt = FakeTimestamp.fromMillis(1_600_000_000_000);
  const firestore = createFakeFirestore({
    'users/user-a': { parentTeamIds: ['team-1'] },
    'users/user-b': { parentTeamIds: ['team-1'] },
    'teams/team-1': { name: 'Tigers' },
    'friendships/user-a__user-b': {
      requesterId: 'user-b',
      recipientId: 'user-a',
      memberIds: ['user-a', 'user-b'],
      status: 'declined',
      sharedTeamIds: ['team-1'],
      sharedTeamNames: ['Tigers'],
      blockedBy: [],
      respondedAt: FakeTimestamp.fromMillis(1_650_000_000_000),
      createdAt: originalCreatedAt,
      updatedAt: FakeTimestamp.fromMillis(1_650_000_000_000)
    }
  });
  const handler = createHandler(firestore);

  const ctx = (uid) => ({ auth: { uid } });
  const ref = 'friendships/user-a__user-b';
  const aToB = () => handler({ recipientId: 'user-b' }, ctx('user-a'));
  const bToA = () => handler({ recipientId: 'user-a' }, ctx('user-b'));
  for (const status of ['declined', 'removed']) {
    firestore.store.set(ref, { ...firestore.store.get(ref), status });
    await assert.rejects(aToB, { code: 'failed-precondition', message: GENERIC_FRIEND_REQUEST_ERROR });
    assert.equal((await bToA()).status, 'pending');
    const updated = firestore.store.get(ref);
    assert.equal(updated.requesterId, 'user-b');
    assert.equal(updated.recipientId, 'user-a');
    assert.equal(updated.respondedAt, null);
    assert.equal(updated.createdAt, originalCreatedAt);
    assert.equal((await bToA()).status, 'pending');
    await assert.rejects(aToB, { code: 'failed-precondition', message: GENERIC_FRIEND_REQUEST_ERROR });
    assert.equal(firestore.store.get(ref), updated);
  }

  const accepted = { ...firestore.store.get(ref), status: 'accepted' };
  firestore.store.set(ref, accepted);
  assert.deepEqual(await aToB(), { friendshipId: 'user-a__user-b', status: 'accepted' });
  assert.equal(firestore.store.get(ref), accepted);
});

test('enforces persistent requester and recipient quotas across fresh handler instances', async () => {
  const firestore = createFakeFirestore({
    'users/req-1': { parentTeamIds: ['team-1'] },
    'users/req-2': { parentTeamIds: ['team-1'] },
    'users/rec-1': { parentTeamIds: ['team-1'] },
    'users/rec-2': { parentTeamIds: ['team-1'] },
    'users/rec-3': { parentTeamIds: ['team-1'] },
    'teams/team-1': { name: 'Tigers' }
  });

  // Requester limit = 2 across separate handler instances (simulates cold starts)
  const h1 = createHandler(firestore, { requesterMaxRequests: 2, recipientMaxRequests: 5 });
  await h1({ recipientId: 'rec-1' }, { auth: { uid: 'req-1', token: { email_verified: true } } });
  const h2 = createHandler(firestore, { requesterMaxRequests: 2, recipientMaxRequests: 5 });
  await h2({ recipientId: 'rec-2' }, { auth: { uid: 'req-1', token: { email_verified: true } } });
  const h3 = createHandler(firestore, { requesterMaxRequests: 2, recipientMaxRequests: 5 });
  await assert.rejects(
    () => h3({ recipientId: 'rec-3' }, { auth: { uid: 'req-1', token: { email_verified: true } } }),
    (error) => error instanceof FakeHttpsError && error.message === GENERIC_FRIEND_REQUEST_ERROR
  );
  assert.equal(firestore.store.has('friendships/rec-3__req-1'), false);

  // Recipient limit = 1 blocks a second requester targeting rec-1
  const h4 = createHandler(firestore, { requesterMaxRequests: 10, recipientMaxRequests: 1 });
  await assert.rejects(
    () => h4({ recipientId: 'rec-1' }, { auth: { uid: 'req-2', token: { email_verified: true } } }),
    (error) => error instanceof FakeHttpsError && error.message === GENERIC_FRIEND_REQUEST_ERROR
  );
  assert.equal(firestore.store.has('friendships/rec-1__req-2'), false);
});

test('candidate IDs honor explicit parent scope and are not authority', () => {
  assert.equal(buildCanonicalFriendshipId('z-user', 'a-user'), 'a-user__z-user');
  assert.equal(buildCanonicalFriendshipId('same', 'same'), '');
  assert.deepEqual(
    extractServerTeamIds(
      {
        parentTeamIds: ['team-b'],
        coachOf: ['team-a'],
        parentOf: [{ teamId: 'team-c' }],
        parentPlayerKeys: ['team-d::player-1']
      },
      { discoveryTeamIds: ['team-e', 'team-a'] }
    ),
    ['team-a', 'team-b', 'team-e']
  );
});

test('requires an active team and current access on both sides, not stale discovery or global privilege', async () => {
  const caller = { parentTeamIds: ['t'] };
  const verified = { emailVerified: true, email: 'staff@example.test' };
  const cases = [
    { user: { parentTeamIds: [], parentOf: [{ teamId: 't' }] }, team: {} },
    { user: { coachOf: ['t'], email: verified.email }, team: { adminEmails: [] } },
    { user: { coachOf: ['t'], email: verified.email }, identity: { ...verified, email: 'new@example.test' }, team: { adminEmails: [verified.email] } },
    { user: { parentPlayerKeys: ['t::p'], isAdmin: true }, team: {} },
    { user: { parentTeamIds: ['t'] } },
    { user: { parentTeamIds: ['t'] }, team: { archived: true } },
    { user: { parentTeamIds: ['t'] }, team: {}, identity: { ...verified, userDisabled: true } },
    { user: { parentTeamIds: ['t'] }, team: {}, identity: { ...verified, emailVerified: false } },
    { user: { parentTeamIds: ['t'] }, team: {}, callerIdentity: { ...verified, userDisabled: true } }
  ];
  for (const { user, team, identity = verified, callerIdentity = verified } of cases) {
    const db = createFakeFirestore({
      'users/a': caller, 'users/b': user, 'publicUserProfiles/b': { discoveryTeamIds: ['t'] },
      ...(team ? { 'teams/t': team } : {})
    });
    const handler = createHandler(db, {
      loadPublicUserProfileAuthIdentity: async (uid) => uid === 'b' ? identity : callerIdentity
    });
    await assert.rejects(() => handler({ recipientId: 'b' }, { auth: { uid: 'a' } }),
      { code: 'failed-precondition', message: GENERIC_FRIEND_REQUEST_ERROR });
    assert.equal(db.store.has('friendships/a__b'), false);
  }

  const db = createFakeFirestore({
    'users/a': caller, 'users/b': { coachOf: ['t'] },
    'teams/t': { adminEmails: ['STAFF@example.test'], name: 'Staff team' }
  });
  const handler = createHandler(db, { loadPublicUserProfileAuthIdentity: async () => verified });
  assert.deepEqual(await handler({ recipientId: 'b' }, { auth: { uid: 'a' } }),
    { friendshipId: 'a__b', status: 'pending' });
});

test('fails closed on excessive overlap and refuses malformed existing relationships before returning', async () => {
  const teams = Array.from({ length: 11 }, (_, i) => `t-${i}`);
  const db = createFakeFirestore({
    'users/a': { parentTeamIds: teams }, 'users/b': { parentTeamIds: teams },
    'teams/t-0': {}
  });
  const handler = createHandler(db);
  const send = () => handler({ recipientId: 'b' }, { auth: { uid: 'a' } });
  const rejection = { code: 'failed-precondition', message: GENERIC_FRIEND_REQUEST_ERROR };
  await assert.rejects(send, rejection);
  assert.equal(db.store.has('friendships/a__b'), false);
  db.store.set('users/b', { parentTeamIds: ['t-0'] });
  for (const changes of [
    { memberIds: ['a', 'c'] },
    { requesterId: 'c' },
    { blockedBy: ['a'] },
    { blockedBy: null },
    { status: 'unknown' }
  ]) {
    const existing = { requesterId: 'a', recipientId: 'b', memberIds: ['a', 'b'], status: 'pending', ...changes };
    db.store.set('friendships/a__b', existing);
    await assert.rejects(send, rejection);
    assert.equal(db.store.get('friendships/a__b'), existing);
  }
});
