'use strict';

const crypto = require('node:crypto');
const { buildAcceptInviteAppUrl } = require('./app-links-core.cjs');

const MAX_FAMILY_PLAN_SLOTS = 4;
const HOUSEHOLD_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const JOIN_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const JOIN_CODE_LENGTH = 8;
const MAX_CODE_GENERATION_ATTEMPTS = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function compactString(value, maxLength = 200) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function normalizeEmail(value) {
  return compactString(value, 254).toLowerCase();
}

function normalizeSafeId(value, label) {
  const normalized = compactString(value, 128);
  if (!normalized || !SAFE_ID_PATTERN.test(normalized)) {
    throw new Error(`Invalid ${label}.`);
  }
  return normalized;
}

function generateHouseholdInviteCode(randomBytesFn = crypto.randomBytes) {
  const maxUnbiasedValue = Math.floor(256 / JOIN_CODE_CHARS.length) * JOIN_CODE_CHARS.length;
  let code = '';
  while (code.length < JOIN_CODE_LENGTH) {
    const bytes = randomBytesFn(JOIN_CODE_LENGTH - code.length);
    for (const byte of bytes) {
      if (byte >= maxUnbiasedValue) continue;
      code += JOIN_CODE_CHARS.charAt(byte % JOIN_CODE_CHARS.length);
      if (code.length === JOIN_CODE_LENGTH) break;
    }
  }
  return code;
}

function parseTimestampValue(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value;
  }
  if (typeof value?.toDate === 'function') {
    const converted = value.toDate();
    return converted instanceof Date && !Number.isNaN(converted.getTime()) ? converted : undefined;
  }
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    const converted = new Date(value.seconds * 1000);
    return Number.isNaN(converted.getTime()) ? undefined : converted;
  }
  if (typeof value === 'number' || typeof value === 'string') {
    const converted = new Date(value);
    return Number.isNaN(converted.getTime()) ? undefined : converted;
  }
  return undefined;
}

function isValidAccountEntitlementRecord(data, userId, now = new Date()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (typeof data.status !== 'string' || data.status.trim().toLowerCase() !== 'active') return false;
  if (data.revoked === true || data.isRevoked === true || data.deleted === true) return false;

  if (data.revokedAt !== undefined && data.revokedAt !== null && data.revokedAt !== '') {
    return false;
  }

  const rawExpiry = data.expiresAt ?? data.endsAt ?? data.currentPeriodEnd ?? data.validUntil;
  const expiryDate = parseTimestampValue(rawExpiry);
  if (expiryDate === undefined) return false;
  if (expiryDate && expiryDate.getTime() <= now.getTime()) return false;

  if (data.scope !== undefined && data.scope !== null && data.scope !== '') {
    if (typeof data.scope !== 'string' || data.scope.trim().toLowerCase() !== 'account') {
      return false;
    }
  }

  if (data.tier !== undefined && data.tier !== null && data.tier !== '') {
    if (typeof data.tier !== 'string' || data.tier.trim().toLowerCase() === 'team-pass') {
      return false;
    }
  }

  const bindingFields = ['userId', 'accountUserId', 'uid', 'purchasedByUid'];
  for (const field of bindingFields) {
    if (data[field] === undefined || data[field] === null || data[field] === '') continue;
    if (typeof data[field] !== 'string') return false;
    if (data[field].trim() !== userId) return false;
  }

  return true;
}

function normalizeCreateHouseholdInviteInput(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Household invite details are required.');
  }

  const email = normalizeEmail(data.email);
  if (!email || !EMAIL_PATTERN.test(email)) {
    throw new Error('Enter a valid email for the pending family member.');
  }

  const teamId = normalizeSafeId(data.teamId, 'teamId');
  const playerId = normalizeSafeId(data.playerId, 'playerId');

  return {
    email,
    displayName: compactString(data.displayName, 120),
    teamId,
    playerId,
    teamName: compactString(data.teamName, 120),
    playerName: compactString(data.playerName, 120),
    playerNumber: compactString(data.playerNumber ?? data.playerNum, 32),
    playerPhotoUrl: compactString(data.playerPhotoUrl, 1024),
    relation: compactString(data.relation, 80) || 'Household contact'
  };
}

