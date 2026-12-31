'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { hasTeamAdminAccess } = require('./team-admin-access-core.cjs');
const {
  PreviewError, requireEvidence, plain, validId, exactVersion, resolveGame, resolveHistory
} = require('./tracking-attempt-classic.cjs');

const messages = {
  unavailable: 'Tracking attempt preview is unavailable.',
  'invalid-argument': 'Invalid tracking attempt request.',
  unauthenticated: 'Sign in again to continue.',
  'permission-denied': 'Verified team management is required.',
  'failed-precondition': 'This tracking attempt cannot be previewed.',
  'resource-exhausted': 'This tracking attempt exceeds the preview limit.',
  aborted: 'Preview evidence changed. Try again.',
  internal: 'Tracking attempt preview could not be completed.'
};
const uncertain = (ok) => requireEvidence(ok, 'internal');
const email = (value) => value?.trim().toLowerCase() || '';
const emailShape = (value) => value === undefined || (typeof value === 'string' && !!value.trim());
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const compareVersion = (a, b) => a[0] - b[0] || a[1] - b[1];

function readDoc(snap, path, allowMissing = false) {
  const readVersion = exactVersion(snap?.readTime);
  uncertain(snap?.ref?.path === path && snap?.id === path.split('/').at(-1) && readVersion);
  if (snap.exists === false && allowMissing) {
    uncertain(snap.data() === undefined && !snap.updateTime);
    return { path, version: null, data: null };
  }
  const version = exactVersion(snap.updateTime);
  const created = exactVersion(snap.createTime);
  const data = snap.data();
  uncertain(snap.exists === true && version && created && compareVersion(created, version) <= 0 &&
    compareVersion(version, readVersion) <= 0 && plain(data));
  return { path, id: snap.id, version, created, readVersion, data };
}

async function scan(tx, firestore, path, idField, max, named = false) {
  const book = path.split('/').at(-1);
  const ref = firestore.collection(path);
  const order = named ? ref.orderBy('name') : ref;
  const query = order.orderBy(idField()).limit(max + 1);
  const snap = await tx.get(query);
  const readVersion = exactVersion(snap?.readTime);
  uncertain(readVersion && snap.query?.isEqual(query) && Array.isArray(snap.docs) &&
    snap.size === snap.docs.length && snap.empty === (snap.size === 0));
  requireEvidence(snap.size <= max, 'resource-exhausted');
  const seen = new Set();
  const rows = snap.docs.map((doc) => {
    uncertain(validId(doc?.id) && !seen.has(doc.id));
    const row = readDoc(doc, path + '/' + doc.id);
    uncertain(compareVersion(row.readVersion, readVersion) === 0);
    seen.add(doc.id);
    return { ...row, book };
  });
  return { rows, readVersion };
}

function bindConfirmation(evidence, nonce) {
  const { uid, grant, path, gameVersion, rowVersions, catalog, state, priorEpoch } = evidence;
  const { homeScore, awayScore, choices, volleyball, serve } = state;
  const common = [uid, grant, path, priorEpoch, [homeScore, awayScore], nonce, catalog, choices, volleyball];
  const revision = digest(['discard-preview/v1', common, gameVersion, rowVersions]);
  const id = 'discard-' + nonce + '-' + digest(['discard-tuple/v1', common, revision]);
  const resetId = id + '-' + digest([id, choices[0], serve]).slice(0, 16);
  return { resetId, revision, priorEpoch, homeScore, awayScore };
}

