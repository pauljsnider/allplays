'use strict';

const crypto = require('node:crypto');

const PRIMARY_MEDIA_PREFIX = 'primary://';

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

function normalizePrivacy(value, HttpsError) {
  const normalized = compactString(value).toLowerCase();
  if (normalized !== 'public' && normalized !== 'private') {
    throw createError(HttpsError, 'invalid-argument', 'privacy must be either "public" or "private".');
  }
  return normalized;
}

function containsControlChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseCanonicalAthleteMediaPath(rawPath, { parentUserId, profileId }, HttpsError) {
  const trimmed = compactString(rawPath);
  if (!trimmed) {
    throw createError(HttpsError, 'invalid-argument', 'Athlete media path cannot be empty.');
  }
  const isPrimary = trimmed.startsWith(PRIMARY_MEDIA_PREFIX);
  const objectPath = isPrimary ? trimmed.slice(PRIMARY_MEDIA_PREFIX.length) : trimmed;

  if (
    !objectPath ||
    objectPath.includes('\\') ||
    objectPath.includes('..') ||
    objectPath.includes('?') ||
    objectPath.includes('#') ||
    objectPath.includes('%') ||
    containsControlChar(objectPath)
  ) {
    throw createError(
      HttpsError,
      'invalid-argument',
      'Athlete media storage path is malformed.'
    );
  }

  const segments = objectPath.split('/');
  if (
    segments.length !== 4 ||
    segments[0] !== 'athlete-profile-media' ||
    segments[1] !== parentUserId ||
    segments[2] !== profileId ||
    !segments[3] ||
    segments[3] === '.' ||
    segments[3] === '..'
  ) {
    throw createError(
      HttpsError,
      'permission-denied',
      'Athlete media storage path must belong to this profile and owner.'
    );
  }

  return {
    bucketKind: isPrimary ? 'primary' : 'legacy',
    objectPath
  };
}

function parseAthleteMediaFromStorageUrl(rawUrl, { parentUserId, profileId, primaryBucketName, legacyBucketName }, HttpsError) {
  const trimmed = compactString(rawUrl);
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'firebasestorage.googleapis.com') {
    return null;
  }

  const match = /^\/v0\/b\/([^/]+)\/o\/(.+)$/.exec(parsed.pathname);
  if (!match) return null;

  let bucketName;
  let decodedObjectPath;
  try {
    bucketName = decodeURIComponent(match[1]);
    decodedObjectPath = decodeURIComponent(match[2]);
  } catch {
    throw createError(HttpsError, 'invalid-argument', 'Athlete media download URL is malformed.');
  }

  if (!decodedObjectPath.startsWith('athlete-profile-media/')) {
    // Non-athlete-profile-media Storage URLs (e.g. team roster fallback photo) are not rotated here.
    return null;
  }

  const validated = parseCanonicalAthleteMediaPath(decodedObjectPath, { parentUserId, profileId }, HttpsError);
  let bucketKind = 'primary';
  if (legacyBucketName && bucketName === legacyBucketName) {
    bucketKind = 'legacy';
  } else if (primaryBucketName && bucketName !== primaryBucketName) {
    throw createError(HttpsError, 'permission-denied', 'Athlete media URL references an unexpected storage bucket.');
  }

  return {
    bucketKind,
    objectPath: validated.objectPath
  };
}

