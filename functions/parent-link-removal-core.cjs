'use strict';

const { hasTeamAdminAccess } = require('./team-admin-access-core.cjs');

function createError(HttpsError, code, message) {
  if (typeof HttpsError === 'function') {
    return new HttpsError(code, message);
  }
  const err = new Error(message);
  err.code = code;
  return err;
}

function compactString(value) {
  return value == null ? '' : String(value).trim();
}

function normalizeDocId(value, fieldName, HttpsError) {
  const normalized = compactString(value);
  if (!normalized || normalized.length > 128 || normalized.includes('/')) {
    throw createError(HttpsError, 'invalid-argument', `A valid ${fieldName} is required.`);
  }
  return normalized;
}

function uniqueStrings(values = []) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map(compactString)
    .filter(Boolean))];
}

function extractTeamIdFromParentPlayerKey(key) {
  const normalized = compactString(key);
  if (!normalized) return '';
  if (normalized.includes('::')) {
    return compactString(normalized.split('::')[0]);
  }
  if (normalized.includes('__')) {
    return compactString(normalized.split('__')[0]);
  }
  return '';
}

function matchesParentContactUserId(entry, parentUserId) {
  if (!entry || typeof entry !== 'object') return false;
  return compactString(entry.userId) === parentUserId || compactString(entry.uid) === parentUserId;
}

function buildUpdatedUserParentGrants(userData = {}, teamId, playerId) {
  const targetCanonicalKey = `${teamId}::${playerId}`;
  const targetLegacyKey = `${teamId}__${playerId}`;

  const currentParentOf = Array.isArray(userData.parentOf) ? userData.parentOf : [];
  const currentParentPlayerKeys = uniqueStrings(userData.parentPlayerKeys);
  const currentParentTeamIds = uniqueStrings(userData.parentTeamIds);

  const updatedParentOf = currentParentOf.filter((link) => !(
    compactString(link?.teamId) === teamId && compactString(link?.playerId) === playerId
  ));

  const keysFromParentOf = updatedParentOf
    .map((link) => {
      const linkTeamId = compactString(link?.teamId);
      const linkPlayerId = compactString(link?.playerId);
      return linkTeamId && linkPlayerId ? `${linkTeamId}::${linkPlayerId}` : '';
    })
    .filter(Boolean);

  const preservedKeys = currentParentPlayerKeys.filter(
    (key) => key !== targetCanonicalKey && key !== targetLegacyKey
  );

  const updatedParentPlayerKeys = uniqueStrings([...keysFromParentOf, ...preservedKeys]);
  const updatedParentTeamIds = uniqueStrings([
    ...updatedParentOf.map((link) => link?.teamId),
    ...updatedParentPlayerKeys.map(extractTeamIdFromParentPlayerKey)
  ]);

  const changed =
    updatedParentOf.length !== currentParentOf.length ||
    updatedParentPlayerKeys.length !== currentParentPlayerKeys.length ||
    updatedParentPlayerKeys.some((key, idx) => currentParentPlayerKeys[idx] !== key) ||
    updatedParentTeamIds.length !== currentParentTeamIds.length ||
    updatedParentTeamIds.some((id, idx) => currentParentTeamIds[idx] !== id);

  return {
    parentOf: updatedParentOf,
    parentTeamIds: updatedParentTeamIds,
    parentPlayerKeys: updatedParentPlayerKeys,
    changed
  };
}

