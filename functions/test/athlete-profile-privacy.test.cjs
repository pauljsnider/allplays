'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseCanonicalAthleteMediaPath,
  createUpdateAthleteProfilePrivacyHandler
} = require('../athlete-profile-privacy-core.cjs');

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createFakeEnv(initialDocs = {}, { failMetadataForPath = null } = {}) {
  const docs = new Map(Object.entries(initialDocs).map(([k, v]) => [k, deepClone(v)]));
  const metadataWrites = [];
  const docUpdates = [];

  const firestore = {
    doc(docPath) {
      return {
        path: docPath,
        async get() {
          const data = docs.get(docPath);
          return {
            exists: data !== undefined,
            data: () => deepClone(data)
          };
        },
        async update(patch) {
          if (!docs.has(docPath)) throw new Error(`Missing doc ${docPath}`);
          const next = { ...docs.get(docPath), ...deepClone(patch) };
          docs.set(docPath, next);
          docUpdates.push({ path: docPath, patch: deepClone(patch) });
        }
      };
    }
  };

  function makeBucket(name) {
    return {
      name,
      file(objectPath) {
        return {
          async setMetadata(meta) {
            if (failMetadataForPath && objectPath === failMetadataForPath) {
              throw new Error(`Simulated Storage error for ${objectPath}`);
            }
            metadataWrites.push({ bucket: name, objectPath, meta: deepClone(meta) });
          }
        };
      }
    };
  }

  const primaryBucket = makeBucket('game-flow-c6311.firebasestorage.app');
  const legacyBucket = makeBucket('game-flow-img.firebasestorage.app');

  return {
    docs,
    metadataWrites,
    docUpdates,
    firestore,
    getBucket: (kind) => (kind === 'legacy' ? legacyBucket : primaryBucket)
  };
}

test('parseCanonicalAthleteMediaPath accepts canonical owner/profile paths and rejects malformed, cross-user, and cross-profile paths', () => {
  const validPrimary = parseCanonicalAthleteMediaPath(
    'primary://athlete-profile-media/parent-1/profile-1/123_tok_profile-photo_pic.jpg',
    { parentUserId: 'parent-1', profileId: 'profile-1' },
    FakeHttpsError
  );
  assert.deepEqual(validPrimary, {
    bucketKind: 'primary',
    objectPath: 'athlete-profile-media/parent-1/profile-1/123_tok_profile-photo_pic.jpg'
  });

  const validLegacy = parseCanonicalAthleteMediaPath(
    'athlete-profile-media/parent-1/profile-1/clip.mp4',
    { parentUserId: 'parent-1', profileId: 'profile-1' },
    FakeHttpsError
  );
  assert.deepEqual(validLegacy, {
    bucketKind: 'legacy',
    objectPath: 'athlete-profile-media/parent-1/profile-1/clip.mp4'
  });

  const invalidPaths = [
    'primary://athlete-profile-media/other-user/profile-1/pic.jpg',
    'primary://athlete-profile-media/parent-1/other-profile/pic.jpg',
    'primary://athlete-profile-media/parent-1/profile-1/nested/pic.jpg',
    'primary://athlete-profile-media/parent-1/profile-1/../other.jpg',
    'primary://profile-photos/teams/team-1/players/p1/pic.jpg',
    'primary://athlete-profile-media/parent-1/profile-1/pic.jpg?token=abc',
    'primary://athlete-profile-media/parent-1/profile-1/pic%2Fevil.jpg',
    ''
  ];

  for (const badPath of invalidPaths) {
    assert.throws(
      () => parseCanonicalAthleteMediaPath(badPath, { parentUserId: 'parent-1', profileId: 'profile-1' }, FakeHttpsError),
      (err) => err instanceof FakeHttpsError
    );
  }
});