function buildFirebaseDownloadUrl(bucketName, objectPath, token) {
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(objectPath)}?alt=media&token=${encodeURIComponent(token)}`;
}

function createUpdateAthleteProfilePrivacyHandler({
  firestore,
  getBucket,
  HttpsError,
  assertSensitiveWrite = null,
  generateToken = () => crypto.randomUUID(),
  nowProvider = () => new Date()
}) {
  if (!firestore || typeof getBucket !== 'function') {
    throw new TypeError('firestore and getBucket dependencies are required.');
  }

  return async function updateAthleteProfilePrivacy(data = {}, context = {}) {
    const uid = compactString(context?.auth?.uid);
    if (!uid) {
      throw createError(HttpsError, 'unauthenticated', 'Sign in to update athlete profile privacy.');
    }

    if (typeof assertSensitiveWrite === 'function') {
      await assertSensitiveWrite(context, 'update-athlete-profile-privacy');
    }

    const profileId = normalizeDocId(data?.profileId, 'profileId', HttpsError);
    const targetPrivacy = normalizePrivacy(data?.privacy, HttpsError);

    const profileRef = firestore.doc(`athleteProfiles/${profileId}`);
    const profileSnap = await profileRef.get();
    if (!profileSnap?.exists) {
      throw createError(HttpsError, 'not-found', 'Athlete profile not found.');
    }

    const existing = profileSnap.data() || {};
    const parentUserId = compactString(existing.parentUserId);
    if (!parentUserId || parentUserId !== uid) {
      throw createError(HttpsError, 'permission-denied', 'You do not have permission to update this athlete profile.');
    }

    const currentPrivacy = existing.privacy === 'public' ? 'public' : 'private';
    const existingClips = Array.isArray(existing.clips) ? existing.clips : [];
    const existingPhotoUrl = existing.profilePhotoUrl ?? null;

    if (currentPrivacy === targetPrivacy) {
      return {
        ok: true,
        profileId,
        privacy: targetPrivacy,
        rotatedMediaCount: 0,
        profilePhotoUrl: existingPhotoUrl,
        clips: existingClips
      };
    }

    if (targetPrivacy === 'public') {
      await profileRef.update({
        privacy: 'public',
        updatedAt: nowProvider()
      });
      return {
        ok: true,
        profileId,
        privacy: 'public',
        rotatedMediaCount: 0,
        profilePhotoUrl: existingPhotoUrl,
        clips: existingClips
      };
    }

    // Public -> private transition: validate every referenced uploaded media path first (fail closed).
    const primaryBucket = getBucket('primary');
    const legacyBucket = typeof getBucket === 'function' ? getBucket('legacy') : null;
    const primaryBucketName = compactString(primaryBucket?.name);
    const legacyBucketName = compactString(legacyBucket?.name);

    const targetsByKey = new Map();
    const registerTarget = (target) => {
      const key = `${target.bucketKind}::${target.objectPath}`;
      if (!targetsByKey.has(key)) {
        targetsByKey.set(key, target);
      }
      return key;
    };

    let photoTargetKey = null;
    const rawPhotoPath = compactString(existing.profilePhotoPath);
    if (rawPhotoPath) {
      const parsedPhoto = parseCanonicalAthleteMediaPath(rawPhotoPath, { parentUserId, profileId }, HttpsError);
      photoTargetKey = registerTarget(parsedPhoto);
    } else if (typeof existingPhotoUrl === 'string' && existingPhotoUrl.trim()) {
      const parsedFromUrl = parseAthleteMediaFromStorageUrl(
        existingPhotoUrl,
        { parentUserId, profileId, primaryBucketName, legacyBucketName },
        HttpsError
      );
      if (parsedFromUrl) {
        photoTargetKey = registerTarget(parsedFromUrl);
      }
    }

    const clipTargetKeys = existingClips.map((clip) => {
      if (!clip || typeof clip !== 'object') return null;
      const rawClipPath = compactString(clip.storagePath);
      if (rawClipPath) {
        const parsedClip = parseCanonicalAthleteMediaPath(rawClipPath, { parentUserId, profileId }, HttpsError);
        return registerTarget(parsedClip);
      }
      if (typeof clip.url === 'string' && clip.url.trim()) {
        const parsedFromUrl = parseAthleteMediaFromStorageUrl(
          clip.url,
          { parentUserId, profileId, primaryBucketName, legacyBucketName },
          HttpsError
        );
        if (parsedFromUrl) {
          return registerTarget(parsedFromUrl);
        }
      }
      return null;
    });

    // Rotate Firebase Storage download tokens for every referenced uploaded asset before committing privacy: 'private'.
    const rotatedUrlsByKey = new Map();
    for (const [key, target] of targetsByKey.entries()) {
      const bucket = target.bucketKind === 'legacy' ? (legacyBucket || primaryBucket) : primaryBucket;
      if (!bucket || typeof bucket.file !== 'function' || !compactString(bucket.name)) {
        throw createError(HttpsError, 'internal', 'Storage bucket is unavailable for media token rotation.');
      }
      const nextToken = compactString(generateToken());
      if (!nextToken) {
        throw createError(HttpsError, 'internal', 'Failed to generate replacement media download token.');
      }
      try {
        await bucket.file(target.objectPath).setMetadata({
          metadata: {
            firebaseStorageDownloadTokens: nextToken
          }
        });
      } catch (error) {
        throw createError(
          HttpsError,
          'internal',
          `Failed to revoke athlete media download token: ${error?.message || 'Storage metadata update failed.'}`
        );
      }
      rotatedUrlsByKey.set(key, buildFirebaseDownloadUrl(bucket.name, target.objectPath, nextToken));
    }

    const updatedProfilePhotoUrl = photoTargetKey ? rotatedUrlsByKey.get(photoTargetKey) : existingPhotoUrl;
    const updatedClips = existingClips.map((clip, index) => {
      const key = clipTargetKeys[index];
      if (!key || !clip || typeof clip !== 'object') return clip;
      return {
        ...clip,
        url: rotatedUrlsByKey.get(key)
      };
    });

    await profileRef.update({
      privacy: 'private',
      profilePhotoUrl: updatedProfilePhotoUrl,
      clips: updatedClips,
      updatedAt: nowProvider()
    });

    return {
      ok: true,
      profileId,
      privacy: 'private',
      rotatedMediaCount: rotatedUrlsByKey.size,
      profilePhotoUrl: updatedProfilePhotoUrl,
      clips: updatedClips
    };
  };
}

module.exports = {
  PRIMARY_MEDIA_PREFIX,
  parseCanonicalAthleteMediaPath,
  parseAthleteMediaFromStorageUrl,
  buildFirebaseDownloadUrl,
  createUpdateAthleteProfilePrivacyHandler
};