function createRemoveParentFromPlayerHandler({
  firestore,
  HttpsError,
  nowProvider = () => new Date(),
  syncPublicUserProfile = null
}) {
  return async (data = {}, context = {}) => {
    const callerUid = compactString(context?.auth?.uid);
    if (!callerUid) {
      throw createError(HttpsError, 'unauthenticated', 'Authentication is required.');
    }

    const teamId = normalizeDocId(data?.teamId, 'teamId', HttpsError);
    const playerId = normalizeDocId(data?.playerId, 'playerId', HttpsError);
    const parentUserId = normalizeDocId(data?.parentUserId, 'parentUserId', HttpsError);
    const callerEmail = compactString(context?.auth?.token?.email).toLowerCase();

    const teamRef = firestore.doc(`teams/${teamId}`);
    const callerRef = firestore.doc(`users/${callerUid}`);
    const playerRef = firestore.doc(`teams/${teamId}/players/${playerId}`);
    const privateProfileRef = firestore.doc(`teams/${teamId}/players/${playerId}/private/profile`);
    const targetUserRef = firestore.doc(`users/${parentUserId}`);

    const outcome = await firestore.runTransaction(async (tx) => {
      const [teamSnap, callerSnap, playerSnap, privateProfileSnap, targetUserSnap] = await Promise.all([
        tx.get(teamRef),
        tx.get(callerRef),
        tx.get(playerRef),
        tx.get(privateProfileRef),
        tx.get(targetUserRef)
      ]);

      if (!teamSnap?.exists) {
        throw createError(HttpsError, 'not-found', 'Team not found.');
      }

      const teamData = teamSnap.data() || {};
      const callerData = callerSnap?.exists ? (callerSnap.data() || {}) : {};
      if (!hasTeamAdminAccess({ team: teamData, user: callerData, uid: callerUid, email: callerEmail })) {
        throw createError(
          HttpsError,
          'permission-denied',
          'Only team owners and admins can remove parent connections.'
        );
      }

      const now = nowProvider();
      let privateProfileChanged = false;
      let legacyPlayerChanged = false;
      let targetUserChanged = false;

      if (privateProfileSnap?.exists) {
        const privateData = privateProfileSnap.data() || {};
        const currentParents = Array.isArray(privateData.parents) ? privateData.parents : [];
        const updatedParents = currentParents.filter((entry) => !matchesParentContactUserId(entry, parentUserId));
        if (updatedParents.length !== currentParents.length) {
          privateProfileChanged = true;
          tx.update(privateProfileRef, {
            parents: updatedParents,
            updatedAt: now
          });
        }
      }

      if (playerSnap?.exists) {
        const playerData = playerSnap.data() || {};
        if (Array.isArray(playerData.parents)) {
          const updatedLegacyParents = playerData.parents.filter(
            (entry) => !matchesParentContactUserId(entry, parentUserId)
          );
          if (updatedLegacyParents.length !== playerData.parents.length) {
            legacyPlayerChanged = true;
            tx.update(playerRef, {
              parents: updatedLegacyParents,
              updatedAt: now
            });
          }
        }
      }

      let updatedGrants = null;
      if (targetUserSnap?.exists) {
        const targetUserData = targetUserSnap.data() || {};
        updatedGrants = buildUpdatedUserParentGrants(targetUserData, teamId, playerId);
        if (updatedGrants.changed) {
          targetUserChanged = true;
          tx.update(targetUserRef, {
            parentOf: updatedGrants.parentOf,
            parentTeamIds: updatedGrants.parentTeamIds,
            parentPlayerKeys: updatedGrants.parentPlayerKeys,
            updatedAt: now
          });
        }
      }

      const removed = privateProfileChanged || legacyPlayerChanged || targetUserChanged;
      return {
        ok: true,
        removed,
        alreadyRemoved: !removed,
        teamId,
        playerId,
        parentUserId,
        parentTeamIds: updatedGrants ? updatedGrants.parentTeamIds : [],
        parentPlayerKeys: updatedGrants ? updatedGrants.parentPlayerKeys : []
      };
    });

    if (outcome.removed && typeof syncPublicUserProfile === 'function') {
      try {
        await syncPublicUserProfile(parentUserId);
      } catch {
        // Public profile projection refresh is best-effort after authoritative revocation commits.
      }
    }

    return outcome;
  };
}

module.exports = {
  buildUpdatedUserParentGrants,
  createRemoveParentFromPlayerHandler
};
