'use strict';

const { isPracticeAnchorId, validatePracticeListEnvelope } = require('./parent-practice-time-page.cjs');
const { readPracticePage, validateClassicPracticeList, CLASSIC_PROJECTION } = require('./parent-practice-pages.cjs');
const { projectParentPracticeSession, projectClassicPracticeSession } = require('./parent-practice-session-projection-core.cjs');

const { isTeamActive } = require('./family-share-core.cjs');

class InvalidPracticeRequest extends Error {}

function isPlainMap(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function isRequestId(value, max = Infinity) {
  return isPracticeAnchorId(value) && value.length <= max &&
    value.trim() === value && !/\p{Cc}/u.test(value);
}

// Only the request, cursor, and Timestamp tuples can be maps. Preserve absent
// fields and never consult request-owned objects once an async read starts.
function captureMap(input, depth = 0) {
  if (!isPlainMap(input)) throw new InvalidPracticeRequest();
  const keys = Reflect.ownKeys(input);
  if (keys.length > 6) throw new InvalidPracticeRequest();
  const captured = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (typeof key !== 'string' || !descriptor || !Object.hasOwn(descriptor, 'value')) {
      throw new InvalidPracticeRequest();
    }
    const { value } = descriptor;
    if (value !== null && typeof value === 'object') {
      if (!((depth === 0 && key === 'cursor') || (depth === 1 && (key === 'upper' || key === 'after')))) {
        throw new InvalidPracticeRequest();
      }
      captured[key] = captureMap(value, depth + 1);
    } else {
      if (typeof value === 'function') throw new InvalidPracticeRequest();
      captured[key] = value;
    }
  }
  return captured;
}

function hasTeamIndex(profile, teamId) {
  return isPlainMap(profile) && Object.hasOwn(profile, 'parentTeamIds') &&
    Array.isArray(profile.parentTeamIds) && profile.parentTeamIds.includes(teamId);
}

function hasParentAccess(profile, teamId) {
  if (!hasTeamIndex(profile, teamId)) return false;
  if (!Object.hasOwn(profile, 'parentOf')) return true;
  if (!Array.isArray(profile.parentOf)) return false;
  const links = profile.parentOf.filter(link => link?.teamId === teamId);
  return links.length > 0 && links.every(link => isPlainMap(link) && Object.hasOwn(link, 'teamId') &&
    Object.hasOwn(link, 'playerId') && isRequestId(link.playerId));
}

// A legacy alias is never sufficient on its own. Canonical IDs take
// precedence even when malformed; do not recover via a shadowed alias.
function indexedPlayers(profile, teamId, requireAlias) {
  if (teamId.includes(':') || !hasTeamIndex(profile, teamId) ||
      !Array.isArray(profile.parentOf) || !Array.isArray(profile.parentPlayerKeys)) return [];
  const keys = new Set(profile.parentPlayerKeys);
  const ids = new Set();
  let alias = false;
  for (const link of profile.parentOf) {
    if (link?.teamId !== teamId) continue;
    if (!isPlainMap(link) || !Object.hasOwn(link, 'teamId')) return [];
    const canonical = Object.hasOwn(link, 'playerId');
    const field = canonical ? 'playerId' : 'childId';
    const id = link[field];
    if (!Object.hasOwn(link, field) || !isRequestId(id) || id.includes(':')) return [];
    alias ||= !canonical;
    if (keys.has(teamId + '::' + id)) ids.add(id);
  }
  return requireAlias && !alias ? [] : [...ids];
}

const positiveContactUidFields = ['userId', 'uid', 'parentUserId', 'accountUserId'];
// Match the roster reader and removal writer for the subject of a revocation.
// The practice-only legacy parentUserId is a fallback, not a roster override.
const rosterContactUidFields = ['userId', 'uid', 'authUid', 'accountUserId', 'memberUserId'];
const fallbackContactUidFields = ['parentUserId', 'guardianUserId'];
const contactUidFields = [...rosterContactUidFields, ...fallbackContactUidFields];

function readContactIdentity(contact) {
  const first = fields => fields.map(field => contact[field]).find(Boolean);
  const trim = value => typeof value === 'string' ? value.trim() : value;
  return {
    revocationSubject: trim(first(rosterContactUidFields)) || trim(first(fallbackContactUidFields)),
    positiveUid: first(positiveContactUidFields),
    suppliedIds: contactUidFields.map(field => contact[field]).filter(Boolean)
  };
}

const verificationFields = [
  'parentTeamIds', 'parentOf', 'parentPlayerKeys', 'active', 'archived', 'status',
  'parentUserId', 'guardianUserId', 'parents'
];
const verificationBatchSize = 10;

function confirmsParent(player, privateProfile, uid) {
  if (!player || player.active === false || player.archived === true ||
      (player.status != null && player.status !== '' && player.status !== 'active')) return false;
  let confirmed = player.parentUserId === uid || player.guardianUserId === uid;
  for (const source of [player, privateProfile]) {
    if (!Array.isArray(source?.parents)) continue;
    for (const contact of source.parents) {
      if (!isPlainMap(contact)) continue;
      const { revocationSubject, positiveUid, suppliedIds } = readContactIdentity(contact);
      const status = typeof contact.status === 'string' ? contact.status.trim().toLowerCase() : '';
      const revoked = status === 'removed' || status === 'revoked' ||
        contact.revoked === true || contact.removedAt != null || contact.revokedAt != null;
      if (revoked) {
        if (revocationSubject === uid) return false;
        continue;
      }
      if (positiveUid === uid && suppliedIds.every(id => id === uid) &&
          (!Object.hasOwn(contact, 'status') || contact.status === 'active' || contact.status === 'accepted')) {
        confirmed = true;
      }
    }
  }
  return confirmed;
}

