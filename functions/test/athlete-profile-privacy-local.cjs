'use strict';

const projectId = 'demo-allplays';
const host = '127.0.0.1';
const ports = { auth: 9599, firestore: 8580, functions: 5501, storage: 9590 };
const bucketNames = [projectId + '.appspot.com', projectId + '-image.appspot.com'];

function isolatedAdmin() {
  const expected = {
    GCLOUD_PROJECT: projectId, FIREBASE_AUTH_EMULATOR_HOST: host + ':' + ports.auth,
    FIRESTORE_EMULATOR_HOST: host + ':' + ports.firestore,
    FIREBASE_STORAGE_EMULATOR_HOST: host + ':' + ports.storage
  };
  if (Object.entries(expected).some(([key, value]) => process.env[key] !== value)) {
    throw new Error('Exact isolated privacy emulator endpoints required');
  }
  require('./resource-packets-network-guard.cjs');
  const admin = require('firebase-admin');
  // The trigger SDK requires an Admin credential class. This key is generated
  // in memory and never authenticates to any external service.
  const privateKey = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' });
  const credential = admin.credential.cert({
    projectId, clientEmail: 'fixture@demo-allplays.iam.gserviceaccount.com', privateKey
  });
  credential.getAccessToken = async () => ({ access_token: 'local-emulator-only', expires_in: 3600 });
  credential.getProjectId = async () => projectId;
  return admin.initializeApp({ projectId, credential, storageBucket: bucketNames[0] });
}

const storageOrigin = 'http://' + host + ':' + ports.storage;
const firebaseOrigin = 'https://firebasestorage.googleapis.com';

function mediaUrl(value, from, to) {
  const url = new URL(value);
  const match = /^\/v0\/b\/([^/]+)\/o\/[^/]+$/.exec(url.pathname);
  if (url.origin !== from || !match || !bucketNames.includes(match[1]) ||
      url.hash || url.username || url.password || url.searchParams.get('alt') !== 'media') {
    throw new Error('Unexpected fixture media URL');
  }
  return to + url.pathname + url.search;
}

// Avoid holding transaction read locks across a whole group during teardown.
// Fail closed if a fixture changes between the ownership check and the commit.
async function removeSeasonFixtures(db, owned) {
  const paths = [...owned.keys()].reverse();
  for (let i = 0; i < paths.length; i += 100) {
    const snapshots = await db.getAll(...paths.slice(i, i + 100).map(path => db.doc(path)));
    const batch = db.batch();
    let pending = false;
    for (const current of snapshots) {
      const { created, version } = owned.get(current.ref.path);
      if (current.exists && current.createTime.isEqual(created) && current.updateTime.isEqual(version)) {
        batch.delete(current.ref, { lastUpdateTime: version });
        pending = true;
      }
    }
    if (pending) await batch.commit();
  }
}

module.exports = { removeSeasonFixtures, projectId, host, ports, bucketNames, isolatedAdmin, storageOrigin,
  canonicalUrl: url => mediaUrl(url, storageOrigin, firebaseOrigin),
  loopbackUrl: url => mediaUrl(url, firebaseOrigin, storageOrigin) };
