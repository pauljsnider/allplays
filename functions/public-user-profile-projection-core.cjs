'use strict';

const crypto = require('node:crypto');

function compactPublicProfileString(value) {
  return String(value || '').trim();
}

function uniquePublicProfileStrings(values = []) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((value) => compactPublicProfileString(value))
    .filter(Boolean))];
}

function isValidPublicProfileTeamId(value) {
  const teamId = compactPublicProfileString(value);
  return Boolean(teamId)
    && teamId !== '.'
    && teamId !== '..'
    && !teamId.includes('/')
    && !/^__.*__$/.test(teamId)
    && Buffer.byteLength(teamId, 'utf8') <= 1500;
}

function isPublicProfileAuthUserNotFound(error) {
  return error?.code === 'auth/user-not-found' || error?.code === 'user-not-found';
}

function derivePublicProfileTeamIds(userData = {}, extraTeamIds = []) {
  const parentOfTeamIds = Array.isArray(userData.parentOf)
    ? userData.parentOf.map((link) => link?.teamId)
    : [];
  const parentTeamIds = Array.isArray(userData.parentTeamIds)
    ? userData.parentTeamIds
    : [];
  const coachTeamIds = Array.isArray(userData.coachOf)
    ? userData.coachOf
    : [];
  return uniquePublicProfileStrings([
    ...parentOfTeamIds,
    ...parentTeamIds,
    ...coachTeamIds,
    ...(Array.isArray(extraTeamIds) ? extraTeamIds : [])
  ]).filter(isValidPublicProfileTeamId);
}

function hashPublicProfileEmail(email) {
  const normalized = compactPublicProfileString(email).toLowerCase();
  return normalized ? crypto.createHash('sha256').update(normalized).digest('hex') : null;
}

function buildPublicProfileStaffMembershipId(teamId, userId) {
  const normalizedTeamId = compactPublicProfileString(teamId);
  const normalizedUserId = compactPublicProfileString(userId);
  if (!isValidPublicProfileTeamId(normalizedTeamId) || !normalizedUserId) return null;
  return crypto
    .createHash('sha256')
    .update(`${normalizedTeamId}\0${normalizedUserId}`)
    .digest('hex');
}

const MAX_PROFILE_PHOTO_URL_LENGTH = 2048;
const FIRST_PARTY_STORAGE_BUCKETS = new Set([
  'game-flow-c6311.firebasestorage.app',
  'game-flow-img.firebasestorage.app'
]);

function normalizeTrustedProfilePhotoUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PROFILE_PHOTO_URL_LENGTH) {
    return null;
  }
  if (value.trim() !== value || /[\s<>"'`\\\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null;
  }
  if (parsed.port && parsed.port !== '443') {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.endsWith('.')) return null;

  if (
    hostname === 'allplays.ai'
    || hostname === 'www.allplays.ai'
    || (hostname.endsWith('.googleusercontent.com') && hostname.length > '.googleusercontent.com'.length)
    || FIRST_PARTY_STORAGE_BUCKETS.has(hostname)
  ) {
    return parsed.href;
  }

  for (const bucket of FIRST_PARTY_STORAGE_BUCKETS) {
    if (hostname === 'firebasestorage.googleapis.com' && parsed.pathname.startsWith(`/v0/b/${bucket}/o/`)) {
      return parsed.href;
    }
    if (
      hostname === 'storage.googleapis.com'
      && (parsed.pathname.startsWith(`/${bucket}/`) || parsed.pathname.startsWith(`/download/storage/v1/b/${bucket}/o/`))
    ) {
      return parsed.href;
    }
  }

  return null;
}

function buildPublicUserProfileProjection(userData = {}, options = {}) {
  const trustedDisplayName = compactPublicProfileString(options.trustedDisplayName);
  const fullName = compactPublicProfileString(
    userData.fullName || userData.displayName || userData.name || trustedDisplayName
  );
  const displayName = compactPublicProfileString(
    userData.displayName || userData.fullName || userData.name || trustedDisplayName
  );
  const trustedEmail = options.trustedEmail ?? userData.email;
  const photoUrl = normalizeTrustedProfilePhotoUrl(userData.photoUrl)
    || normalizeTrustedProfilePhotoUrl(options.trustedPhotoUrl)
    || null;

  return {
    displayName: displayName || null,
    fullName: fullName || null,
    photoUrl,
    discoveryTeamIds: derivePublicProfileTeamIds(userData, options.discoveryTeamIds),
    emailHash: hashPublicProfileEmail(trustedEmail)
  };
}

function buildTeamStaffMembershipKey(teamData = null) {
  if (!teamData) return '';
  const ownerId = compactPublicProfileString(teamData.ownerId);
  const adminEmails = uniquePublicProfileStrings(teamData.adminEmails)
    .map((email) => email.toLowerCase())
    .sort();
  return JSON.stringify({ ownerId, adminEmails });
}

function buildPublicProfileUserSourceKey(userData = null) {
  if (!userData) return '';
  return JSON.stringify({
    displayName: compactPublicProfileString(userData.displayName),
    fullName: compactPublicProfileString(userData.fullName),
    name: compactPublicProfileString(userData.name),
    photoUrl: normalizeTrustedProfilePhotoUrl(userData.photoUrl) || '',
    email: compactPublicProfileString(userData.email).toLowerCase(),
    discoveryTeamIds: derivePublicProfileTeamIds(userData).sort()
  });
}

module.exports = {
  buildPublicProfileStaffMembershipId,
  buildPublicProfileUserSourceKey,
  buildPublicUserProfileProjection,
  buildTeamStaffMembershipKey,
  compactPublicProfileString,
  derivePublicProfileTeamIds,
  hashPublicProfileEmail,
  isValidPublicProfileTeamId,
  isPublicProfileAuthUserNotFound,
  normalizeTrustedProfilePhotoUrl,
  uniquePublicProfileStrings
};
