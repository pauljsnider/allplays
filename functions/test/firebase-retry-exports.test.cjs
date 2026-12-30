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

test('season options and both athlete profile saves are discovered as non-retry callables', () => {
  for (const name of ['getAthleteSeasonOptions', 'saveParentAthleteProfile', 'saveAthleteProfileProjection']) {
    const endpoint = deployed[name].__endpoint;
    assert.ok(endpoint.callableTrigger, name);
    assert.equal(endpoint.eventTrigger, undefined, name);
    assert.equal(deployed[name].__trigger?.failurePolicy, undefined, name);
  }
});
