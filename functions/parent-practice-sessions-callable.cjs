'use strict';

const { isPracticeAnchorId, validatePracticeListEnvelope } = require('./parent-practice-time-page.cjs');
const { readPracticePage } = require('./parent-practice-pages.cjs');
const { projectParentPracticeSession } = require('./parent-practice-session-projection-core.cjs');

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

function hasParentAccess(snapshot, teamId) {
  if (!snapshot.exists) return false;
  const profile = snapshot.data();
  if (!isPlainMap(profile) || !Object.hasOwn(profile, 'parentTeamIds') ||
      !Array.isArray(profile.parentTeamIds) || !profile.parentTeamIds.includes(teamId)) return false;
  if (!Object.hasOwn(profile, 'parentOf')) return true;
  if (!Array.isArray(profile.parentOf)) return false;
  const links = profile.parentOf.filter(link => link?.teamId === teamId);
  return links.length > 0 && links.every(link => isPlainMap(link) && Object.hasOwn(link, 'teamId') &&
    Object.hasOwn(link, 'playerId') && isRequestId(link.playerId));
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

    let request, exact, order;
    try {
      request = captureMap(data);
      exact = Object.hasOwn(request, 'eventId');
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
        validatePracticeListEnvelope(InvalidPracticeRequest, request);
      }
    } catch (error) {
      throw error instanceof InvalidPracticeRequest ? invalid() : unavailable();
    }

    const { teamId } = request;
    const getProfile = async () => {
      try {
        return await firestore.doc('users/' + uid).get();
      } catch {
        throw unavailable();
      }
    };
    function requireParent(snapshot) {
      let allowed;
      try {
        allowed = hasParentAccess(snapshot, teamId);
      } catch {
        throw unavailable();
      }
      if (!allowed) throw new HttpsError('permission-denied', 'Parent access required.');
    }

    requireParent(await getProfile());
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
      response = { teamId, items: page.docs.map(projectParentPracticeSession), limit: page.limit,
        nextCursor: page.nextCursor };
    } catch (error) {
      throw error instanceof InvalidPracticeRequest ? invalid() : unavailable();
    }
    requireParent(await getProfile());
    return response;
  };
}

module.exports = { createListParentPracticeSessionsHandler };
