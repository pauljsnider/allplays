'use strict';

const {
  createFirestoreFixedWindowRateLimitReservation,
  createFirestoreFixedWindowRateLimiter
} = require('./rate-limit.cjs');

const FRIEND_REQUEST_RATE_LIMIT_COLLECTION = 'friendRequestRateLimits';
const FRIEND_REQUEST_REQUESTER_WINDOW_MS = 60 * 60 * 1000;
const FRIEND_REQUEST_REQUESTER_MAX_REQUESTS = 20;
const FRIEND_REQUEST_RECIPIENT_WINDOW_MS = 60 * 60 * 1000;
const FRIEND_REQUEST_RECIPIENT_MAX_REQUESTS = 30;
const MAX_SHARED_TEAM_NAME_LOOKUPS = 10;
const SAFE_UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const GENERIC_FRIEND_REQUEST_ERROR = 'Unable to send friend request right now.';

function compactString(value, maxLength = 128) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function normalizeSafeUid(value) {
  const normalized = compactString(value, 128);
  return normalized && SAFE_UID_PATTERN.test(normalized) ? normalized : '';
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
  const teamIds = new Set();
  const addId = (raw) => {
    const id = compactString(raw, 128);
    if (id && SAFE_UID_PATTERN.test(id)) teamIds.add(id);
  };

  if (Array.isArray(publicProfileData?.discoveryTeamIds)) {
    for (const id of publicProfileData.discoveryTeamIds) addId(id);
  }
  if (Array.isArray(userData?.parentTeamIds)) {
    for (const id of userData.parentTeamIds) addId(id);
  }
  if (Array.isArray(userData?.coachOf)) {
    for (const id of userData.coachOf) addId(id);
  }
  if (Array.isArray(userData?.parentOf)) {
    for (const entry of userData.parentOf) {
      if (entry && typeof entry === 'object') addId(entry.teamId);
    }
  }
  if (Array.isArray(userData?.parentPlayerKeys)) {
    for (const key of userData.parentPlayerKeys) {
      if (typeof key !== 'string') continue;
      const [teamId] = key.split('::');
      addId(teamId);
    }
  }

  return [...teamIds].sort();
}

function createSendFriendRequestHandler({
  firestore,
  HttpsError,
  assertEmailVerified,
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

    const requesterUserRef = firestore.doc(`users/${requesterId}`);
    const requesterProfileRef = firestore.doc(`publicUserProfiles/${requesterId}`);
    const recipientUserRef = firestore.doc(`users/${recipientId}`);
    const recipientProfileRef = firestore.doc(`publicUserProfiles/${recipientId}`);
    const friendshipRef = firestore.doc(`friendships/${friendshipId}`);
    const recipientReservation = prepareRecipientSlot(`recipient:${recipientId}`, nowMs);

    let responsePayload = null;
    await firestore.runTransaction(async (transaction) => {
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
      const recipientTeamSet = new Set(extractServerTeamIds(recipientUserData, recipientProfileData));
      const sharedTeamIds = requesterTeams.filter((teamId) => recipientTeamSet.has(teamId));
      if (sharedTeamIds.length === 0) {
        throw genericFailure();
      }

      const existing = friendshipSnap?.exists ? friendshipSnap.data() || {} : null;
      const existingStatus = compactString(existing?.status, 32).toLowerCase();
      if (existingStatus === 'blocked') {
        throw genericFailure();
      }
      if (existingStatus === 'accepted') {
        responsePayload = {
          friendshipId,
          status: 'accepted',
          sharedTeamIds: Array.isArray(existing.sharedTeamIds) ? existing.sharedTeamIds : sharedTeamIds,
          sharedTeamNames: Array.isArray(existing.sharedTeamNames) ? existing.sharedTeamNames : []
        };
        return;
      }
      if (existingStatus === 'pending') {
        responsePayload = {
          friendshipId,
          status: 'pending',
          sharedTeamIds: Array.isArray(existing.sharedTeamIds) ? existing.sharedTeamIds : sharedTeamIds,
          sharedTeamNames: Array.isArray(existing.sharedTeamNames) ? existing.sharedTeamNames : []
        };
        return;
      }

      const recipientLimitDecision = recipientReservation.evaluate(recipientLimitSnap);
      if (!recipientLimitDecision.allowed) {
        throw genericFailure();
      }

      const boundedTeamIds = sharedTeamIds.slice(0, MAX_SHARED_TEAM_NAME_LOOKUPS);
      const teamSnaps = await Promise.all(
        boundedTeamIds.map((teamId) => transaction.get(firestore.doc(`teams/${teamId}`)))
      );
      const sharedTeamNames = [];
      for (const teamSnap of teamSnaps) {
        const teamName = teamSnap?.exists ? compactString(teamSnap.data()?.name, 120) : '';
        if (teamName && !sharedTeamNames.includes(teamName)) {
          sharedTeamNames.push(teamName);
        }
      }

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

      responsePayload = {
        friendshipId,
        status: 'pending',
        sharedTeamIds,
        sharedTeamNames
      };
    });

    return responsePayload;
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