function createCreateHouseholdInviteHandler({
  firestore,
  HttpsError,
  assertEmailVerified,
  readPremiumOpenToAll,
  Timestamp,
  nowFn = () => new Date(),
  generateCode = generateHouseholdInviteCode,
  origin
}) {
  return async function handleCreateHouseholdInvite(data, context) {
    const organizerUserId = compactString(context?.auth?.uid, 128);
    if (!organizerUserId) {
      throw new HttpsError('unauthenticated', 'Sign in before creating a household invite.');
    }

    await assertEmailVerified(context, 'create-household-invite');

    let input;
    try {
      input = normalizeCreateHouseholdInviteInput(data);
    } catch (error) {
      throw new HttpsError('invalid-argument', error?.message || 'Invalid household invite details.');
    }

    const openToAll = await readPremiumOpenToAll();
    const now = nowFn();
    if (!openToAll) {
      let entitlementsSnap;
      try {
        entitlementsSnap = await firestore.collection(`users/${organizerUserId}/entitlements`).get();
      } catch (_error) {
        throw new HttpsError('unavailable', 'Premium entitlement could not be verified.');
      }

      const hasValidEntitlement = (entitlementsSnap?.docs || []).some((docSnap) =>
        isValidAccountEntitlementRecord(docSnap.data(), organizerUserId, now)
      );
      if (!hasValidEntitlement) {
        throw new HttpsError(
          'permission-denied',
          'Premium access is required to create a parent or caregiver invite.'
        );
      }
    }

    const userRef = firestore.doc(`users/${organizerUserId}`);
    const membershipsCol = firestore.collection(`users/${organizerUserId}/familyMemberships`);
    const requiredParentKey = `${input.teamId}::${input.playerId}`;

    let responsePayload = null;
    await firestore.runTransaction(async (transaction) => {
      const [userSnap, membershipsSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(membershipsCol)
      ]);

      const userData = userSnap?.exists ? userSnap.data() || {} : {};
      const parentPlayerKeys = Array.isArray(userData.parentPlayerKeys)
        ? userData.parentPlayerKeys.map((entry) => compactString(entry, 300))
        : [];
      if (!parentPlayerKeys.includes(requiredParentKey)) {
        throw new HttpsError(
          'permission-denied',
          'You can only create household invites for players currently linked to your parent account.'
        );
      }

      const activeOrPendingMembers = (membershipsSnap?.docs || [])
        .map((docSnap) => docSnap.data() || {})
        .filter((member) => {
          const status = compactString(member.status, 32).toLowerCase() || 'pending';
          return status === 'active' || status === 'pending';
        });

      if (activeOrPendingMembers.length >= MAX_FAMILY_PLAN_SLOTS) {
        throw new HttpsError(
          'failed-precondition',
          `Family Plan is limited to ${MAX_FAMILY_PLAN_SLOTS} active accounts or pending invites.`
        );
      }

      const duplicate = activeOrPendingMembers.some(
        (member) => normalizeEmail(member.email || member.invitedEmail || member.accountEmail) === input.email
      );
      if (duplicate) {
        throw new HttpsError('already-exists', 'That family member is already active or pending.');
      }

      let code = '';
      let accessCodeRef = null;
      for (let attempt = 0; attempt < MAX_CODE_GENERATION_ATTEMPTS; attempt += 1) {
        const candidate = String(generateCode() || '').trim().toUpperCase();
        if (!candidate || candidate.length !== JOIN_CODE_LENGTH) continue;
        const candidateRef = firestore.doc(`accessCodes/${candidate}`);
        const existingCodeSnap = await transaction.get(candidateRef);
        if (!existingCodeSnap.exists) {
          code = candidate;
          accessCodeRef = candidateRef;
          break;
        }
      }

      if (!code || !accessCodeRef) {
        throw new HttpsError('aborted', 'Could not generate a unique invite code. Please try again.');
      }

      const membershipRef = membershipsCol.doc();
      const nowMillis = now.getTime();
      const createdAt = Timestamp?.fromMillis ? Timestamp.fromMillis(nowMillis) : now;
      const expiresAt = Timestamp?.fromMillis
        ? Timestamp.fromMillis(nowMillis + HOUSEHOLD_INVITE_TTL_MS)
        : new Date(nowMillis + HOUSEHOLD_INVITE_TTL_MS);
      const inviteUrl = buildAcceptInviteAppUrl(code, 'household', origin);

      transaction.set(membershipRef, {
        email: input.email,
        displayName: input.displayName,
        status: 'pending',
        organizerUserId,
        teamId: input.teamId,
        playerId: input.playerId,
        teamName: input.teamName,
        playerName: input.playerName,
        playerNumber: input.playerNumber,
        playerPhotoUrl: input.playerPhotoUrl,
        relation: input.relation,
        accessCodeId: code,
        accessCode: code,
        inviteUrl,
        invitedAt: createdAt,
        updatedAt: createdAt
      });

      transaction.set(accessCodeRef, {
        code,
        type: 'household_invite',
        email: input.email,
        displayName: input.displayName,
        generatedBy: organizerUserId,
        organizerUserId,
        familyMembershipId: membershipRef.id,
        teamId: input.teamId,
        playerId: input.playerId,
        teamName: input.teamName,
        playerName: input.playerName,
        playerNum: input.playerNumber,
        playerPhotoUrl: input.playerPhotoUrl,
        relation: input.relation,
        createdAt,
        expiresAt,
        used: false,
        usedBy: null,
        usedAt: null,
        revoked: false
      });

      responsePayload = {
        code,
        inviteUrl,
        membershipId: membershipRef.id
      };
    });

    return responsePayload;
  };
}

module.exports = {
  HOUSEHOLD_INVITE_TTL_MS,
  MAX_FAMILY_PLAN_SLOTS,
  createCreateHouseholdInviteHandler,
  generateHouseholdInviteCode,
  isValidAccountEntitlementRecord,
  normalizeCreateHouseholdInviteInput
};
