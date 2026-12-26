'use strict';

const {
  createFirestoreFixedWindowRateLimitReservation,
  createFirestoreFixedWindowRateLimiter
} = require('./rate-limit.cjs');

const { isValidPublicProfileTeamId } = require('./public-user-profile-projection-core.cjs');
const { hasCurrentTeamAccess, getParentTeamIds } = require('./friend-message-access-core.cjs');

const FRIEND_REQUEST_RATE_LIMIT_COLLECTION = 'friendRequestRateLimits';
const FRIEND_REQUEST_REQUESTER_WINDOW_MS = 60 * 60 * 1000;
const FRIEND_REQUEST_REQUESTER_MAX_REQUESTS = 20;
const FRIEND_REQUEST_RECIPIENT_WINDOW_MS = 60 * 60 * 1000;
const FRIEND_REQUEST_RECIPIENT_MAX_REQUESTS = 30;
const MAX_SHARED_TEAM_LOOKUPS = 10;
const SAFE_UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const GENERIC_FRIEND_REQUEST_ERROR = 'Unable to send friend request right now.';

function compactString(value, maxLength = 128) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function normalizeSafeUid(value) {
  return typeof value === 'string' && SAFE_UID_PATTERN.test(value) && !/^__.*__$/.test(value) ? value : '';
}

function buildCanonicalFriendshipId(firstUid, secondUid) {
  const a = normalizeSafeUid(firstUid);
  const b = normalizeSafeUid(secondUid);
  if (!a || !b || a === b) return '';
  return [a, b].sort().join('__');
}

function isDeletedAccountRecord(userData) {
  if (!userData || typeof userData !== 'object') return false;
  if (userData.deleted === true || userData.accountDeleted === true || userData.disabled === true) {
    return true;
  }
  const status = compactString(userData.status, 32).toLowerCase();
  return status === 'deleted' || status === 'disabled' || status === 'deactivated';
}

function extractServerTeamIds(userData = {}, publicProfileData = {}) {
  const discoveryIds = Array.isArray(publicProfileData?.discoveryTeamIds)
    ? publicProfileData.discoveryTeamIds : [];
  const staffHints = Array.isArray(userData?.coachOf) ? userData.coachOf : [];
  return [...new Set([...getParentTeamIds(userData), ...staffHints, ...discoveryIds]
    .filter((id) => typeof id === 'string' && id === id.trim() && isValidPublicProfileTeamId(id)))].sort();
}

function isEligibleIdentity(identity) {
  return identity && identity.userMissing !== true &&
    identity.userDisabled !== true && identity.emailVerified === true;
}

function isActiveTeam(team) {
  return team && team.active !== false && team.archived !== true &&
    !['archived', 'inactive', 'disabled', 'deleted'].includes(compactString(team.status, 32).toLowerCase());
}

function isExpectedPair(ids, requesterId, recipientId) {
  return Array.isArray(ids) && ids.length === 2 &&
    ids.includes(requesterId) && ids.includes(recipientId);
}

