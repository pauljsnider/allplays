'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { hasTeamAdminAccess } = require('../team-admin-access-core.cjs');
const { createManagedTeamDiscovery, createPublicTeamDiscovery } = require('../team-discovery-core.cjs');

function team(id, data) {
  return { id, exists: true, data: () => data };
}

// Capture every field, filter and projection without loading index.js or a Firebase SDK.
function fakeTeams(load) {
  const reads = [];
  const firestore = {
    collection(name) {
      assert.equal(name, 'teams');
      const query = { filters: [], fields: [], order: [] };
      return {
        where(...filter) { query.filters.push(filter); return this; },
        orderBy(field) { query.order.push(field); return this; },
        select(...fields) { query.fields = fields; return this; },
        limit(size) { query.limit = size; return this; },
        async get() {
          reads.push(query);
          const docs = await load(query);
          return { docs, size: docs.length };
        }
      };
    }
  };
  return { firestore, reads };
}

const documentId = () => '__name__';
const context = { auth: { uid: 'owner', token: { email_verified: true, email: 'Owner@example.test' } } };
const owner = { uid: 'owner', emailVerified: true, email: 'owner@example.test', user: {} };

function managed(firestore, getOpportunityCaller = async () => owner) {
  return createManagedTeamDiscovery({
    firestore,
    documentId,
    HttpsError: class extends Error {
      constructor(code, message) { super(message); this.code = code; }
    },
    requireOpportunityAuth: (ctx) => {
      if (!ctx.auth?.uid) throw new Error('unauthenticated');
      return ctx.auth.uid;
    },
    getOpportunityCaller,
    getVerifiedEmailAuthorizationCaller: (caller) => caller,
    hasOpportunityTeamAdminAccess: (caller, record) => hasTeamAdminAccess({ ...caller, team: record }),
    isOpportunityPlatformAdmin: (caller) => caller.user.isAdmin === true,
    isFamilyShareTeamActive: (record) => record.active !== false,
    runWithConcurrencyLimit: (items, _limit, work) => Promise.all(items.map(work))
  });
}

test('public discovery checks the rate limit before any query and projects only public teams', async () => {
  const { firestore, reads } = fakeTeams(() => [
    team('visible', { isPublic: true, name: 'Bats', adminEmails: ['hidden@example.test'] }),
    team('archived', { isPublic: true, archived: true }),
    team('private', { isPublic: false })
  ]);
  const browse = createPublicTeamDiscovery({
    firestore,
    documentId,
    assertBrowseRateLimit: (ctx) => { if (ctx.blocked) throw new Error('rate limited'); }
  });
  await assert.rejects(browse({}, { blocked: true }), /rate limited/);
  assert.equal(reads.length, 0);
  const page = await browse({});
  assert.deepEqual(reads[0].filters, [['isPublic', '==', true]]);
  assert.deepEqual(reads[0].order, ['__name__']);
  assert.ok(reads[0].fields.includes('archived'));
  assert.ok(!reads[0].fields.includes('adminEmails'));
  assert.deepEqual(page.items.map((item) => item.id), ['visible']);
  assert.equal(page.items[0].adminEmails, undefined);
});

test('managed discovery starts projected reads before profile load finishes and rechecks each grant', async () => {
  const { firestore, reads } = fakeTeams(() => [
    team('owned', { name: 'Owned', ownerId: owner.uid }),
    team('stale', { name: 'Other', ownerId: 'another', ownerEmailLower: owner.email })
  ]);
  let release;
  const profile = new Promise((resolve) => { release = resolve; });
  const { listManagedTeamsHandler } = managed(firestore, () => profile);
  const page = listManagedTeamsHandler({ includeParentTeams: true }, context);
  assert.deepEqual(reads.map((q) => q.filters[0][0]),
    ['ownerId', 'adminEmails', 'ownerEmailLower', 'ownerEmail', 'ownerEmail']);
  assert.ok(reads.every((q) => q.fields.includes('ownerId') && q.fields.includes('adminEmails')));
  release(owner);
  const result = await page;
  assert.equal(reads.length, 5);
  assert.equal(result.isPartial, false);
  assert.deepEqual(result.items.map((item) => item.id), ['owned']);
});

test('unauthenticated callers and non-admin platform requests issue no team queries', async () => {
  const { firestore, reads } = fakeTeams(() => []);
  const { listManagedTeamsHandler } = managed(firestore);
  await assert.rejects(listManagedTeamsHandler({}), /unauthenticated/);
  await assert.rejects(listManagedTeamsHandler({ includeAllTeams: true }, context), { code: 'permission-denied' });
  assert.equal(reads.length, 0);
});

test('unverified email does not start alias queries and total failure cannot prove empty access', async () => {
  const { firestore, reads } = fakeTeams(() => { throw new Error('unavailable'); });
  const { listManagedTeamsHandler } = managed(firestore);
  await assert.rejects(listManagedTeamsHandler({}, {
    auth: { uid: owner.uid, token: { email: owner.email, email_verified: false } }
  }), /unavailable/);
  assert.deepEqual(reads.map((q) => q.filters), [[['ownerId', '==', owner.uid]]]);
});

test('a failed alias query preserves known teams with partial status and strict callers reject', async () => {
  const { firestore } = fakeTeams(({ filters }) => {
    if (filters[0][0] === 'adminEmails') throw new Error('unavailable');
    return [team('owned', { name: 'Owned', ownerId: owner.uid })];
  });
  const { listManagedTeamsHandler, listOpportunityManagedTeamDocuments } = managed(firestore);
  const result = await listManagedTeamsHandler({}, context);
  assert.equal(result.isPartial, true);
  assert.deepEqual(result.items.map((item) => item.id), ['owned']);
  await assert.rejects(listOpportunityManagedTeamDocuments(owner), /unavailable/);
});