function snapshotData(snapshot) {
  if (snapshot?.exists === false) return null;
  if (snapshot?.exists !== true) throw new Error('Invalid verification snapshot');
  const data = snapshot.data();
  if (!isPlainMap(data)) throw new Error('Invalid verification document');
  return data;
}

async function verifyIndexedParent(firestore, profileRef, teamId, uid, ids, pinned) {
  const teamRef = firestore.doc('teams/' + teamId);
  const refsById = new Map(ids.map(id => {
    const path = teamRef.path + '/players/' + id;
    return [id, [firestore.doc(path), firestore.doc(path + '/private/profile')]];
  }));
  return firestore.runTransaction(async tx => {
    const reads = new Map();
    async function readBatch(batch) {
      const refs = [profileRef, teamRef, ...batch.flatMap(id => refsById.get(id))];
      const snapshots = await tx.getAll(...refs, { fieldMask: verificationFields });
      const expected = new Set(refs.map(ref => ref.path));
      if (!Array.isArray(snapshots) || snapshots.length !== expected.size) {
        throw new Error('Incomplete verification snapshot');
      }
      for (const snapshot of snapshots) {
        const path = snapshot?.ref?.path;
        if (!expected.delete(path)) throw new Error('Unexpected verification document');
        reads.set(path, snapshotData(snapshot));
      }
    }
    await readBatch(ids.slice(0, verificationBatchSize));
    const team = reads.get(teamRef.path);
    if (!team || !isTeamActive(team)) return null;
    // Use the live profile for membership and order; the preliminary read
    // only bounded the exact roster references that we can inspect.
    const current = indexedPlayers(reads.get(profileRef.path), teamId, !pinned)
      .filter(id => refsById.has(id));
    for (const [index, id] of current.entries()) {
      const [player, privateProfile] = refsById.get(id);
      if (!reads.has(player.path)) {
        await readBatch(current.slice(index).filter(key => !reads.has(refsById.get(key)[0].path))
          .slice(0, verificationBatchSize));
      }
      if (confirmsParent(reads.get(player.path), reads.get(privateProfile.path), uid)) return id;
    }
    return null;
  }, { readOnly: true });
}

function createListParentPracticeSessionsHandler({ firestore, FirestoreTimestamp, documentId, HttpsError }) {
  const readers = { firestore, FirestoreTimestamp, documentId, HttpsError: InvalidPracticeRequest };
  const unavailable = () => new HttpsError('unavailable', 'Practices are unavailable.');
  const invalid = () => new HttpsError('invalid-argument', 'Invalid practice request.');

  return async (data, context) => {
    const uid = context?.auth?.uid;
    const provider = context?.auth?.token?.firebase?.sign_in_provider;
    if (!isRequestId(uid) || typeof provider !== 'string' || !provider ||
        provider.trim() !== provider || provider === 'anonymous') {
      throw new HttpsError('unauthenticated', 'Sign in to continue.');
    }

    let request, exact, order, classic = false;
    try {
      request = captureMap(data);
      exact = Object.hasOwn(request, 'eventId');
      if (Object.hasOwn(request, 'projection')) {
        if (request.projection !== CLASSIC_PROJECTION) throw new InvalidPracticeRequest();
        classic = true;
        if (exact) delete request.projection;
      }
      if (exact) {
        if (!Object.keys(request).every(key => ['teamId', 'eventId', 'limit'].includes(key)) ||
            !isRequestId(request.teamId, 128) || !isRequestId(request.eventId, 256) ||
            (Object.hasOwn(request, 'limit') && request.limit !== 1)) throw new InvalidPracticeRequest();
      } else {
        if (Object.hasOwn(request, 'order')) {
          order = request.order;
          if (order !== 'stored-v1') throw new InvalidPracticeRequest();
          delete request.order;
        }
        if (classic) validateClassicPracticeList(InvalidPracticeRequest, request, order);
        else validatePracticeListEnvelope(InvalidPracticeRequest, request);
      }
    } catch (error) {
      throw error instanceof InvalidPracticeRequest ? invalid() : unavailable();
    }

    const { teamId } = request;
    async function requireParent(pinned = null) {
      try {
        const ref = firestore.doc('users/' + uid);
        const snapshot = await ref.get();
        const profile = snapshot.exists ? snapshot.data() : null;
        if (!pinned && hasParentAccess(profile, teamId)) return null;
        const ids = indexedPlayers(profile, teamId, !pinned).filter(id => !pinned || id === pinned);
        if (ids.length) {
          const verified = await verifyIndexedParent(firestore, ref, teamId, uid, ids, pinned);
          if (verified) return verified;
        }
      } catch {
        throw unavailable();
      }
      throw new HttpsError('permission-denied', 'Parent access required.');
    }

    const pinned = await requireParent();
    let response;
    try {
      let page;
      if (exact) {
        const { docs } = await firestore.collection('teams/' + teamId + '/practiceSessions')
          .where('eventId', '==', request.eventId).limit(1).get();
        page = { docs, limit: 1, nextCursor: null };
      } else {
        page = await readPracticePage(readers, request, order);
      }
      response = { teamId, items: page.docs.map(classic ? projectClassicPracticeSession : projectParentPracticeSession), limit: page.limit,
        nextCursor: page.nextCursor };
      if (classic) response.projection = CLASSIC_PROJECTION;
    } catch (error) {
      throw error instanceof InvalidPracticeRequest ? invalid() : unavailable();
    }
    await requireParent(pinned);
    return response;
  };
}

module.exports = { createListParentPracticeSessionsHandler };
