'use strict';
require('./resource-packets-network-guard.cjs');
const test = require('node:test');
const { accountBarrierId } = require('../resource-packets-core.cjs');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { Firestore } = require('firebase-admin/firestore');
const projectId = 'demo-allplays-resource';
if (process.env.GCLOUD_PROJECT !== projectId || process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8280' || process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9299') throw new Error('Isolated trigger stack required');
admin.initializeApp({ projectId, credential: { getAccessToken: async () => ({ access_token: 'local-only', expires_in: 3600 }) } });
const db = new Firestore({ projectId });
async function eventually(check) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.fail('Emulator trigger did not reach expected state');
}
test('real outbox and Auth deletion triggers use isolated sinks', async () => {
  const tokens = {};
  for (const uid of ['trigger-staff', 'trigger-parent', 'trigger-disabled', 'trigger-other']) {
    const email = `${uid}@example.invalid`; const password = 'LocalTriggerFixture-123!';
    await admin.auth().createUser({ uid, email, password, emailVerified: true });
    await db.doc(`users/${uid}`).set({ active: true, parentTeamIds: ['trigger-team'], parentPlayerKeys: uid === 'trigger-parent' || uid === 'trigger-disabled' ? ['trigger-team::child'] : ['trigger-team::other-child'], notifications: { enabled: uid !== 'trigger-disabled' } });
    const response = await fetch('http://127.0.0.1:9299/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-only', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    tokens[uid] = (await response.json()).idToken; assert.ok(tokens[uid]);
  }
  await db.doc('teams/trigger-team').set({ ownerId: 'trigger-staff', active: true });
  await db.doc('teams/trigger-team/players/child').set({ name: 'Synthetic child', active: true });
  await db.doc('teams/trigger-team/players/other-child').set({ name: 'Sibling', active: true });
  await db.doc('teams/other-team').set({ active: true });
  await db.doc('teams/other-team/players/child').set({ name: 'Same ID on another team', active: true });
  let n = 0;
  async function command(uid, data) {
    const response = await fetch(`http://127.0.0.1:5201/${projectId}/us-central1/resourcePacketsCommand`, { method: 'POST', headers: { Authorization: `Bearer ${tokens[uid]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { teamId: 'trigger-team', requestId: `trigger-${++n}`, ...data } }) });
    const result = await response.json(); assert.equal(response.status, 200, JSON.stringify(result)); return result.result;
  }
  await command('trigger-staff', { action: 'saveResource', resourceId: 'resource', expectedRevision: 0, title: 'Footwork', teachingPoint: 'Stay balanced', url: 'https://example.com/resource' });
  await command('trigger-staff', { action: 'saveDraft', assignmentId: 'packet', expectedRevision: 0, title: 'Practice', resourceIds: ['resource'], playerIds: ['child'] });
  await command('trigger-staff', { action: 'publish', assignmentId: 'packet', expectedRevision: 1, confirm: true, notify: true });
  const outbox = (await db.collection('resourcePacketTeams/trigger-team/outbox').get()).docs[0];
  await eventually(async () => (await outbox.ref.get()).data().state === 'sent');
  const sink = db.collection(`resourcePacketTestSink/${outbox.id}/recipients`);
  assert.deepEqual((await sink.get()).docs.map(doc => doc.id), ['trigger-parent']);
  await outbox.ref.update({ replayTest: true });
  await command('trigger-parent', { action: 'report', assignmentId: 'packet', version: 1, playerId: 'child', resourceId: 'resource', kind: 'practiced', value: true });
  async function query(uid, data) {
    return fetch(`http://127.0.0.1:5201/${projectId}/us-central1/resourcePacketsQuery`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens[uid]}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data })
    });
  }
  const family = { view: 'family', teamId: 'trigger-team', playerId: 'child' };
  for (const scope of [{}, { assignmentId: 'packet' }]) {
    const request = { ...family, ...scope };
    const allowed = await query('trigger-parent', request);
    assert.equal(allowed.status, 200);
    const { tasks } = (await allowed.json()).result;
    assert.deepEqual(tasks.map(({ teamId, playerId, assignmentId }) => [teamId, playerId, assignmentId]),
      [['trigger-team', 'child', 'packet']]);
    for (const [uid, data] of [
      ['trigger-other', { ...request, uid: 'trigger-parent', staff: true }],
      ['trigger-parent', { ...request, playerId: 'other-child' }],
      ['trigger-parent', { ...request, teamId: 'other-team' }]
    ]) {
      const denied = await query(uid, data);
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).error.status, 'PERMISSION_DENIED');
    }
  }
  const trimmed = await query('trigger-parent', { ...family, teamId: ' trigger-team ', playerId: ' child ' });
  assert.equal(trimmed.status, 200);
  assert.deepEqual((await trimmed.json()).result.tasks.map(task => task.assignmentId), ['packet']);
  const evidence = await db.collection('resourcePacketTeams/trigger-team/evidence').get();
  assert.equal(evidence.size, 1);
  const entry = evidence.docs[0].data();
  assert.equal(entry.actorUid, 'trigger-parent');
  assert.equal(entry.playerId, 'child');
  assert.equal(entry.kind, 'practiced');
  assert.equal(entry.verifiedPlayback, false);
  await command('trigger-staff', { action: 'archive', assignmentId: 'packet', expectedRevision: 2 });
  const late = db.doc('resourcePacketTeams/trigger-team/outbox/late-after-archive');
  await late.set({ ...outbox.data(), state: 'pending' });
  await eventually(async () => (await late.get()).data().state === 'suppressed');
  assert.equal((await db.collection('resourcePacketTestSink/late-after-archive/recipients').get()).size, 0);

  const stuck = db.doc('resourcePacketTeams/trigger-team/outbox/stale-dispatch');
  await stuck.set({ ...outbox.data(), state: 'dispatching', attemptedAt: '2020-01-01T00:00:00.000Z' });
  assert.deepEqual(await command('trigger-staff', { action: 'retryNotification', deliveryId: stuck.id, confirm: true }), { notification: 'uncertain', resent: false });
  assert.equal((await stuck.get()).data().state, 'uncertain');
  assert.equal((await db.collection('resourcePacketTestSink/stale-dispatch/recipients').get()).size, 0);
  await admin.auth().deleteUser('trigger-parent');
  await eventually(async () => (await db.doc(`resourcePacketAccountBarriers/${accountBarrierId('trigger-parent')}`).get()).exists && (await db.collection('resourcePacketTeams/trigger-team/evidence').get()).empty);
  assert.equal((await db.collection('resourcePacketActors/trigger-parent/records').get()).size, 0);
  assert.equal((await sink.get()).size, 1);
});
