require('./resource-packets-network-guard.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

// Load the same full export surface as Firebase discovery, including handlers
// returned by factories rather than declared inline in index.js.
process.env.FUNCTIONS_CONTROL_API = 'true';
process.env.GCLOUD_PROJECT = 'demo-allplays';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-allplays', storageBucket: 'demo-allplays.appspot.com' });
const deployed = require('../index.js');

test('every discovered retry policy has a scoped production acknowledgement', () => {
  const workflow = readFileSync(resolve(__dirname, '../../.github/workflows/deploy-prod.yml'), 'utf8');
  const targets = new Set();
  for (const group of ['function_targets', 'inventory_producer_target', 'cleanup_compatibility_target']) {
    const match = workflow.match(new RegExp('^ +retry_enabled_' + group + '="([^"]+)"$', 'm'));
    assert.ok(match, group);
    for (const target of match[1].split(',')) targets.add(target);
  }
  const retries = Object.entries(deployed)
    .filter(([, fn]) => fn.__endpoint?.eventTrigger?.retry || fn.__trigger?.failurePolicy?.retry)
    .map(([name]) => 'functions:' + name);
  assert.deepEqual(retries.sort(), [...targets].sort());
});

test('privacy recovery and witness stay unpublished together; deletion cleanup remains live', () => {
  assert.equal(typeof deployed.cleanupDeletedAthleteProfilePrivacy, 'function');
  for (const name of ['getAthleteProfilePrivacyVersion', 'updateAthleteProfilePrivacy', 'witnessAthleteProfilePrivacyCommit']) {
    assert.equal(Object.hasOwn(deployed, name), false, name);
  }
});

test('tracking-attempt export is a dormant v1 callable in the actual discovery stack', async () => {
  const { loadStack } = require('../node_modules/firebase-functions/lib/runtime/loader.js');
  const endpoint = (await loadStack(resolve(__dirname, '..'))).endpoints.discardTrackingAttempt;
  assert.equal(endpoint.platform, 'gcfv1');
  assert.ok(endpoint.callableTrigger);
  assert.equal(endpoint.eventTrigger, undefined);
  const service = require('firebase-admin').auth();
  const store = require('firebase-admin').firestore();
  const original = [service.getUser, store.runTransaction, store.getAll];
  const unused = () => assert.fail('The dormant callable tried to read.');
  try {
    service.getUser = store.runTransaction = store.getAll = unused;
    for (const mode of ['preview', 'commit', 'verify', 'unknown']) {
      for (const data of [{ mode }, { mode, teamId: 'team', gameId: 'game' }]) {
        await assert.rejects(deployed.discardTrackingAttempt.run(data, {}), { code: 'unavailable' });
      }
    }
    await assert.rejects(deployed.discardTrackingAttempt.run(null, {}), { code: 'unavailable' });
  } finally {
    [service.getUser, store.runTransaction, store.getAll] = original;
  }
});

test('season options and both athlete profile saves are discovered as non-retry callables', () => {
  for (const name of ['getAthleteSeasonOptions', 'saveParentAthleteProfile', 'saveAthleteProfileProjection']) {
    const endpoint = deployed[name].__endpoint;
    assert.ok(endpoint.callableTrigger, name);
    assert.equal(endpoint.eventTrigger, undefined, name);
    assert.equal(deployed[name].__trigger?.failurePolicy, undefined, name);
  }
});