test('public-to-private transition rotates headshot and uploaded clip download tokens, preserves external links, and commits private state', async () => {
  const oldPhotoToken = 'old-photo-token';
  const oldClipToken = 'old-clip-token';
  const env = createFakeEnv({
    'athleteProfiles/profile-1': {
      parentUserId: 'parent-1',
      privacy: 'public',
      profilePhotoPath: 'primary://athlete-profile-media/parent-1/profile-1/headshot.jpg',
      profilePhotoUrl: `https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/athlete-profile-media%2Fparent-1%2Fprofile-1%2Fheadshot.jpg?alt=media&token=${oldPhotoToken}`,
      clips: [
        {
          id: 'clip-uploaded',
          title: 'Goal highlight',
          storagePath: 'primary://athlete-profile-media/parent-1/profile-1/goal.mp4',
          url: `https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/athlete-profile-media%2Fparent-1%2Fprofile-1%2Fgoal.mp4?alt=media&token=${oldClipToken}`
        },
        {
          id: 'clip-youtube',
          title: 'Season reel',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
        }
      ]
    }
  });

  let tokenIndex = 0;
  const tokens = ['rotated-token-1', 'rotated-token-2'];
  const handler = createUpdateAthleteProfilePrivacyHandler({
    firestore: env.firestore,
    getBucket: env.getBucket,
    HttpsError: FakeHttpsError,
    generateToken: () => tokens[tokenIndex++],
    nowProvider: () => '2026-12-01T00:00:00.000Z'
  });

  const result = await handler(
    { profileId: 'profile-1', privacy: 'private' },
    { auth: { uid: 'parent-1' } }
  );

  assert.equal(result.ok, true);
  assert.equal(result.privacy, 'private');
  assert.equal(result.rotatedMediaCount, 2);

  // Storage metadata received two fresh download tokens
  assert.equal(env.metadataWrites.length, 2);
  assert.deepEqual(env.metadataWrites[0], {
    bucket: 'game-flow-c6311.firebasestorage.app',
    objectPath: 'athlete-profile-media/parent-1/profile-1/headshot.jpg',
    meta: { metadata: { firebaseStorageDownloadTokens: 'rotated-token-1' } }
  });
  assert.deepEqual(env.metadataWrites[1], {
    bucket: 'game-flow-c6311.firebasestorage.app',
    objectPath: 'athlete-profile-media/parent-1/profile-1/goal.mp4',
    meta: { metadata: { firebaseStorageDownloadTokens: 'rotated-token-2' } }
  });

  // Persisted doc updated with new tokens and private state; external YouTube link untouched
  const saved = env.docs.get('athleteProfiles/profile-1');
  assert.equal(saved.privacy, 'private');
  assert.ok(saved.profilePhotoUrl.includes('token=rotated-token-1'));
  assert.ok(!saved.profilePhotoUrl.includes(oldPhotoToken));
  assert.ok(saved.clips[0].url.includes('token=rotated-token-2'));
  assert.ok(!saved.clips[0].url.includes(oldClipToken));
  assert.equal(saved.clips[1].url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
});

test('fails closed and leaves profile public when Storage token rotation fails', async () => {
  const env = createFakeEnv(
    {
      'athleteProfiles/profile-1': {
        parentUserId: 'parent-1',
        privacy: 'public',
        profilePhotoPath: 'primary://athlete-profile-media/parent-1/profile-1/headshot.jpg',
        profilePhotoUrl: 'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/athlete-profile-media%2Fparent-1%2Fprofile-1%2Fheadshot.jpg?alt=media&token=old',
        clips: [
          {
            id: 'clip-1',
            storagePath: 'primary://athlete-profile-media/parent-1/profile-1/goal.mp4',
            url: 'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/athlete-profile-media%2Fparent-1%2Fprofile-1%2Fgoal.mp4?alt=media&token=old-clip'
          }
        ]
      }
    },
    { failMetadataForPath: 'athlete-profile-media/parent-1/profile-1/goal.mp4' }
  );

  const handler = createUpdateAthleteProfilePrivacyHandler({
    firestore: env.firestore,
    getBucket: env.getBucket,
    HttpsError: FakeHttpsError,
    generateToken: () => 'new-token'
  });

  await assert.rejects(
    () => handler({ profileId: 'profile-1', privacy: 'private' }, { auth: { uid: 'parent-1' } }),
    (err) => err.code === 'internal'
  );

  assert.equal(env.docUpdates.length, 0);
  assert.equal(env.docs.get('athleteProfiles/profile-1').privacy, 'public');
});

test('enforces ownership and rejects cross-profile or cross-user paths before touching Storage or Firestore', async () => {
  const env = createFakeEnv({
    'athleteProfiles/profile-1': {
      parentUserId: 'parent-1',
      privacy: 'public',
      profilePhotoPath: 'primary://athlete-profile-media/other-user/profile-1/stolen.jpg',
      profilePhotoUrl: 'https://example.com/stolen.jpg',
      clips: []
    }
  });

  const handler = createUpdateAthleteProfilePrivacyHandler({
    firestore: env.firestore,
    getBucket: env.getBucket,
    HttpsError: FakeHttpsError
  });

  // Unauthenticated denied
  await assert.rejects(
    () => handler({ profileId: 'profile-1', privacy: 'private' }, {}),
    (err) => err.code === 'unauthenticated'
  );

  // Non-owner denied
  await assert.rejects(
    () => handler({ profileId: 'profile-1', privacy: 'private' }, { auth: { uid: 'stranger-uid' } }),
    (err) => err.code === 'permission-denied'
  );

  // Owner with cross-user path fails closed before touching Storage or Firestore
  await assert.rejects(
    () => handler({ profileId: 'profile-1', privacy: 'private' }, { auth: { uid: 'parent-1' } }),
    (err) => err.code === 'permission-denied'
  );

  assert.equal(env.metadataWrites.length, 0);
  assert.equal(env.docUpdates.length, 0);
  assert.equal(env.docs.get('athleteProfiles/profile-1').privacy, 'public');
});

test('allows private-to-public transition for owner without rotating tokens and handles idempotent no-op', async () => {
  const env = createFakeEnv({
    'athleteProfiles/profile-1': {
      parentUserId: 'parent-1',
      privacy: 'private',
      profilePhotoPath: 'primary://athlete-profile-media/parent-1/profile-1/headshot.jpg',
      profilePhotoUrl: 'https://example.com/current-photo.jpg',
      clips: []
    }
  });
  const handler = createUpdateAthleteProfilePrivacyHandler({
    firestore: env.firestore,
    getBucket: env.getBucket,
    HttpsError: FakeHttpsError,
    nowProvider: () => '2026-12-01T00:00:00.000Z'
  });

  const noop = await handler({ profileId: 'profile-1', privacy: 'private' }, { auth: { uid: 'parent-1' } });
  assert.equal(noop.ok, true);
  assert.equal(noop.rotatedMediaCount, 0);
  assert.equal(env.docUpdates.length, 0);

  const published = await handler({ profileId: 'profile-1', privacy: 'public' }, { auth: { uid: 'parent-1' } });
  assert.equal(published.ok, true);
  assert.equal(published.privacy, 'public');
  assert.equal(published.rotatedMediaCount, 0);
  assert.equal(env.metadataWrites.length, 0);
  assert.equal(env.docs.get('athleteProfiles/profile-1').privacy, 'public');
});
