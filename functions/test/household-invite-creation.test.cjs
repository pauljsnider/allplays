'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createCreateHouseholdInviteHandler,
  isValidAccountEntitlementRecord
} = require('../household-invite-creation-core.cjs');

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
  let autoIdCounter = 0;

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

  function makeCollectionRef(path) {
    const prefix = `${path}/`;
    return {
      path,
      doc(customId) {
        autoIdCounter += 1;
        const id = customId || `auto-${autoIdCounter}`;
        return makeDocRef(`${path}/${id}`);
      },
      async get() {
        const docs = [];
        for (const [docPath, data] of store.entries()) {
          if (!docPath.startsWith(prefix)) continue;
          const rest = docPath.slice(prefix.length);
          if (rest.includes('/')) continue;
          docs.push({
            id: rest,
            exists: true,
            data: () => cloneDoc(data)
          });
        }
        return { docs };
      }
    };
  }

  return {
    store,
    doc: makeDocRef,
    collection: makeCollectionRef,
    async runTransaction(callback) {
      const staged = new Map();
      const tx = {
        async get(target) {
          return target.get();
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
    return {
      _ms: ms,
      toMillis: () => ms,
      toDate: () => new Date(ms)
    };
  }
};

function createHandlerForTest(firestore, overrides = {}) {
  if (overrides.openToAll !== undefined) {
    firestore.store.set('platformConfig/premium', { openToAll: overrides.openToAll });
  }
  const now = overrides.now || new Date('2026-06-01T12:00:00.000Z');
  return createCreateHouseholdInviteHandler({
    firestore,
    HttpsError: FakeHttpsError,
    assertEmailVerified: overrides.assertEmailVerified || (async () => {}),
    Timestamp: FakeTimestamp,
    nowFn: () => now,
    generateCode: overrides.generateCode || (() => 'HOME1234'),
    origin: 'https://allplays.ai'
  });
}

test('allows household invite creation when premium access is globally open and writes membership and accessCode atomically', async () => {
  const firestore = createFakeFirestore({
    'users/parent-1': {
      parentPlayerKeys: ['team-1::player-1']
    }
  });
  const handler = createHandlerForTest(firestore, {
    openToAll: true
  });

  const result = await handler({
    email: ' Caregiver@Example.com ',
    displayName: ' Alex Guardian ',
    teamId: 'team-1',
    playerId: 'player-1',
    teamName: 'Tigers',
    playerName: 'Sam',
    playerNumber: '12',
    relation: 'Guardian'
  }, { auth: { uid: 'parent-1', token: { email_verified: true } } });

  assert.equal(result.code, 'HOME1234');
  assert.equal(result.inviteUrl, 'https://allplays.ai/app/#/accept-invite?code=HOME1234&type=household');
  assert.ok(result.membershipId);

  const membership = firestore.store.get(`users/parent-1/familyMemberships/${result.membershipId}`);
  const accessCode = firestore.store.get('accessCodes/HOME1234');
  assert.equal(membership.email, 'caregiver@example.com');
  assert.equal(membership.status, 'pending');
  assert.equal(membership.organizerUserId, 'parent-1');
  assert.equal(membership.accessCodeId, 'HOME1234');
  assert.equal(membership.accessCode, 'HOME1234');
  assert.equal(membership.inviteUrl, result.inviteUrl);

  assert.equal(accessCode.type, 'household_invite');
  assert.equal(accessCode.code, 'HOME1234');
  assert.equal(accessCode.email, 'caregiver@example.com');
  assert.equal(accessCode.familyMembershipId, result.membershipId);
  assert.equal(accessCode.organizerUserId, 'parent-1');
  assert.equal(accessCode.generatedBy, 'parent-1');
  assert.equal(accessCode.teamId, 'team-1');
  assert.equal(accessCode.playerId, 'player-1');
  assert.equal(accessCode.used, false);
  assert.equal(accessCode.revoked, false);
});

test('allows household invite creation when premium is closed and account has a valid active entitlement', async () => {
  const firestore = createFakeFirestore({
    'users/parent-1': {
      parentPlayerKeys: ['team-1::player-1']
    },
    'users/parent-1/entitlements/family-1': {
      status: 'active',
      scope: 'account',
      userId: 'parent-1',
      expiresAt: '2026-12-31T00:00:00.000Z',
      validUntil: '2028-02-29'
    }
  });
  const handler = createHandlerForTest(firestore, {
    openToAll: false
  });

  const result = await handler({
    email: 'caregiver@example.com',
    teamId: 'team-1',
    playerId: 'player-1',
    relation: 'Grandparent'
  }, { auth: { uid: 'parent-1', token: { email_verified: true } } });

  assert.equal(result.code, 'HOME1234');
  assert.ok(firestore.store.has(`users/parent-1/familyMemberships/${result.membershipId}`));
  assert.ok(firestore.store.has('accessCodes/HOME1234'));
});

test('rejects household invite creation when premium is closed and no valid entitlement exists', async () => {
  const invalidEntitlements = [
    ['missing entitlement', null],
    ['malformed revocation flag', { status: 'active', revoked: 'false' }],
    ['bad secondary owner binding', { status: 'active', userId: 'parent-1', uid: 'other-user' }],
    ['blank owner binding', { status: 'active', userId: '' }],
    ['expired secondary expiry', { status: 'active', expiresAt: null, endAt: '2026-05-31' }],
    ['malformed secondary expiry', { status: 'active', expiresAt: '2026-12-31', validUntil: {} }],
    ['expired entitlement', { status: 'active', userId: 'parent-1', expiresAt: '2026-05-31T00:00:00.000Z' }],
    ['revoked flag', { status: 'active', userId: 'parent-1', revoked: true }],
    ['revokedAt timestamp', { status: 'active', userId: 'parent-1', revokedAt: '2026-05-01T00:00:00.000Z' }],
    ['inactive status', { status: 'canceled', userId: 'parent-1' }],
    ['malformed expiry', { status: 'active', userId: 'parent-1', expiresAt: 'not-a-date' }],
    ['impossible date-only expiry', { status: 'active', expiresAt: '2027-02-30' }],
    ['impossible datetime expiry', { status: 'active', expiresAt: '2027-04-31T00:30:00+02:00' }],
    ['non-leap February expiry', { status: 'active', expiresAt: '2100-02-29T00:00:00Z' }],
    ['different user binding', { status: 'active', userId: 'other-user', expiresAt: '2026-12-31T00:00:00.000Z' }],
    ['team-scoped entitlement', { status: 'active', scope: 'team', tier: 'team-pass', userId: 'parent-1' }]
  ];

  for (const [label, entitlement] of invalidEntitlements) {
    const initialDocs = {
      'users/parent-1': { parentPlayerKeys: ['team-1::player-1'] }
    };
    if (entitlement) {
      initialDocs['users/parent-1/entitlements/ent-1'] = entitlement;
    }
    const firestore = createFakeFirestore(initialDocs);
    const handler = createHandlerForTest(firestore, {
      openToAll: false
    });

    await assert.rejects(
      () => handler({
        email: 'caregiver@example.com',
        teamId: 'team-1',
        playerId: 'player-1'
      }, { auth: { uid: 'parent-1', token: { email_verified: true } } }),
      (error) => error instanceof FakeHttpsError && error.code === 'permission-denied',
      `expected permission-denied for ${label}`
    );

    assert.equal(firestore.store.has('accessCodes/HOME1234'), false, `no accessCode for ${label}`);
    for (const key of firestore.store.keys()) {
      assert.equal(key.startsWith('users/parent-1/familyMemberships/'), false, `no membership for ${label}`);
    }
  }
});

test('rejects unverified email callers without writing partial documents', async () => {
  const firestore = createFakeFirestore({
    'users/parent-1': { parentPlayerKeys: ['team-1::player-1'] }
  });
  const handler = createHandlerForTest(firestore, {
    openToAll: true
  });

  await assert.rejects(
    () => handler({
      email: 'caregiver@example.com',
      teamId: 'team-1',
      playerId: 'player-1'
    }, { auth: { uid: 'parent-1', token: { email_verified: false } } }),
    (error) => error instanceof FakeHttpsError && error.code === 'failed-precondition'
  );

  assert.equal(firestore.store.has('accessCodes/HOME1234'), false);
});

test('rejects players outside the caller parentPlayerKeys scope without creating partial documents', async () => {
  const firestore = createFakeFirestore({
    'users/parent-1': {
      parentPlayerKeys: ['team-1::player-1']
    }
  });
  const handler = createHandlerForTest(firestore, {
    openToAll: true
  });

  await assert.rejects(
    () => handler({
      email: 'caregiver@example.com',
      teamId: 'team-2',
      playerId: 'player-9'
    }, { auth: { uid: 'parent-1', token: { email_verified: true } } }),
    (error) => error instanceof FakeHttpsError && error.code === 'permission-denied'
  );

  assert.equal(firestore.store.has('accessCodes/HOME1234'), false);
  for (const key of firestore.store.keys()) {
    assert.equal(key.startsWith('users/parent-1/familyMemberships/'), false);
  }
});

test('enforces the four-slot limit and rejects duplicate active/pending emails', async () => {
  const firestore = createFakeFirestore({
    'users/parent-1': { parentPlayerKeys: ['team-1::player-1'] },
    'users/parent-1/familyMemberships/m1': { email: 'one@example.com', status: 'active' },
    'users/parent-1/familyMemberships/m2': { email: 'two@example.com', status: 'pending' },
    'users/parent-1/familyMemberships/m3': { email: 'three@example.com', status: 'active' },
    'users/parent-1/familyMemberships/m4': { email: 'four@example.com', status: 'pending' }
  });
  const handler = createHandlerForTest(firestore, {
    openToAll: true
  });

  await assert.rejects(
    () => handler({
      email: 'five@example.com',
      teamId: 'team-1',
      playerId: 'player-1'
    }, { auth: { uid: 'parent-1', token: { email_verified: true } } }),
    (error) => error instanceof FakeHttpsError && error.code === 'failed-precondition'
  );
  assert.equal(firestore.store.has('accessCodes/HOME1234'), false);

  firestore.store.delete('users/parent-1/familyMemberships/m4');
  await assert.rejects(
    () => handler({
      email: 'ONE@example.com',
      teamId: 'team-1',
      playerId: 'player-1'
    }, { auth: { uid: 'parent-1', token: { email_verified: true } } }),
    (error) => error instanceof FakeHttpsError && error.code === 'already-exists'
  );
  assert.equal(firestore.store.has('accessCodes/HOME1234'), false);
});

test('isValidAccountEntitlementRecord rejects non-string binding fields and accepts matching account entitlements', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');
  assert.equal(
    isValidAccountEntitlementRecord({ status: 'active', userId: 'parent-1' }, 'parent-1', now),
    true
  );
  assert.equal(
    isValidAccountEntitlementRecord({ status: 'active', purchasedByUid: 12345 }, 'parent-1', now),
    false
  );
});

test('rejects overlong email and player identifiers instead of truncating input', () => {
  const { normalizeCreateHouseholdInviteInput } = require('../household-invite-creation-core.cjs');
  const valid = { email: 'person@example.test', teamId: 'team-1', playerId: 'player-1' };
  assert.throws(() => normalizeCreateHouseholdInviteInput({ ...valid, email: 'person@example.test.' + 'x'.repeat(254) }), /valid email/);
  assert.throws(() => normalizeCreateHouseholdInviteInput({ ...valid, playerId: 'x'.repeat(129) }), /Invalid playerId/);
});

test('rechecks grant expiry on every transaction attempt', async () => {
  const before = new Date('2026-06-01T12:00:00.000Z');
  const after = new Date('2026-06-01T12:00:02.000Z');
  const firestore = createFakeFirestore({
    'users/parent-1': { parentPlayerKeys: ['team-1::player-1'] },
    'users/parent-1/entitlements/account': { status: 'active', expiresAt: '2026-06-01T12:00:01.000Z' }
  });
  const originalRun = firestore.runTransaction;
  firestore.runTransaction = async (work) => {
    // Discard the first attempt, as Firestore would on a retriable conflict.
    await work({ get: (ref) => ref.get(), set() {} });
    return originalRun(work);
  };
  let attempts = 0;
  const handler = createCreateHouseholdInviteHandler({
    firestore, HttpsError: FakeHttpsError, assertEmailVerified: async () => {},
    nowFn: () => (attempts++ === 0 ? before : after),
    generateCode: () => 'SAFE2345'
  });
  await assert.rejects(handler({
    email: 'person@example.test', teamId: 'team-1', playerId: 'player-1'
  }, { auth: { uid: 'parent-1', token: { email_verified: true } } }), { code: 'permission-denied' });
  assert.equal(attempts, 2);
  assert.equal(firestore.store.size, 2);
});