function createSendFriendRequestHandler({
  firestore,
  HttpsError,
  assertEmailVerified,
  loadPublicUserProfileAuthIdentity,
  Timestamp,
  nowMsFn = () => Date.now(),
  rateLimitCollection = FRIEND_REQUEST_RATE_LIMIT_COLLECTION,
  requesterWindowMs = FRIEND_REQUEST_REQUESTER_WINDOW_MS,
  requesterMaxRequests = FRIEND_REQUEST_REQUESTER_MAX_REQUESTS,
  recipientWindowMs = FRIEND_REQUEST_RECIPIENT_WINDOW_MS,
  recipientMaxRequests = FRIEND_REQUEST_RECIPIENT_MAX_REQUESTS
}) {
  const reserveRequesterSlot = createFirestoreFixedWindowRateLimiter({
    firestore,
    collectionName: rateLimitCollection,
    windowMs: requesterWindowMs,
    maxRequests: requesterMaxRequests
  });
  const prepareRecipientSlot = createFirestoreFixedWindowRateLimitReservation({
    firestore,
    collectionName: rateLimitCollection,
    windowMs: recipientWindowMs,
    maxRequests: recipientMaxRequests
  });

  function genericFailure() {
    return new HttpsError('failed-precondition', GENERIC_FRIEND_REQUEST_ERROR);
  }

  return async function handleSendFriendRequest(data, context) {
    const requesterId = normalizeSafeUid(context?.auth?.uid);
    if (!requesterId) {
      throw new HttpsError('unauthenticated', 'Sign in before sending a friend request.');
    }

    await assertEmailVerified(context, 'send-friend-request');

    const recipientId = normalizeSafeUid(data?.recipientId);
    const friendshipId = buildCanonicalFriendshipId(requesterId, recipientId);
    if (!recipientId || !friendshipId) {
      throw genericFailure();
    }

    const nowMs = nowMsFn();
    const requesterLimit = await reserveRequesterSlot(`requester:${requesterId}`, nowMs);
    if (!requesterLimit.allowed) {
      throw genericFailure();
    }

    let requesterIdentity;
    let recipientIdentity;
    try {
      [requesterIdentity, recipientIdentity] = await Promise.all([
        loadPublicUserProfileAuthIdentity(requesterId),
        loadPublicUserProfileAuthIdentity(recipientId)
      ]);
    } catch {
      throw genericFailure();
    }
    if (!isEligibleIdentity(requesterIdentity) || !isEligibleIdentity(recipientIdentity)) {
      throw genericFailure();
    }

    const requesterUserRef = firestore.doc(`users/${requesterId}`);
    const requesterProfileRef = firestore.doc(`publicUserProfiles/${requesterId}`);
    const recipientUserRef = firestore.doc(`users/${recipientId}`);
    const recipientProfileRef = firestore.doc(`publicUserProfiles/${recipientId}`);
    const friendshipRef = firestore.doc(`friendships/${friendshipId}`);
    const recipientReservation = prepareRecipientSlot(`recipient:${recipientId}`, nowMs);

    return firestore.runTransaction(async (transaction) => {
      const [
        requesterUserSnap,
        requesterProfileSnap,
        recipientUserSnap,
        recipientProfileSnap,
        friendshipSnap,
        recipientLimitSnap
      ] = await Promise.all([
        transaction.get(requesterUserRef),
        transaction.get(requesterProfileRef),
        transaction.get(recipientUserRef),
        transaction.get(recipientProfileRef),
        transaction.get(friendshipRef),
        transaction.get(recipientReservation.ref)
      ]);

      const requesterUserData = requesterUserSnap?.exists ? requesterUserSnap.data() || {} : null;
      const requesterProfileData = requesterProfileSnap?.exists ? requesterProfileSnap.data() || {} : {};
      const recipientUserData = recipientUserSnap?.exists ? recipientUserSnap.data() || {} : null;
      const recipientProfileData = recipientProfileSnap?.exists ? recipientProfileSnap.data() || {} : {};

      if (
        !requesterUserData ||
        !recipientUserData ||
        isDeletedAccountRecord(requesterUserData) ||
        isDeletedAccountRecord(recipientUserData)
      ) {
        throw genericFailure();
      }

      const requesterTeams = extractServerTeamIds(requesterUserData, requesterProfileData);
      const recipientTeams = new Set(extractServerTeamIds(recipientUserData, recipientProfileData));
      const candidates = requesterTeams.filter((teamId) => recipientTeams.has(teamId));
      if (candidates.length === 0 || candidates.length > MAX_SHARED_TEAM_LOOKUPS) {
        throw genericFailure();
      }

      const teamSnaps = await Promise.all(
        candidates.map((teamId) => transaction.get(firestore.doc(`teams/${teamId}`)))
      );
      const sharedTeamIds = [];
      const sharedTeamNames = [];
      for (let i = 0; i < candidates.length; i++) {
        const team = teamSnaps[i].exists ? teamSnaps[i].data() : null;
        if (!isActiveTeam(team)) continue;
        const scopedTeam = { ...team, id: candidates[i] };
        if (!hasCurrentTeamAccess({
          team: scopedTeam, user: requesterUserData, userId: requesterId,
          email: requesterIdentity.email, allowGlobalAdmin: false
        }) || !hasCurrentTeamAccess({
          team: scopedTeam, user: recipientUserData, userId: recipientId,
          email: recipientIdentity.email, allowGlobalAdmin: false
        })) continue;
        sharedTeamIds.push(scopedTeam.id);
        const name = compactString(team.name, 120);
        if (name && !sharedTeamNames.includes(name)) sharedTeamNames.push(name);
      }
      if (sharedTeamIds.length === 0) throw genericFailure();

      const existing = friendshipSnap.exists ? friendshipSnap.data() || {} : null;
      if (existing) {
        if (!isExpectedPair(existing.memberIds, requesterId, recipientId) ||
            !isExpectedPair([existing.requesterId, existing.recipientId], requesterId, recipientId) ||
            (Object.hasOwn(existing, 'blockedBy') &&
              (!Array.isArray(existing.blockedBy) || existing.blockedBy.length > 0))) {
          throw genericFailure();
        }
        if (existing.status === 'accepted') return { friendshipId, status: 'accepted' };
        if (existing.requesterId !== requesterId) throw genericFailure();
        if (existing.status === 'pending') return { friendshipId, status: 'pending' };
        if (existing.status !== 'declined' && existing.status !== 'removed') {
          throw genericFailure();
        }
      }

      const recipientLimitDecision = recipientReservation.evaluate(recipientLimitSnap);
      if (!recipientLimitDecision.allowed) throw genericFailure();

      const nowTimestamp = Timestamp?.fromMillis ? Timestamp.fromMillis(nowMs) : new Date(nowMs);
      recipientReservation.commit(transaction, recipientLimitDecision);
      transaction.set(friendshipRef, {
        requesterId,
        recipientId,
        memberIds: [requesterId, recipientId].sort(),
        status: 'pending',
        sharedTeamIds,
        sharedTeamNames,
        blockedBy: [],
        respondedAt: null,
        createdAt: existing?.createdAt || nowTimestamp,
        updatedAt: nowTimestamp
      });

      return { friendshipId, status: 'pending' };
    });
  };
}

module.exports = {
  FRIEND_REQUEST_RATE_LIMIT_COLLECTION,
  FRIEND_REQUEST_RECIPIENT_MAX_REQUESTS,
  FRIEND_REQUEST_RECIPIENT_WINDOW_MS,
  FRIEND_REQUEST_REQUESTER_MAX_REQUESTS,
  FRIEND_REQUEST_REQUESTER_WINDOW_MS,
  GENERIC_FRIEND_REQUEST_ERROR,
  buildCanonicalFriendshipId,
  createSendFriendRequestHandler,
  extractServerTeamIds,
  isDeletedAccountRecord
};
