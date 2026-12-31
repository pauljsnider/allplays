'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const {
  parseDiscardId, discardIdWithTag, exactStoredEqual, discardProjection, discardMarker,
  discardReceipt, matchesDiscardReceipt
} = require('./tracking-discard-proof.cjs');
const { hasTeamAdminAccess } = require('./team-admin-access-core.cjs');
const {
  PreviewError, requireEvidence, plain, validId, validEpoch, exactVersion, compareVersion, resolveGame, resolveHistory, strictlyBeforeReset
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

async function scan(tx, firestore, path, idField, max, named = false, exclude = null) {
  const book = path.split('/').at(-1);
  const ref = firestore.collection(path);
  const order = named ? ref.orderBy('name') : ref;
  const query = (exclude ? order.where(idField(), '!=', exclude) : order).orderBy(idField()).limit(max + 1);
  const snap = await tx.get(query);
  const readVersion = exactVersion(snap?.readTime);
  uncertain(readVersion && snap.query?.isEqual(query) && Array.isArray(snap.docs) &&
    snap.size === snap.docs.length && snap.empty === (snap.size === 0));
  requireEvidence(snap.size <= max, 'resource-exhausted');
  const seen = new Set();
  const rows = snap.docs.map((doc) => {
    uncertain(validId(doc?.id) && doc.id !== exclude && !seen.has(doc.id));
    const row = readDoc(doc, path + '/' + doc.id);
    uncertain(compareVersion(row.readVersion, readVersion) === 0);
    seen.add(doc.id);
    return { ...row, book };
  });
  return { rows, readVersion };
}

function bindConfirmation(evidence, nonce, originalRevision) {
  const { uid, grant, path, gameVersion, rowVersions, catalog, state, priorEpoch } = evidence;
  const { homeScore, awayScore, choices, volleyball, serve } = state;
  const common = [uid, grant, path, priorEpoch, [homeScore, awayScore], nonce, catalog, choices, volleyball];
  const revision = originalRevision ?? digest(['discard-preview/v1', common, gameVersion, rowVersions]);
  const id = 'discard-' + nonce + '-' + digest(['discard-tuple/v1', common, revision]);
  const resetId = discardIdWithTag(id, choices[0], serve);
  return { resetId, revision, priorEpoch, homeScore, awayScore };
}

const sameTuple = (input, expected) => Object.keys(expected).every((k) => input[k] === expected[k]);

async function readDiscardProof(tx, firestore, path, marker) {
  const binding = parseDiscardId(marker.id);
  const { createdBy: uid, period: first, createdAt: stamp } = marker.data;
  if (!binding || !validId(uid) || typeof first !== 'string' || first.trim() !== first || !first ||
      !(stamp instanceof Timestamp) || compareVersion(marker.created, marker.version) !== 0) return null;
  const proof = { ...binding, path, resetId: marker.id, uid, first, stamp,
    version: new Timestamp(...marker.version) };
  if (!exactStoredEqual(marker.data, discardMarker(proof))) return null;
  const ref = firestore.doc('trackingDiscardReceipts/' + marker.id);
  const receipt = await tx.get(ref);
  readDoc(receipt, ref.path, true); // Missing proof is distinct from an incomplete read.
  return matchesDiscardReceipt(receipt, proof) ? proof : null;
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

  async function readAttempt(tx, auth, teamId, gameId, input) {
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
      const ids = { id: gameId, gameId, teamId };
      let state = resolveGame(game.data, grants[0].data, ids, catalog, game.readVersion);
      const verifying = input?.mode === 'verify';
      const exactMarker = verifying ? input.resetId : null;
      let verifiedMarker;
      if (exactMarker) {
        const ref = firestore.doc(path + '/liveEvents/' + exactMarker);
        const row = readDoc(await tx.get(ref), ref.path, true);
        requireEvidence(row.data, 'aborted');
        verifiedMarker = row;
      } else if (input?.mode === 'commit') {
        const ref = firestore.doc(path + '/liveEvents/' + input.resetId);
        requireEvidence(!readDoc(await tx.get(ref), ref.path, true).data, 'aborted');
      }
      const mutable = [];
      for (const book of ['events', 'aggregatedStats', 'privatePlayerStats']) {
        mutable.push(...(await scan(tx, firestore, path + '/' + book, documentId, 450 - mutable.length)).rows);
      }
      const history = await scan(tx, firestore, path + '/liveEvents', documentId, 450, false, exactMarker);
      const candidates = verifying ? [verifiedMarker] : history.rows
        .filter((row) => row.data.type === 'reset' && parseDiscardId(row.id))
        .sort((a, b) => compareVersion(b.created, a.created));
      let proven, proof;
      for (const row of candidates) {
        proof = await readDiscardProof(tx, firestore, path, row);
        if (proof) { proven = row; break; }
      }
      const onExactReset = !!proven && compareVersion(game.version, proven.version) === 0 &&
        game.data.liveResetEventId === proven.id && exactStoredEqual(game.data.liveResetAt, proof.stamp);
      if (onExactReset && game.data.liveLineup?.onCourt.length) {
        state = resolveGame(game.data, grants[0].data, ids, catalog, game.readVersion, true);
      }
      if (verifying) requireEvidence(onExactReset && proof.uid === uid && !mutable.length &&
        history.rows.every((row) => strictlyBeforeReset(row, proven)) &&
        exactStoredEqual(game.data, discardProjection(game.data, { ...proof, first: state.choices[0], serve: state.serve }).expected) &&
        proof.first === state.choices[0], 'aborted');
      const { activity, priorEpoch } = resolveHistory(game.data, state,
        verifiedMarker ? [...history.rows, verifiedMarker] : history.rows, mutable, history.readVersion, proven);
      if (verifying) requireEvidence(!activity && priorEpoch === 'id:' + input.resetId, 'aborted');
      const bindRow = (row) => [row.path, row.version];
      const rowVersions = [...mutable, ...history.rows].map(bindRow)
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      evidence = { uid, grant, path, gameVersion: game.version, rowVersions,
        catalog: catalog.map(bindRow), state, priorEpoch, activity, game: game.data, mutable };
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
    if (enabled !== true) {
      throw new HttpsError('unavailable', messages.unavailable);
    }
    try {
      requireEvidence(plain(data) && ['preview', 'commit', 'verify'].includes(data.mode) &&
        validId(data.teamId) && validId(data.gameId) && !/^(shared_|sharedh_|shared::)/.test(data.gameId), 'invalid-argument');
      const changing = data.mode !== 'preview';
      const keys = ['mode', 'teamId', 'gameId'];
      if (changing) keys.push('resetId', 'revision', 'priorEpoch', 'homeScore', 'awayScore');
      const parsed = changing && parseDiscardId(data.resetId);
      requireEvidence(Object.keys(data).length === keys.length && keys.every((key) => Object.hasOwn(data, key)) &&
        (!changing || (parsed && typeof data.revision === 'string' && data.revision.length === 64 &&
          /^[0-9a-f]+$/.test(data.revision) && validEpoch(data.priorEpoch) &&
          [data.homeScore, data.awayScore].every((v) => Number.isSafeInteger(v) && v >= 0))), 'invalid-argument');
      const auth = context?.auth;
      const commit = data.mode === 'commit';
      const verify = data.mode === 'verify';
      const { evidence, grantRefs, readGrants } = await firestore.runTransaction(async (tx) => {
        let read;
        try {
          read = await readAttempt(tx, auth, data.teamId, data.gameId, data);
        } catch (error) {
          if (changing && error instanceof PreviewError && error.code === 'failed-precondition') {
            throw new PreviewError('aborted');
          }
          throw error;
        }
        const e = read.evidence;
        const binding = verify ? { ...e, priorEpoch: data.priorEpoch,
          state: { ...e.state, homeScore: data.homeScore, awayScore: data.awayScore } } : e;
        if (changing) requireEvidence((verify || e.activity) &&
          sameTuple(data, bindConfirmation(binding, parsed.nonce, verify ? data.revision : undefined)), 'aborted');
        if (commit) {
          const proof = { ...parsed, path: e.path, resetId: data.resetId, uid: e.uid, first: e.state.choices[0],
            serve: e.state.serve, stamp: FieldValue.serverTimestamp() };
          const { fields, remove } = discardProjection(e.game, proof);
          for (const key of remove) if (Object.hasOwn(e.game, key)) fields[key] = FieldValue.delete();
          for (const row of e.mutable) tx.delete(firestore.doc(row.path));
          tx.update(firestore.doc(e.path), fields);
          tx.create(firestore.doc(e.path + '/liveEvents/' + proof.resetId), discardMarker(proof));
          tx.create(firestore.doc('trackingDiscardReceipts/' + proof.resetId), discardReceipt(proof));
        }
        return read;
      });
      if (commit) return { result: 'submitted' };
      let fresh;
      let address;
      try {
        fresh = readGrants(await firestore.getAll(...grantRefs));
      } finally {
        address = await liveIdentity(auth);
      }
      requireEvidence(JSON.stringify(fresh.map((doc) => doc.version)) === JSON.stringify(evidence.grant.slice(2)), 'aborted');
      grantFor(evidence.uid, address, fresh);
      if (verify) return { result: 'verified' };
      return evidence.activity ? { result: 'ready', ...bindConfirmation(evidence, nonce()) } : { result: 'empty' };
    } catch (error) {
      const code = error instanceof PreviewError && Object.hasOwn(messages, error.code) ? error.code :
        [6, 10, 'already-exists', 'aborted'].includes(error?.code) ? 'aborted' :
        [8, 'resource-exhausted'].includes(error?.code) ? 'resource-exhausted' : 'internal';
      throw new HttpsError(code, messages[code]);
    }
  };
}

module.exports = { createDiscardTrackingAttempt, createTrackingAttemptReader, bindConfirmation };
