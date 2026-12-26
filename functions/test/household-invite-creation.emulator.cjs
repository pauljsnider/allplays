'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const admin = require('firebase-admin');
const { HttpsError } = require('firebase-functions/v1/https');
const {
  createCreateHouseholdInviteHandler,
  HOUSEHOLD_INVITE_TTL_MS
} = require('../household-invite-creation-core.cjs');

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
process.env.VERIFIED_EMAIL_SENSITIVE_WRITES_MODE = 'observe';
admin.initializeApp({ projectId: 'demo-allplays-household' });
const db = admin.firestore();
const { createHouseholdInvite, redeemHouseholdInvite } = require('../index.js');
const config = db.doc('platformConfig/premium');
const teamId = 'team-test';
const playerId = 'player-test';
const input = { teamId, playerId, email: 'caregiver@example.test', playerNumber: '9' };
const ctx = (uid, verified = true, email = 'parent@example.test') =>
  ({ auth: { uid, token: { email, email_verified: verified } } });
const members = (uid) => db.collection(`users/${uid}/familyMemberships`);
const codeRef = (code) => db.doc(`accessCodes/${code}`);

async function seedParent(uid) {
  await db.doc(`users/${uid}`).set({ parentPlayerKeys: [`${teamId}::${playerId}`] });
}
async function assertNoIssue(uid, oldCount) {
  assert.equal((await members(uid).get()).size, 0);
  assert.equal((await db.collection('accessCodes').get()).size, oldCount);
}

before(async () => {
  await db.doc('securityPolicies/verifiedEmail').set({ mode: 'observe' });
});
after(async () => {
  await db.terminate();
  await admin.app().delete();
});

test('callable requires verification in observe mode and an exact current player key', async () => {
  const uid = 'parent-guard';
  await config.set({ openToAll: true });
  await seedParent(uid);
  const codes = (await db.collection('accessCodes').get()).size;
  await assert.rejects(createHouseholdInvite.run(input, {}), { code: 'unauthenticated' });
  await assert.rejects(createHouseholdInvite.run(input, ctx(uid, false)), { code: 'failed-precondition' });
  await assert.rejects(createHouseholdInvite.run({ ...input, playerId: 'other-player' }, ctx(uid)), { code: 'permission-denied' });
  await db.doc(`users/${uid}`).set({ parentPlayerKeys: [` ${teamId}::${playerId}`] });
  await assert.rejects(createHouseholdInvite.run(input, ctx(uid)), { code: 'permission-denied' });
  await assertNoIssue(uid, codes);
});

test('missing config requires a grant, while malformed config denies even with a grant', async () => {
  const uid = 'parent-grant';
  await seedParent(uid);
  await config.delete();
  const codes = (await db.collection('accessCodes').get()).size;
  await assert.rejects(createHouseholdInvite.run(input, ctx(uid)), { code: 'permission-denied' });
  await db.doc(`users/${uid}/entitlements/account`).set({
    status: 'active', expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 60 * 60 * 1000)
  });
  await config.set({ openToAll: 'true' });
  await assert.rejects(createHouseholdInvite.run(input, ctx(uid)), { code: 'unavailable' });
  await assertNoIssue(uid, codes);
  await config.delete();
  const { code, membershipId } = await createHouseholdInvite.run(input, ctx(uid));
  assert.equal((await members(uid).doc(membershipId).get()).get('accessCodeId'), code);
});

test('globally open issuance writes a linked pair and the existing callable redeems it', async () => {
  const uid = 'parent-roundtrip';
  const recipient = 'caregiver-roundtrip';
  await config.set({ openToAll: true });
  await seedParent(uid);
  await db.doc(`teams/${teamId}`).set({ name: 'Team' });
  await db.doc(`teams/${teamId}/players/${playerId}`).set({ name: 'Player' });
  const { code, inviteUrl, membershipId } = await createHouseholdInvite.run(input, ctx(uid));
  const params = new URLSearchParams(new URL(inviteUrl).hash.split('?')[1]);
  assert.equal(params.get('code'), code);
  assert.equal(params.get('type'), 'household');
  const membership = members(uid).doc(membershipId);
  assert.equal((await membership.get()).get('accessCodeId'), code);
  const invite = (await codeRef(code).get()).data();
  assert.equal(invite.familyMembershipId, membershipId);
  assert.equal(invite.playerNum, '9');
  assert.equal(invite.expiresAt.toMillis() - invite.createdAt.toMillis(), HOUSEHOLD_INVITE_TTL_MS);
  const redeemed = await redeemHouseholdInvite.run({ code }, ctx(recipient, true, input.email));
  assert.equal(redeemed.success, true);
  assert.equal((await membership.get()).get('status'), 'active');
  assert.equal((await codeRef(code).get()).get('usedBy'), recipient);
  assert.deepEqual((await db.doc(`users/${recipient}`).get()).get('parentPlayerKeys'), [`${teamId}::${playerId}`]);
});

test('concurrent callable requests cannot both take the last household slot', async () => {
  const uid = 'parent-race';
  await config.set({ openToAll: true });
  await seedParent(uid);
  await Promise.all(Array.from({ length: 3 }, (_, i) => members(uid).doc(`existing-${i}`).set({
    status: 'pending', email: `existing-${i}@example.test`
  })));
  const codeCount = (await db.collection('accessCodes').get()).size;
  const results = await Promise.allSettled([
    createHouseholdInvite.run(input, ctx(uid)),
    createHouseholdInvite.run({ ...input, email: 'second@example.test' }, ctx(uid))
  ]);
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1, JSON.stringify(results));
  assert.equal(results.find((entry) => entry.status === 'rejected').reason.code, 'failed-precondition');
  assert.equal((await members(uid).get()).size, 4);
  assert.equal((await db.collection('accessCodes').get()).size, codeCount + 1);
});

test('duplicates, occupied codes and aborted transactions do not leave partial invites', async () => {
  const uid = 'parent-atomic';
  await config.set({ openToAll: true });
  await seedParent(uid);
  await codeRef('HOME1234').set({ code: 'HOME1234', type: 'activation' });
  const codeCount = (await db.collection('accessCodes').get()).size;
  let candidates = ['HOME1234', 'SAFE2345'];
  const handler = (firestore) => createCreateHouseholdInviteHandler({
    firestore, HttpsError, assertEmailVerified: async () => {},
    Timestamp: admin.firestore.Timestamp, generateCode: () => candidates.shift()
  });
  const { code } = await handler(db)(input, ctx(uid));
  assert.equal(code, 'SAFE2345');
  assert.equal((await codeRef('HOME1234').get()).get('type'), 'activation');
  await assert.rejects(createHouseholdInvite.run({ ...input, email: ' CAREGIVER@example.test ' }, ctx(uid)), { code: 'already-exists' });

  candidates = Array(5).fill('HOME1234');
  await assert.rejects(handler(db)({ ...input, email: 'another@example.test' }, ctx(uid)), { code: 'aborted' });
  candidates = ['SAFE3456'];
  const abortBeforeCommit = {
    doc: db.doc.bind(db), collection: db.collection.bind(db),
    runTransaction: (work) => db.runTransaction(async (tx) => {
      await work(tx);
      throw new HttpsError('aborted', 'Test rollback');
    })
  };
  await assert.rejects(handler(abortBeforeCommit)({ ...input, email: 'another@example.test' }, ctx(uid)), /Test rollback/);
  assert.equal((await members(uid).get()).size, 1);
  assert.equal((await db.collection('accessCodes').get()).size, codeCount + 1);
});
