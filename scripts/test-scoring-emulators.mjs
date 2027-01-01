import { copyFileSync, mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const projectId = 'demo-allplays';
const host = '127.0.0.1';
const emulators = {
  auth: { host, port: 9499 }, firestore: { host, port: 8480, websocketPort: 9450 },
  functions: { host, port: 5401 }, hub: { host, port: 4501 },
  logging: { host, port: 4601 }, ui: { enabled: false }, singleProjectMode: true
};
const dir = mkdtempSync(join(tmpdir(), 'allplays-scoring-emulators-'));
try {
  symlinkSync(join(root, 'functions/node_modules'), join(dir, 'node_modules'));
  copyFileSync(join(root, 'firestore.rules'), join(dir, 'firestore.rules'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    main: 'index.cjs', engines: { node: '22' },
    dependencies: { 'firebase-admin': '12.7.0', 'firebase-functions': '5.1.1' }
  }));
  writeFileSync(join(dir, 'index.cjs'), `
require(${JSON.stringify(join(root, 'functions/test/resource-packets-network-guard.cjs'))});
if (process.env.GCLOUD_PROJECT !== '${projectId}' || process.env.FIRESTORE_EMULATOR_HOST !== '${host}:8480'
    || process.env.FIREBASE_AUTH_EMULATOR_HOST !== '${host}:9499') throw new Error('Isolated scoring emulators required');
const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
const { Firestore, FieldPath } = require('firebase-admin/firestore');
admin.initializeApp({ projectId: '${projectId}', credential: { getAccessToken: async () => ({ access_token: 'local-emulator-only', expires_in: 3600 }) } });
const { registerGameScoringPlayers } = require(${JSON.stringify(join(root, 'functions/game-scoring-players-callable.cjs'))});
const firestore = new Firestore({ projectId: '${projectId}' });
exports.getGameScoringPlayers = registerGameScoringPlayers(functions.https, firestore);
const { createDiscardTrackingAttempt } = require(${JSON.stringify(join(root, 'functions/tracking-attempt-discard.cjs'))});
const { createVerifiedEmailSensitiveActionGuard } = require(${JSON.stringify(join(root, 'functions/verified-email-policy.cjs'))});
const HttpsError = functions.https.HttpsError;
const { createDelegatedTeamContextHandler } = require(${JSON.stringify(join(root, 'functions/delegated-team-context-core.cjs'))});
const load = async path => (await firestore.doc(path).get()).data() || null;
const gamePath = (team, game) => 'teams/' + team + '/games/' + game;
exports.getDelegatedTeamContext = functions.https.onCall(createDelegatedTeamContextHandler({
  loadTeam: team => load('teams/' + team),
  loadUser: async uid => await load('users/' + uid) || {},
  loadGame: (team, game) => load(gamePath(team, game)),
  loadRsvp: (team, game, uid) => load(gamePath(team, game) + '/rsvps/' + uid),
  makeError: (code, message) => new HttpsError(code, message)
}));
const preview = (enabled) => functions.https.onCall(createDiscardTrackingAttempt({
  enabled, firestore, documentId: () => FieldPath.documentId(), getAuth: () => admin.auth(),
  HttpsError, assertSensitiveEmailVerified: createVerifiedEmailSensitiveActionGuard({ firestore, HttpsError })
}));
exports.discardTrackingAttempt = preview(true);
exports.dormantDiscardTrackingAttempt = preview(false);
`);
  writeFileSync(join(dir, 'firebase.json'), JSON.stringify({
    functions: { source: '.', ignore: ['node_modules', 'firebase.json'] },
    firestore: { rules: 'firestore.rules' }, emulators
  }));
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, JAVA_HOME: process.env.JAVA_HOME,
    CI: 'true', GCLOUD_PROJECT: projectId, FIREBASE_CLI_DISABLE_TELEMETRY: '1' };
  const result = spawnSync(join(root, 'node_modules/.bin/firebase'), [
    'emulators:exec', '--config', join(dir, 'firebase.json'), '--project', projectId,
    '--only', 'auth,firestore,functions', `node --test --test-concurrency=1 ${['game-scoring-players', 'tracking-attempt-discard']
      .map((name) => JSON.stringify(join(root, 'functions/test', name + '.emulator.cjs'))).join(' ')}`
  ], { cwd: dir, stdio: 'inherit', env });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
