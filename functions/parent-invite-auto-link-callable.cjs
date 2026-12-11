'use strict';

const { hasTeamAdminAccess } = require('./team-admin-access-core.cjs');
const {
  buildPublicUserProfileProjection
} = require('./public-user-profile-projection-core.cjs');
const {
  normalizeParentInviteEmail,
  appendUniqueParentLink,
  appendUniqueValue,
  buildAutoAcceptedParentLink
} = require('./parent-invite-auto-link-core.cjs');

function createAutoAcceptParentInviteHandler({
  firestore,
  Timestamp,
  HttpsError,
  normalizeFirestoreId,
  validateCode,
  getAuthUserByEmail = null,
  buildPublicProfilePayload = buildPublicUserProfileProjection
}) {
  function getCompletedAutoLink(data = {}) {
    const userId = String(data.usedBy || '').trim();
    if (
      data.type === 'parent_invite'
      && data.autoAccepted === true
      && data.used === true
      && String(data.status || '').trim().toLowerCase() === 'accepted'
      && userId
    ) {
      return { autoLinked: true, existingUser: true, userId };
    }
    return null;
  }

  async function resolveTargetUserRef(inviteEmail) {
    if (typeof getAuthUserByEmail === 'function') {
      let authUser = null;
      try {
        authUser = await getAuthUserByEmail(inviteEmail);
      } catch (error) {
        const code = String(error?.code || '').trim();
        if (code === 'auth/user-not-found' || code === 'user-not-found') {
          return { found: false, reason: 'no-existing-user' };
        }
        throw error;
      }
      if (!authUser?.uid) {
        return { found: false, reason: 'no-existing-user' };
      }
      if (authUser.disabled === true) {
        return { found: false, reason: 'user-disabled' };
      }
      return {
        found: true,
        userRef: firestore.doc(`users/${authUser.uid}`),
        authUser
      };
    }

    const userQuerySnap = await firestore.collection('users').where('email', '==', inviteEmail).limit(1).get();
    if (userQuerySnap.empty) {
      return { found: false, reason: 'no-existing-user' };
    }
    return {
      found: true,
      userRef: userQuerySnap.docs[0].ref,
      authUser: null
    };
  }

  return async function autoAcceptParentInviteForExistingUser(data, context = {}) {
    if (!context.auth?.uid) {
      throw new HttpsError('unauthenticated', 'Sign in before auto-linking a parent invite.');
    }

    const codeId = normalizeFirestoreId(data?.codeId, 'codeId');
    const codeRef = firestore.doc(`accessCodes/${codeId}`);
    const codeSnap = await codeRef.get();
    if (!codeSnap.exists) {
      throw new HttpsError('not-found', 'Parent invite could not be found.');
    }

    const codeData = codeSnap.data() || {};
    const inviteEmail = normalizeParentInviteEmail(codeData.email);
    if (!inviteEmail) {
      throw new HttpsError('failed-precondition', 'Parent invite has no email to auto-link.');
    }

    const teamId = normalizeFirestoreId(codeData.teamId, 'teamId');
    const playerId = normalizeFirestoreId(codeData.playerId, 'playerId');
    const [teamSnap, playerSnap, actorSnap, resolvedTarget] = await Promise.all([
      firestore.doc(`teams/${teamId}`).get(),
      firestore.doc(`teams/${teamId}/players/${playerId}`).get(),
      firestore.doc(`users/${context.auth.uid}`).get(),
      resolveTargetUserRef(inviteEmail)
    ]);

    if (!teamSnap.exists) {
      throw new HttpsError('not-found', 'Team not found.');
    }
    if (!playerSnap.exists) {
      throw new HttpsError('not-found', 'Player not found.');
    }
    const team = teamSnap.data() || {};
    const actor = actorSnap.exists ? actorSnap.data() || {} : {};
    const actorEmail = String(context.auth.token?.email || '').trim().toLowerCase();
    if (!hasTeamAdminAccess({ team, user: actor, uid: context.auth.uid, email: actorEmail })) {
      throw new HttpsError('permission-denied', 'Only team owners and admins can auto-link parent invites.');
    }

    const completedAutoLink = getCompletedAutoLink(codeData);
    if (completedAutoLink) return completedAutoLink;
    validateCode(codeData);
    if (!resolvedTarget.found) {
      return { autoLinked: false, existingUser: false, reason: resolvedTarget.reason || 'no-existing-user' };
    }

    const { userRef, authUser } = resolvedTarget;
    const now = Timestamp.now();

    const transactionResult = await firestore.runTransaction(async (transaction) => {
      const playerRef = firestore.doc(`teams/${teamId}/players/${playerId}`);
      const privateProfileRef = firestore.doc(`teams/${teamId}/players/${playerId}/private/profile`);
      const publicProfileRef = firestore.doc(`publicUserProfiles/${userRef.id}`);
      const [latestCodeSnap, latestPlayerSnap, latestUserSnap, privateProfileSnap] = await Promise.all([
        transaction.get(codeRef),
        transaction.get(playerRef),
        transaction.get(userRef),
        transaction.get(privateProfileRef)
      ]);

      if (!latestCodeSnap.exists) {
        throw new HttpsError('not-found', 'Parent invite could not be found.');
      }
      if (!latestPlayerSnap.exists) {
        throw new HttpsError('not-found', 'Player not found.');
      }
      if (!latestUserSnap.exists && !authUser) {
        throw new HttpsError('not-found', 'Existing parent user not found.');
      }

      const latestCodeData = latestCodeSnap.data() || {};
      const completedTransactionAutoLink = getCompletedAutoLink(latestCodeData);
      if (completedTransactionAutoLink) return completedTransactionAutoLink;
      validateCode(latestCodeData);
      if (normalizeParentInviteEmail(latestCodeData.email) !== inviteEmail) {
        throw new HttpsError('failed-precondition', 'Parent invite email changed before auto-linking.');
      }

      const latestUserData = latestUserSnap.exists ? latestUserSnap.data() || {} : {};
      const effectiveUserEmail = normalizeParentInviteEmail(latestUserData.email || authUser?.email);
      if (effectiveUserEmail !== inviteEmail) {
        throw new HttpsError('failed-precondition', 'Existing parent email does not match the invite.');
      }

      const player = latestPlayerSnap.data() || {};
      const parentLink = buildAutoAcceptedParentLink({ codeData: latestCodeData, team, player });
      const playerKey = `${teamId}::${playerId}`;
      const nextUserData = {
        ...latestUserData,
        email: latestUserData.email || inviteEmail,
        parentOf: appendUniqueParentLink(latestUserData.parentOf, parentLink),
        parentTeamIds: appendUniqueValue(latestUserData.parentTeamIds, teamId),
        parentPlayerKeys: appendUniqueValue(latestUserData.parentPlayerKeys, playerKey),
        roles: appendUniqueValue(latestUserData.roles, 'parent')
      };
      if (latestUserSnap.exists) {
        transaction.update(userRef, {
          parentOf: nextUserData.parentOf,
          parentTeamIds: nextUserData.parentTeamIds,
          parentPlayerKeys: nextUserData.parentPlayerKeys,
          roles: nextUserData.roles
        });
      } else {
        transaction.set(userRef, {
          email: inviteEmail,
          ...(authUser?.displayName ? { displayName: authUser.displayName } : {}),
          parentOf: nextUserData.parentOf,
          parentTeamIds: nextUserData.parentTeamIds,
          parentPlayerKeys: nextUserData.parentPlayerKeys,
          roles: nextUserData.roles
        }, { merge: true });
      }
      transaction.set(publicProfileRef, {
        ...buildPublicProfilePayload(nextUserData, {
          trustedEmail: inviteEmail,
          ...(authUser?.displayName ? { trustedDisplayName: authUser.displayName } : {}),
          ...(authUser?.photoURL ? { trustedPhotoUrl: authUser.photoURL } : {})
        }),
        updatedAt: now
      }, { merge: true });

      const privateProfileData = privateProfileSnap.exists ? privateProfileSnap.data() || {} : {};
      const privateParents = Array.isArray(privateProfileData.parents) ? [...privateProfileData.parents] : [];
      const alreadyLinked = privateParents.some((parent) => parent?.userId === userRef.id);
      if (!alreadyLinked) {
        privateParents.push({
          userId: userRef.id,
          email: inviteEmail,
          relation: latestCodeData.relation || null,
          addedAt: now
        });
      }
      transaction.set(privateProfileRef, { parents: privateParents }, { merge: true });

      transaction.update(codeRef, {
        used: true,
        usedBy: userRef.id,
        usedAt: now,
        status: 'accepted',
        autoAccepted: true,
        autoAcceptedAt: now
      });
      return { autoLinked: true, existingUser: true, userId: userRef.id };
    });

    return transactionResult || { autoLinked: true, existingUser: true, userId: userRef.id };
  };
}

module.exports = { createAutoAcceptParentInviteHandler };