function createTrackingAttemptReader({ getAuth, firestore, documentId, assertSensitiveEmailVerified }) {
  async function liveIdentity(auth) {
    const { uid, token } = auth || {};
    const provider = token?.firebase?.sign_in_provider;
    requireEvidence(validId(uid) && uid.length <= 128 && typeof provider === 'string' && provider.trim() &&
      provider !== 'anonymous' && Number.isSafeInteger(token.auth_time) && token.auth_time > 0 &&
      token.auth_time <= Math.floor(Date.now() / 1000) && emailShape(token.email), 'unauthenticated');
    const user = await getAuth().getUser(uid).catch((error) => {
      requireEvidence(error?.code !== 'auth/user-not-found', 'unauthenticated');
      throw error;
    });
    uncertain(user?.uid === uid && typeof user.disabled === 'boolean' && emailShape(user.email));
    const after = user.tokensValidAfterTime == null ? null : Date.parse(user.tokensValidAfterTime);
    uncertain(after === null || Number.isFinite(after));
    const currentEmail = email(user.email);
    requireEvidence(!user.disabled && (after === null || token.auth_time * 1000 >= after) &&
      currentEmail === email(token.email), 'unauthenticated');
    requireEvidence(!currentEmail || (user.emailVerified === true && token.email_verified === true), 'permission-denied');
    const policy = await assertSensitiveEmailVerified({ auth: { uid, token: {
      email: currentEmail, email_verified: user.emailVerified === true
    } } }, 'discardTrackingAttempt');
    requireEvidence(policy?.allowed === true && policy.verified === true, 'permission-denied');
    return currentEmail;
  }

  function grantFor(uid, address, [team, profile]) {
    requireEvidence(team.data && hasTeamAdminAccess({
      team: team.data, user: profile.data, uid, email: address
    }), 'permission-denied');
    const authority = profile.data?.isAdmin === true ? 'global' :
      team.data.ownerId === uid ? 'owner' : 'email';
    return [authority, address, team.version, profile.version];
  }

  async function readAttempt(tx, auth, teamId, gameId) {
    const address = await liveIdentity(auth);
    const uid = auth.uid;
    const teamPath = 'teams/' + teamId;
    const profilePath = 'users/' + uid;
    const path = teamPath + '/games/' + gameId;
    const grantRefs = [firestore.doc(teamPath), firestore.doc(profilePath)];
    const readGrants = (docs) => {
      uncertain(Array.isArray(docs) && docs.length === grantRefs.length);
      return docs.map((doc, i) => readDoc(doc, grantRefs[i].path, true));
    };
    const grants = readGrants(await tx.getAll(...grantRefs));
    const grant = grantFor(uid, address, grants);
    let evidence;
    try {
      const game = readDoc(await tx.get(firestore.doc(path)), path, true);
      requireEvidence(game.data);
      const catalog = (await scan(tx, firestore, teamPath + '/statTrackerConfigs', documentId, 200, true)).rows;
      const state = resolveGame(game.data, grants[0].data, { id: gameId, gameId, teamId }, catalog, game.readVersion);
      const mutable = [];
      for (const book of ['events', 'aggregatedStats', 'privatePlayerStats']) {
        mutable.push(...(await scan(tx, firestore, path + '/' + book, documentId, 450 - mutable.length)).rows);
      }
      const history = await scan(tx, firestore, path + '/liveEvents', documentId, 450);
      const { activity, priorEpoch } = resolveHistory(game.data, state, history.rows, mutable, history.readVersion);
      const bindRow = (row) => [row.path, row.version];
      const rowVersions = [...mutable, ...history.rows].map(bindRow)
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      evidence = { uid, grant, path, gameVersion: game.version, rowVersions,
        catalog: catalog.map(bindRow), state, priorEpoch, activity };
    } finally {
      grantFor(uid, await liveIdentity(auth), grants);
    }
    return { evidence, grantRefs, readGrants };
  }

  return { readAttempt, liveIdentity, grantFor };
}

function createDiscardTrackingAttempt({ enabled, HttpsError, nonce = randomUUID, ...dependencies }) {
  const { firestore } = dependencies;
  const { readAttempt, liveIdentity, grantFor } = createTrackingAttemptReader(dependencies);
  return async (data, context) => {
    if (enabled !== true || data?.mode === 'commit' || data?.mode === 'verify') {
      throw new HttpsError('unavailable', messages.unavailable);
    }
    try {
      requireEvidence(plain(data) && Object.keys(data).length === 3 && data.mode === 'preview' &&
        validId(data.teamId) && validId(data.gameId) && !/^(shared_|sharedh_|shared::)/.test(data.gameId), 'invalid-argument');
      const auth = context?.auth;
      const { evidence, grantRefs, readGrants } = await firestore.runTransaction(
        (tx) => readAttempt(tx, auth, data.teamId, data.gameId));
      let fresh;
      let address;
      try {
        fresh = readGrants(await firestore.getAll(...grantRefs));
      } finally {
        address = await liveIdentity(auth);
      }
      requireEvidence(JSON.stringify(fresh.map((doc) => doc.version)) === JSON.stringify(evidence.grant.slice(2)), 'aborted');
      grantFor(evidence.uid, address, fresh);
      return evidence.activity ? { result: 'ready', ...bindConfirmation(evidence, nonce()) } : { result: 'empty' };
    } catch (error) {
      const code = error instanceof PreviewError && Object.hasOwn(messages, error.code) ? error.code : 'internal';
      throw new HttpsError(code, messages[code]);
    }
  };
}

module.exports = { createDiscardTrackingAttempt, createTrackingAttemptReader, bindConfirmation };
