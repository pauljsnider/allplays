'use strict';

const assert = require('node:assert/strict');
const { buildDeletionAuditId } = require('../account-deletion-core.cjs');
const { buildDiamondPrivateNoteAuthDeleteBarrierId } = require('../diamond-private-note-core.cjs');
const test = require('node:test');
const { Timestamp } = require('firebase-admin/firestore');
const {
  ATHLETE_PROFILE_PROJECTION_BOUNDARY_CONTROL_PATH,
  ATHLETE_PROFILE_PROJECTION_BOUNDARY_CONTROL_SCHEMA,
  ATHLETE_PROFILE_PROJECTION_SCHEMA_VERSION,
  MAX_GENERATED_IDENTITIES,
  MAX_PROFILE_SERIALIZED_BYTES,
  collectGeneratedProfileMediaIdentities,
  createAthleteProfileProjectionSaveHandler,
  createParentAthleteProfileSaveHandler,
  getAthleteProfileProjectionRequestHash,
  getAthleteProfileProjectionMutationRecord,
  normalizeAthleteProfileProjectionInput
} = require('../athlete-profile-projection-core.cjs');
const {
  REPLAY_ARCHIVE_MIGRATION_CONTROL_PATH,
  REPLAY_ARCHIVE_MIGRATION_CONTROL_SCHEMA,
  getReplayClipYouTubeIdentityRecord,
  getReplayProtectedUrlIdentityRecord,
  getReplayProtectedYouTubeIdentityRecord
} = require('../replay-private-archive-core.cjs');

const { createAthleteSeasonOptionsHandler } = require('../athlete-profile-seasons.cjs');

class HttpsError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function clone(value) {
  if (value instanceof Timestamp) return value;
  if (Array.isArray(value)) return value.map(clone);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clone(entry)]));
}

function makeFirestore(seed = {}, hooks = {}) {
  const state = new Map(Object.entries(seed).map(([path, value]) => [path, clone(value)]));
  const versions = new Map(), creations = new Map();
  let tick = 0;
  const stamp = value => ({ seconds: 200, nanoseconds: value });
  const isDelete = (value) => value?.__op === 'delete';

  function applyWrite(path, value, { merge = false, mergeFields } = {}) {
    const next = merge || mergeFields ? clone(state.get(path) || {}) : {};
    Object.entries(value || {}).forEach(([key, entry]) => {
      if (isDelete(entry)) delete next[key];
      else if (path.startsWith('athleteProfiles/') && entry?.__op === 'serverTimestamp') next[key] = stamp(tick + 1);
      else next[key] = clone(entry);
    });
    if (!state.has(path)) creations.set(path, ++tick);
    state.set(path, next);
    versions.set(path, ++tick);
  }

  function doc(path) {
    const ref = {
      path,
      async get() {
        const value = state.get(path);
        return {
          id: path.split('/').at(-1),
          createTime: stamp(creations.get(path) || 0),
          updateTime: stamp(versions.get(path) || 0),
          exists: value !== undefined,
          ref,
          data: () => clone(value)
        };
      }
    };
    return ref;
  }

  return {
    doc,
    async runTransaction(operation) {
      const writes = [];
      const transaction = {
        get: (ref) => hooks.read ? hooks.read(ref) : ref.get(),
        set(ref, value, options) {
          writes.push(() => applyWrite(ref.path, value, options || {}));
        }
      };
      const result = await operation(transaction);
      if (hooks.beforeCommit?.(state, writes.length)) return this.runTransaction(operation);
      writes.forEach((write) => write());
      hooks.committedWrites = (hooks.committedWrites || 0) + writes.length;
      return result;
    },
    reset(path, value) {
      if (value === undefined) state.delete(path);
      else {
        if (!state.has(path)) creations.set(path, ++tick);
        state.set(path, value);
        versions.set(path, ++tick);
      }
    },
    snapshot(path) {
      return clone(state.get(path));
    }
  };
}

function readyMigrationControl() {
  return {
    schema: REPLAY_ARCHIVE_MIGRATION_CONTROL_SCHEMA,
    version: 1,
    status: 'ready',
    attemptId: 'migration:11111111-1111-4111-8111-111111111111'
  };
}

function readyProfileBoundary() {
  return {
    schema: ATHLETE_PROFILE_PROJECTION_BOUNDARY_CONTROL_SCHEMA,
    version: ATHLETE_PROFILE_PROJECTION_SCHEMA_VERSION,
    status: 'ready'
  };
}

function baseProfile(overrides = {}) {
  const seasonClip = {
    id: 'game-1-clip-1',
    source: 'game',
    title: 'Score-linked clip',
    url: 'https://www.youtube.com/watch?v=abcdefghijk',
    gameId: 'game-1'
  };
  return {
    athlete: { name: 'Athlete One', headline: 'Guard' },
    bio: {
      hometown: 'Chicago',
      graduationYear: '2030',
      position: 'G',
      dominantHand: 'Right',
      achievements: ''
    },
    privacy: 'public',
    clips: [{
      id: 'intentional-1',
      source: 'external',
      mediaType: 'link',
      title: 'Intentional profile clip',
      url: 'https://youtu.be/zyxwvutsrqp'
    }],
    gameClips: [seasonClip],
    seasons: [{
      seasonKey: 'team-1::player-1',
      teamId: 'team-1',
      teamName: 'Team One',
      playerId: 'player-1',
      playerName: 'Athlete One',
      playerPhotoUrl: null,
      gamesPlayed: 1,
      totalTimeMs: 60_000,
      statTotals: { points: 2 },
      gameClips: [seasonClip]
    }],
    careerSummary: {
      gamesPlayed: 1,
      totalMinutes: 1,
      statTotals: { points: 2 },
      statAverages: { points: '2.0' }
    },
    profilePhotoUrl: null,
    profilePhotoPath: null,
    profilePhotoMimeType: null,
    profilePhotoSizeBytes: null,
    profilePhotoUploadedAtMs: null,
    ...overrides
  };
}

function requestFor(profile = baseProfile(), overrides = {}) {
  const profileId = overrides.profileId || 'profile-1';
  return {
    profileId,
    mutationId: '11111111-1111-4111-8111-111111111111',
    requestHash: getAthleteProfileProjectionRequestHash(profileId, profile),
    profile,
    ...overrides
  };
}

function mutationReceiptFor(request) {
  return getAthleteProfileProjectionMutationRecord(request);
}

function makeHandler({ seed = {}, authUsers = {}, hooks, assertSensitiveWrite = async () => {}, loadPublicManifest } = {}) {
  const firestore = makeFirestore({
    [REPLAY_ARCHIVE_MIGRATION_CONTROL_PATH]: readyMigrationControl(),
    [ATHLETE_PROFILE_PROJECTION_BOUNDARY_CONTROL_PATH]: readyProfileBoundary(),
    'athleteProfiles/profile-1': {
      parentUserId: 'parent-1',
      mediaUploadReservation: true
    },
    'users/parent-1': {
      parentOf: [{ teamId: 'team-1', playerId: 'player-1' }],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1']
    },
    'teams/team-1': {},
    'teams/team-1/players/player-1': {},
    ...seed
  }, hooks);
  const auth = {
    async getUser(uid) {
      if (Object.prototype.hasOwnProperty.call(authUsers, uid)) {
        const configured = authUsers[uid];
        if (!configured) {
          throw Object.assign(new Error('missing'), { code: 'auth/user-not-found' });
        }
        return { uid, ...configured };
      }
      return { uid, disabled: false, email: `${uid}@example.test` };
    }
  };
  const FieldValue = {
    serverTimestamp: () => ({ __op: 'serverTimestamp' }),
    delete: () => ({ __op: 'delete' })
  };
  const deps = { firestore, auth, FieldValue, HttpsError, assertSensitiveWrite, loadPublicManifest };
  return {
    firestore,
    options: createAthleteSeasonOptionsHandler(deps),
    ordinary: createParentAthleteProfileSaveHandler(deps),
    handler: createAthleteProfileProjectionSaveHandler(deps)
  };
}

function context(uid = 'parent-1') {
  return { auth: uid ? { uid } : null };
}

test('normalization hashes a bounded exact projection and rejects mismatched generated summaries', () => {
  const input = requestFor();
  assert.deepEqual(normalizeAthleteProfileProjectionInput(input).profile, input.profile);
  assert.match(input.requestHash, /^[a-f0-9]{64}$/);

  const mismatched = baseProfile({ gameClips: [] });
  assert.throws(
    () => normalizeAthleteProfileProjectionInput(requestFor(mismatched)),
    /do not match their season summaries/
  );
  assert.throws(
    () => normalizeAthleteProfileProjectionInput({ ...input, requestHash: '0'.repeat(64) }),
    /does not match/
  );
});

test('normalization enforces a serialized document-size bound in addition to node and string limits', () => {
  const wideObject = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [
    `${String(index).padStart(3, '0')}-${'k'.repeat(120)}`,
    index
  ]));
  const oversized = baseProfile({
    careerSummary: {
      rows: Array.from({ length: 100 }, () => ({ ...wideObject }))
    }
  });
  assert.ok(Buffer.byteLength(JSON.stringify(oversized), 'utf8') > MAX_PROFILE_SERIALIZED_BYTES);
  assert.throws(
    () => normalizeAthleteProfileProjectionInput(requestFor(oversized)),
    /maximum stored size/
  );
});

test('identity inventory scans intentional and generated athlete profile clips', () => {
  const identities = collectGeneratedProfileMediaIdentities(baseProfile());
  assert.deepEqual([...identities.youtubeVideoIds], ['zyxwvutsrqp', 'abcdefghijk']);
  assert.deepEqual([...identities.intentionalYouTubeVideoIds], ['zyxwvutsrqp']);
  assert.deepEqual([...identities.generatedYouTubeVideoIds], ['abcdefghijk']);
});

test('identity inventory and ready writes reserve historical HTTP and default-port YouTube aliases', async () => {
  const aliases = [
    { id: 'http-alias', url: 'http://youtu.be/lmnopqrstuv' },
    { id: 'default-port-alias', url: 'https://www.youtube.com:443/watch?v=wxyzABCDE12' }
  ];
  const profile = baseProfile({ clips: aliases });
  const identities = collectGeneratedProfileMediaIdentities(profile);
  assert.deepEqual(
    [...identities.intentionalYouTubeVideoIds],
    ['lmnopqrstuv', 'wxyzABCDE12']
  );

  const { handler, firestore } = makeHandler();
  await handler(requestFor(profile), context());
  for (const videoId of ['lmnopqrstuv', 'wxyzABCDE12']) {
    const identity = getReplayClipYouTubeIdentityRecord(videoId);
    assert.deepEqual(firestore.snapshot(identity.path), {
      ...identity.data,
      updatedAt: { __op: 'serverTimestamp' }
    });
  }
});

test('identity inventory is deterministically bounded', () => {
  const gameClips = Array.from({ length: MAX_GENERATED_IDENTITIES + 1 }, (_, index) => ({
    url: `https://media.example.test/${index}`
  }));
  const profile = baseProfile({
    gameClips,
    seasons: [{ ...baseProfile().seasons[0], gameClips }]
  });
  assert.throws(
    () => normalizeAthleteProfileProjectionInput(requestFor(profile)),
    /unique identities/
  );
});

test('callable requires a current enabled Auth user and an existing owner-bound reservation', async () => {
  const { handler } = makeHandler();
  await assert.rejects(handler(requestFor(), context(null)), { code: 'unauthenticated' });

  const disabled = makeHandler({ authUsers: { 'parent-1': { disabled: true } } });
  await assert.rejects(disabled.handler(requestFor(), context()), { code: 'permission-denied' });

  const missing = makeHandler({ seed: { 'athleteProfiles/profile-1': undefined } });
  await assert.rejects(missing.handler(requestFor(), context()), { code: 'failed-precondition' });

  const unreservedCreate = makeHandler({
    seed: { 'athleteProfiles/profile-1': { parentUserId: 'parent-1' } }
  });
  await assert.rejects(
    unreservedCreate.handler(requestFor(), context()),
    { code: 'failed-precondition', message: 'Reserve this athlete profile before saving it.' }
  );

  const otherOwner = makeHandler({
    seed: { 'athleteProfiles/profile-1': { parentUserId: 'other-parent' } }
  });
  await assert.rejects(otherOwner.handler(requestFor(), context()), { code: 'permission-denied' });
});

test('callable enforces the shared verified-email sensitive-write boundary before Firestore mutation', async () => {
  const calls = [];
  const denied = makeHandler({
    assertSensitiveWrite: async (receivedContext, operation) => {
      calls.push({ receivedContext, operation });
      throw new HttpsError('failed-precondition', 'Verify your email before completing this action.');
    }
  });
  const deniedContext = {
    auth: {
      uid: 'parent-1',
      token: { email: 'parent@example.test', email_verified: false }
    }
  };

  await assert.rejects(
    denied.handler(requestFor(), deniedContext),
    { code: 'failed-precondition' }
  );
  assert.deepEqual(calls, [{
    receivedContext: deniedContext,
    operation: 'save-athlete-profile-projection'
  }]);
  assert.equal(denied.firestore.snapshot(mutationReceiptFor(requestFor()).path), undefined);
});

test('callable accepts exact compatibility absence or exact ready and blocks partial, migrating, or malformed controls', async () => {
  const compatibility = makeHandler({
    seed: {
      [REPLAY_ARCHIVE_MIGRATION_CONTROL_PATH]: undefined,
      [ATHLETE_PROFILE_PROJECTION_BOUNDARY_CONTROL_PATH]: undefined
    }
  });
  const compatibilityRequest = requestFor();
  await assert.doesNotReject(compatibility.handler(compatibilityRequest, context()));
  for (const videoId of ['zyxwvutsrqp', 'abcdefghijk']) {
    assert.equal(
      compatibility.firestore.snapshot(getReplayClipYouTubeIdentityRecord(videoId).path),
      undefined
    );
  }

  const compatibilityReceipt = mutationReceiptFor(compatibilityRequest);
  const finalizedRetry = makeHandler({
    seed: {
      'athleteProfiles/profile-1': compatibility.firestore.snapshot('athleteProfiles/profile-1'),
      [compatibilityReceipt.path]: compatibility.firestore.snapshot(compatibilityReceipt.path)
    }
  });
  await assert.rejects(
    finalizedRetry.handler(compatibilityRequest, context()),
    {
      code: 'failed-precondition',
      message: 'The replay clip identity index is unavailable for safe profile updates.'
    }
  );

  const noMigration = makeHandler({
    seed: { [REPLAY_ARCHIVE_MIGRATION_CONTROL_PATH]: undefined }
  });
  await assert.rejects(noMigration.handler(requestFor(), context()), { code: 'failed-precondition' });

  const noBoundary = makeHandler({
    seed: { [ATHLETE_PROFILE_PROJECTION_BOUNDARY_CONTROL_PATH]: undefined }
  });
  await assert.rejects(noBoundary.handler(requestFor(), context()), { code: 'failed-precondition' });

  for (const migrationControl of [
    {
      schema: REPLAY_ARCHIVE_MIGRATION_CONTROL_SCHEMA,
      version: 1,
      status: 'migrating',
      attemptId: 'migration:22222222-2222-4222-8222-222222222222'
    },
    { status: 'ready' }
  ]) {
    const blocked = makeHandler({
      seed: { [REPLAY_ARCHIVE_MIGRATION_CONTROL_PATH]: migrationControl }
    });
    await assert.rejects(blocked.handler(requestFor(), context()), { code: 'failed-precondition' });
  }
});

test('callable rejects protected generated replay identities without changing the reserved profile', async () => {
  const protectedIdentity = getReplayProtectedYouTubeIdentityRecord('abcdefghijk');
  const { handler, firestore } = makeHandler({
    seed: { [protectedIdentity.path]: protectedIdentity.data }
  });
  await assert.rejects(handler(requestFor(), context()), {
    code: 'failed-precondition',
    message: 'Athlete profile media contains a protected game replay.'
  });
  assert.deepEqual(firestore.snapshot('athleteProfiles/profile-1'), {
    parentUserId: 'parent-1',
    mediaUploadReservation: true
  });
  assert.equal(
    firestore.snapshot(getReplayClipYouTubeIdentityRecord('abcdefghijk').path),
    undefined
  );
});

test('callable rejects a protected generated identity even when stale state retained the same bytes', async () => {
  const protectedIdentity = getReplayProtectedYouTubeIdentityRecord('abcdefghijk');
  const staleProfile = baseProfile();
  const request = requestFor(staleProfile);
  const { handler, firestore } = makeHandler({
    seed: {
      [protectedIdentity.path]: protectedIdentity.data,
      'athleteProfiles/profile-1': {
        parentUserId: 'parent-1',
        ...staleProfile,
        profileProjectionSchemaVersion: 1,
        profileProjectionMutationId: request.mutationId,
        profileProjectionMutationHash: request.requestHash
      }
    }
  });
  await assert.rejects(handler(request, context()), { code: 'failed-precondition' });
  assert.equal(
    firestore.snapshot('athleteProfiles/profile-1').profileProjectionMutationId,
    request.mutationId
  );
});

test('callable rejects a protected identity document whose body does not match its exact path', async () => {
  const protectedIdentity = getReplayProtectedYouTubeIdentityRecord('abcdefghijk');
  const { handler } = makeHandler({
    seed: {
      [protectedIdentity.path]: {
        ...protectedIdentity.data,
        videoId: 'lmnopqrstuv'
      }
    }
  });
  await assert.rejects(handler(requestFor(), context()), {
    code: 'failed-precondition',
    message: 'The protected replay identity index is unavailable for safe profile updates.'
  });
});

test('callable rejects a protected intentional YouTube profile clip', async () => {
  const intentionalIdentity = getReplayProtectedYouTubeIdentityRecord('zyxwvutsrqp');
  const { handler, firestore } = makeHandler({
    seed: { [intentionalIdentity.path]: intentionalIdentity.data }
  });
  await assert.rejects(handler(requestFor(), context()), {
    code: 'failed-precondition',
    message: 'Athlete profile media contains a protected game replay.'
  });
  assert.equal(firestore.snapshot('athleteProfiles/profile-1').clips, undefined);
});

test('callable rejects an exact protected non-YouTube URL in generated media', async () => {
  const exactUrl = 'https://media.example.test/private-replay.m3u8';
  const protectedIdentity = getReplayProtectedUrlIdentityRecord(exactUrl);
  const clip = { id: 'generated-1', url: `${exactUrl}#watch` };
  const profile = baseProfile({
    gameClips: [clip],
    seasons: [{ ...baseProfile().seasons[0], gameClips: [clip] }]
  });
  const { handler } = makeHandler({
    seed: { [protectedIdentity.path]: protectedIdentity.data }
  });
  await assert.rejects(handler(requestFor(profile), context()), { code: 'failed-precondition' });
});

test('callable accepts unrelated YouTube generated media and atomically reserves its standalone clip identity', async () => {
  const { handler, firestore } = makeHandler();
  const result = await handler(requestFor(), context());
  assert.equal(result.profile.id, 'profile-1');
  assert.equal(result.profile.profileProjectionMutationId, requestFor().mutationId);
  assert.equal(result.profile.profileProjectionMutationHash, requestFor().requestHash);

  const stored = firestore.snapshot('athleteProfiles/profile-1');
  assert.equal(stored.parentUserId, 'parent-1');
  assert.equal(stored.mediaUploadReservation, undefined);
  assert.equal(stored.gameClips[0].url, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(stored.clips[0].url, 'https://youtu.be/zyxwvutsrqp');
  assert.equal(stored.profileProjectionSchemaVersion, 1);
  const receipt = mutationReceiptFor(requestFor());
  assert.deepEqual(firestore.snapshot(receipt.path), {
    ...receipt.data,
    committedAt: { __op: 'serverTimestamp' }
  });
  for (const videoId of ['abcdefghijk', 'zyxwvutsrqp']) {
    const identity = getReplayClipYouTubeIdentityRecord(videoId);
    assert.deepEqual(firestore.snapshot(identity.path), {
      ...identity.data,
      updatedAt: { __op: 'serverTimestamp' }
    });
    assert.equal(identity.path.includes(videoId), false);
    assert.equal(JSON.stringify(firestore.snapshot(identity.path)).includes(videoId), false);
  }
});

test('same mutation and hash is idempotent while mutation-id reuse with another payload fails closed', async () => {
  const { handler, firestore } = makeHandler();
  const request = requestFor();
  await handler(request, context());
  const first = firestore.snapshot('athleteProfiles/profile-1');
  const replay = await handler(request, context());
  assert.equal(replay.profile.profileProjectionMutationId, request.mutationId);
  assert.deepEqual(firestore.snapshot('athleteProfiles/profile-1'), first);

  const changedProfile = baseProfile({
    athlete: { name: 'Athlete One', headline: 'Updated headline' }
  });
  await assert.rejects(
    handler(requestFor(changedProfile, { mutationId: request.mutationId }), context()),
    { code: 'already-exists' }
  );
});

test('same mutation marker fails closed when the stored projection body no longer matches its hash', async () => {
  const request = requestFor();
  const receipt = mutationReceiptFor(request);
  const clipIdentity = getReplayClipYouTubeIdentityRecord('abcdefghijk');
  const { handler } = makeHandler({
    seed: {
      'athleteProfiles/profile-1': {
        parentUserId: 'parent-1',
        ...request.profile,
        bio: { ...request.profile.bio, hometown: 'Changed after commit' },
        profileProjectionSchemaVersion: 1,
        profileProjectionMutationId: request.mutationId,
        profileProjectionMutationHash: request.requestHash
      },
      [receipt.path]: receipt.data,
      [clipIdentity.path]: clipIdentity.data
    }
  });
  await assert.rejects(handler(request, context()), {
    code: 'failed-precondition',
    message: 'The stored athlete profile does not match its mutation marker.'
  });
});

test('same mutation marker fails closed when its permanent clip ledger is missing', async () => {
  const request = requestFor();
  const receipt = mutationReceiptFor(request);
  const { handler } = makeHandler({
    seed: {
      'athleteProfiles/profile-1': {
        parentUserId: 'parent-1',
        ...request.profile,
        profileProjectionSchemaVersion: 1,
        profileProjectionMutationId: request.mutationId,
        profileProjectionMutationHash: request.requestHash
      },
      [receipt.path]: receipt.data
    }
  });
  await assert.rejects(handler(request, context()), {
    code: 'failed-precondition',
    message: 'The replay clip identity index is unavailable for safe profile updates.'
  });
});

test('a permanently receipted retry cannot overwrite a later profile mutation', async () => {
  const request = requestFor();
  const receipt = mutationReceiptFor(request);
  const { handler, firestore } = makeHandler({
    seed: {
      [receipt.path]: receipt.data,
      'athleteProfiles/profile-1': {
        parentUserId: 'parent-1',
        ...baseProfile({ athlete: { name: 'Athlete One', headline: 'Later save' } }),
        profileProjectionSchemaVersion: 1,
        profileProjectionMutationId: 'later-mutation',
        profileProjectionMutationHash: 'c'.repeat(64)
      }
    }
  });
  await assert.rejects(handler(request, context()), {
    code: 'failed-precondition',
    message: 'This athlete profile mutation was already committed and later superseded.'
  });
  assert.equal(
    firestore.snapshot('athleteProfiles/profile-1').profileProjectionMutationId,
    'later-mutation'
  );
});

test('mutation receipt reuse with a different request hash fails closed', async () => {
  const request = requestFor();
  const receipt = mutationReceiptFor(request);
  const { handler } = makeHandler({
    seed: {
      [receipt.path]: {
        ...receipt.data,
        requestHash: 'd'.repeat(64)
      }
    }
  });
  await assert.rejects(handler(request, context()), { code: 'already-exists' });
});

test('a misbound mutation receipt fails closed instead of authorizing reconciliation', async () => {
  const request = requestFor();
  const receipt = mutationReceiptFor(request);
  const { handler } = makeHandler({
    seed: {
      [receipt.path]: {
        ...receipt.data,
        profileId: 'another-profile'
      }
    }
  });
  await assert.rejects(handler(request, context()), {
    code: 'failed-precondition',
    message: 'The athlete profile mutation receipt is unavailable for safe reconciliation.'
  });
});

test('profile writer validates manual clips before persisting or reserving identities', async () => {
  const { handler, firestore } = makeHandler();
  const clip = { source: 'upload', mediaType: 'video', url: 'https://media.example.test/play.mp4' };
  for (const clips of [
    [{ ...clip, url: 'javascript:alert(1)' }],
    [{ ...clip, url: 'https://user@media.example.test/play' }],
    [{ ...clip, url: 'https:/media.example.test/play' }],
    [{ ...clip, url: 'https://media.example.test/play\n' }],
    [{ ...clip, url: 'https://media.example.test/' + 'a'.repeat(2048) }],
    [{ ...clip, title: 'a'.repeat(161) }],
    [{ ...clip, source: 'game' }],
    [{ ...clip, mediaType: 'other' }],
    Array(11).fill(clip)
  ]) {
    await assert.rejects(handler(requestFor(baseProfile({ clips })), context()), { code: 'invalid-argument' });
  }
  assert.equal(firestore.snapshot('athleteProfiles/profile-1').clips, undefined);
  await handler(requestFor(baseProfile({ clips: Array(10).fill(clip) })), context());
  assert.equal(firestore.snapshot('athleteProfiles/profile-1').clips.length, 10);
});

test('profile writer preserves existing valid link destinations on a bio edit', async () => {
  const links = [
    'https://media.example.test/watch?id=123',
    "https://media.example.test/coach's-picks/goal.mp4",
    'https://video.example.test/highlights/niños.mp4',
    'https://[2001:db8::1]/clip'
  ];
  const highlightDestinations = require('../../tests/fixtures/athlete-highlight-destinations.json');
  const clips = links.map(url => ({ url, source: 'external', mediaType: 'link' }));
  const canonicalClips = highlightDestinations.map(({ destination: url }) => ({ url, source: 'external', mediaType: 'link' }));
  const { handler, firestore } = makeHandler();
  await handler(requestFor(baseProfile({ clips, bio: { summary: 'Updated bio' } })), context());
  const stored = firestore.snapshot('athleteProfiles/profile-1');
  assert.deepEqual(stored.clips, clips);
  assert.equal(stored.bio.summary, 'Updated bio');
  await handler(requestFor(baseProfile({ clips: canonicalClips, bio: { summary: 'Second bio' } }), {
    mutationId: '22222222-2222-4222-8222-222222222222'
  }), context());
  assert.deepEqual(firestore.snapshot('athleteProfiles/profile-1').clips, canonicalClips);
});

test('generated clips allow replay-only entries but reject invalid media in matching summaries', () => {
  const input = (url) => {
    const gameClips = [{ id: 'generated', url }];
    return requestFor(baseProfile({ gameClips, seasons: [{ ...baseProfile().seasons[0], gameClips }] }));
  };
  assert.doesNotThrow(() => normalizeAthleteProfileProjectionInput(input('')));
  assert.throws(() => normalizeAthleteProfileProjectionInput(input('data:text/html,invalid')), { code: 'invalid-argument' });
});

test('saved visibility is not reopened by the upload marker; malformed and false reservations fail closed', async () => {
  for (const [existing, privacy] of [
    [{ athlete: {}, privacy: 'public' }, 'private'],
    [{ athlete: {}, privacy: 'private' }, 'public'],
    [{ athlete: {} }, 'public'],
    ...[null, '', ' public ', false].map((privacy) => [{ athlete: {}, privacy }, 'public']),
    [{ clips: [] }, 'public'],
    [{ privacy: 'public' }, 'public']
  ]) {
    const path = 'athleteProfiles/profile-1';
    const stored = { parentUserId: 'parent-1', mediaUploadReservation: true, ...existing };
    const { handler, firestore } = makeHandler({ seed: { [path]: stored } });
    const request = requestFor(baseProfile({ privacy }));
    await assert.rejects(handler(request, context()), { code: 'failed-precondition' });
    assert.deepEqual(firestore.snapshot(path), stored);
    assert.equal(firestore.snapshot(mutationReceiptFor(request).path), undefined);
  }
});

test('projection finalizes real reservations and rechecks privacy and deletion even on exact replay', async () => {
  const path = 'athleteProfiles/profile-1';
  const operation = 'athleteProfilePrivacyOperations/profile-1';
  const deletion = 'accountDeletionRequests/parent-1';
  for (const ready of [false, true]) for (const transactional of [false, true]) {
    for (const privacy of ['public', 'private']) {
      const hooks = {};
      const { handler, firestore } = makeHandler({ hooks, seed: {
        ...(!ready && { [REPLAY_ARCHIVE_MIGRATION_CONTROL_PATH]: undefined,
          [ATHLETE_PROFILE_PROJECTION_BOUNDARY_CONTROL_PATH]: undefined }),
        [path]: { parentUserId: 'parent-1', mediaUploadReservation: true, updatedAt: Timestamp.fromMillis(1),
          ...(transactional && { privacy: 'private', createdAt: Timestamp.fromMillis(1) }) }
      } });
      const first = requestFor(baseProfile({ privacy }));
      const edit = requestFor(baseProfile({ privacy, athlete: { name: 'Sample', headline: 'Edit' } }),
        { mutationId: 'second' });
      const fresh = { ...edit, mutationId: 'third' };
      const headers = new Map();
      await handler(first, { ...context(), rawRequest: { res: { set: headers.set.bind(headers) } } });
      assert.match(headers.get('Cache-Control'), /private, no-store/);
      const createdAt = firestore.snapshot(path).createdAt;
      const edited = await handler(edit, context());
      const saved = firestore.snapshot(path);
      assert.equal(saved.privacy, privacy);
      assert.equal(saved.mediaUploadReservation, undefined);
      assert.deepEqual(saved.createdAt, createdAt);
      assert.equal(hooks.committedWrites, ready ? 8 : 4);
      assert.deepEqual(await handler(edit, context()), edited);
      await assert.rejects(handler(first, context()), { code: 'failed-precondition' });
      for (const [marker, value] of [
        [path, { ...saved, mediaHold: false }], [path, { ...saved, mediaHold: null }],
        [operation, {}], [operation, { expiresAt: 0 }],
        ...['queued', 'processing', 'failed'].map((status) => [deletion, { status }]),
        ['accountDiamondPrivateNoteAuthDeleteBarriers/' + buildDiamondPrivateNoteAuthDeleteBarrierId('parent-1'), {}],
        ['accountDeletionAudit/' + buildDeletionAuditId('parent-1'), {}]
      ]) {
        for (const request of [edit, fresh]) {
          hooks.beforeCommit = (state) => {
            delete hooks.beforeCommit;
            state.set(marker, value);
            return true;
          };
          await assert.rejects(handler(request, context()), {
            code: 'failed-precondition', message: 'Reload the saved profile and try again.'
          });
          await assert.rejects(handler(request, context('other-parent')), { code: 'permission-denied' });
          firestore.reset(marker, marker === path ? saved : undefined);
        }
      }
      assert.deepEqual(firestore.snapshot(path), saved);
      assert.equal(hooks.committedWrites, ready ? 8 : 4);
      for (const failure of [() => ({}), () => { throw Object.assign(new Error('hidden'), { code: 'failed-precondition' }); }]) {
        hooks.read = (ref) => ref.path === deletion ? failure() : ref.get();
        await assert.rejects(handler(edit, context()), {
          code: 'unavailable', message: 'Athlete profile save failed. Try again.'
        });
      }
    }
  }
});

test('projection rejects a new Off season without spending the reservation or making a receipt', async () => {
  const input = requestFor(), hooks = {};
  const { handler, firestore } = makeHandler({ hooks, seed: {
    'users/parent-1': {
      parentOf: [{ teamId: 'team-1', playerId: 'player-1' }],
      parentTeamIds: { 'team-1': false },
      parentPlayerKeys: { 'team-1::player-1': false }
    },
    'teams/team-1': { athleteProfilesEnabled: false },
    'teams/team-1/players/player-1': {}
  } });
  await assert.rejects(handler(input, context()), error =>
    error.code === 'failed-precondition' && error.details?.reason === 'season-off');
  assert.deepEqual(firestore.snapshot('athleteProfiles/profile-1'), {
    parentUserId: 'parent-1', mediaUploadReservation: true
  });
  assert.equal(firestore.snapshot(mutationReceiptFor(input).path), undefined);
  assert.equal(hooks.committedWrites || 0, 0);
});

const seasonPair = { teamId: 'team-1', playerId: 'player-1' };
const profilePath = 'athleteProfiles/profile-1';
const parentPath = 'users/parent-1';
const ordinaryRequest = (profile = baseProfile(), baseline = null, selection = [seasonPair]) =>
  ({ profileId: 'profile-1', profile, baseline, selection });
const readOptions = (options, ctx = context()) => options({ profileId: 'profile-1' }, ctx);

test('options separate authorization, linkage and retained data; failed reads never look empty', async () => {
  const readPaths = [];
  const { firestore, options } = makeHandler({ hooks: { read(ref) {
    readPaths.push(ref.path);
    if (ref.path === 'teams/failed') throw new Error('private diagnostic');
    return ref.get();
  } }, seed: {
    [profilePath]: { ...baseProfile(), parentUserId: 'parent-1', id: 'spoofed', updatedAt: null,
      seasons: [{ seasonKey: 'elsewhere::stored' }, { seasonKey: 'opaque::a::b' }] },
    [parentPath]: {
      parentOf: [seasonPair, seasonPair, { teamId: 'team-1', childId: 'alias' },
        { teamId: 'unreadable', playerId: 'p' }, { teamId: 'missing', playerId: 'p' }],
      parentTeamIds: { 'team-1': false, missing: true, 'index-only': true }
    },
    'teams/team-1': { athleteProfilesEnabled: false, name: 'not returned' },
    'teams/unreadable': { athleteProfilesEnabled: true }
  } });
  const headers = new Map();
  const result = await readOptions(options, { ...context(), rawRequest: { res: { setHeader: headers.set.bind(headers) } } });
  assert.deepEqual(result, { baseline: {
    profileId: 'profile-1', createTime: { seconds: 200, nanoseconds: 0 }, updateTime: { seconds: 200, nanoseconds: 0 },
    updatedAt: { state: 'null' }, privacy: { state: 'value', value: 'public' },
    selection: [{ teamId: 'elsewhere', playerId: 'stored' }, { savedIndex: 1 }]
  }, options: [
    { ...seasonPair, linked: true, retained: false, status: 'off' },
    { teamId: 'unreadable', playerId: 'p', linked: true, retained: false, status: 'unavailable' },
    { teamId: 'missing', playerId: 'p', linked: true, retained: false, status: 'unavailable' },
    { teamId: 'elsewhere', playerId: 'stored', linked: false, retained: true, status: 'unavailable' },
    { savedIndex: 1, linked: false, retained: true, status: 'unavailable' }
  ] });
  assert.match(headers.get('Cache-Control'), /private, no-store/);
  assert.deepEqual(readPaths, [profilePath, parentPath, 'teams/team-1', 'teams/unreadable', 'teams/missing']);
  await assert.rejects(readOptions(options, context('other')), { code: 'permission-denied' });
  await assert.rejects(options({ profileId: 'missing' }, context()), { code: 'permission-denied' });
  await assert.rejects(readOptions(options, context(null)), { code: 'unauthenticated' });
  for (const parentOf of [null, {}, [{ teamId: 'failed', playerId: 'p' }]]) {
    firestore.reset(parentPath, { parentOf });
    await assert.rejects(readOptions(options), { code: 'unavailable', message: 'Athlete profile options are unavailable.' });
  }
  firestore.reset(parentPath, undefined);
  assert.deepEqual(await options({}, context()), { baseline: null, options: [] });
});

test('ordinary save pins every baseline component and clears fields with full replacement', async () => {
  const { firestore, options, ordinary } = makeHandler({ seed: { [profilePath]: undefined } });
  const original = baseProfile({ profilePhotoUrl: 'https://example.test/asset.png', profilePhotoSizeBytes: 0 });
  const data = ordinaryRequest(original);
  assert.deepEqual(await ordinary(data, context()), { profileId: 'profile-1' });
  const first = firestore.snapshot(profilePath);
  const opened = (await readOptions(options)).baseline;
  const edit = ordinaryRequest(baseProfile({
    privacy: 'private', athlete: { headline: '' }, bio: {}, clips: [], profilePhotoUploadedAtMs: 0
  }), opened);
  for (const [field, value] of Object.entries({
    profileId: 'other', privacy: { state: 'null' }, selection: [], updatedAt: { state: 'absent' },
    createTime: { ...opened.createTime, nanoseconds: opened.createTime.nanoseconds + 1 },
    updateTime: { ...opened.updateTime, nanoseconds: opened.updateTime.nanoseconds + 1 }
  })) {
    await assert.rejects(ordinary({ ...edit, baseline: { ...opened, [field]: value } }, context()), { code: 'aborted' });
  }
  await assert.rejects(ordinary({ ...edit, baseline: null }, context()), { code: 'aborted' });
  for (const patch of [{ profilePhotoSizeBytes: '' }, { profilePhotoUrl: 3 }, { athlete: { headline: 3 } },
    { gameClips: [] }, { bio: null }]) {
    await assert.rejects(ordinary({ ...edit, profile: { ...edit.profile, ...patch } }, context()), { code: 'invalid-argument' });
  }
  const { clips, ...incomplete } = edit.profile;
  await assert.rejects(ordinary({ ...edit, profile: incomplete }, context()), { code: 'invalid-argument' });
  assert.deepEqual(firestore.snapshot(profilePath), first);
  await ordinary(edit, context());
  const second = firestore.snapshot(profilePath);
  assert.deepEqual(second, { ...edit.profile, parentUserId: 'parent-1', createdAt: first.createdAt, updatedAt: second.updatedAt });
  await assert.rejects(ordinary(edit, context()), { code: 'aborted' });
  firestore.reset(profilePath, undefined);
  await assert.rejects(ordinary(edit, context()), { code: 'aborted' });
  firestore.reset(profilePath, { ...first, updatedAt: null, mediaUploadReservation: true });
  await assert.rejects(ordinary(edit, context()), { code: 'aborted' });
  const latest = (await readOptions(options)).baseline;
  assert.deepEqual(latest.updatedAt, { state: 'null' });
  await ordinary({ ...edit, baseline: latest }, context());
  assert.equal(firestore.snapshot(profilePath).mediaUploadReservation, undefined);
});

test('both writers preserve exact unresolved and key-only rows, but do not let them authorize additions', async () => {
  const legacy = [{ seasonKey: 'team-1::player-1', games: 0, totalTimeMs: 'old' },
    { teamId: 'other', playerId: 'p', seasonKey: 'bad', statTotals: null },
    { seasonKey: 'a::b::c' }, { ...seasonPair, seasonKey: 'does-not-match' }];
  for (const projection of [false, true]) {
    const { firestore, ordinary, handler, options } = makeHandler({ seed: {
      [profilePath]: { ...baseProfile({ privacy: 'private', seasons: legacy, gameClips: [] }), parentUserId: 'parent-1' },
      [parentPath]: undefined
    } });
    const profile = baseProfile({ privacy: projection ? 'private' : 'public', gameClips: [],
      seasons: legacy.map(row => Object.fromEntries(Object.entries(row).reverse())) });
    const submit = async (draft, selection) => projection
      ? handler(requestFor(draft, { mutationId: String(draft.seasons.length) }), context())
      : ordinary(ordinaryRequest(draft, (await readOptions(options)).baseline, selection), context());
    const selection = [seasonPair, { savedIndex: 1 }, { savedIndex: 2 }, { savedIndex: 3 }];
    const substitutes = [{ ...legacy[0], games: 1 }, ...legacy.slice(1)];
    await assert.rejects(submit({ ...profile, seasons: substitutes }, selection), { code: 'invalid-argument' });
    await assert.rejects(submit({ ...profile, seasons: [legacy[1], legacy[1]] }, [{ savedIndex: 1 }, { savedIndex: 1 }]),
      { code: 'invalid-argument' });
    await submit(profile, selection);
    assert.deepEqual(firestore.snapshot(profilePath).seasons, legacy);
    await submit({ ...profile, seasons: projection ? [] : legacy.slice(0, 1) }, projection ? [] : [seasonPair]);
    assert.deepEqual(firestore.snapshot(profilePath).seasons, projection ? [] : legacy.slice(0, 1));
  }
});

test('ordinary saver accepts 101 small seasons and does not confuse delimiter-colliding identities', async () => {
  const roles = [{ teamId: 't', playerId: 'x::p' }, { teamId: 't::x', playerId: 'p' },
    ...Array.from({ length: 99 }, (_, i) => ({ teamId: 't', playerId: 'p' + i }))];
  const seed = {
    [parentPath]: { parentOf: roles, parentTeamIds: ['t', 't::x'], parentPlayerKeys: roles.map(row => row.teamId + '::' + row.playerId) },
    'teams/t': {}, 'teams/t::x': {}, ...Object.fromEntries(roles.map(row => ['teams/' + row.teamId + '/players/' + row.playerId, {}]))
  };
  const { firestore, ordinary, options } = makeHandler({ seed });
  const profile = baseProfile({ gameClips: [], seasons: roles.map(row => ({
    ...row, seasonKey: row.teamId + '::' + row.playerId, gamesPlayed: 0, gameClips: []
  })) });
  await ordinary(ordinaryRequest(profile, null, roles), context());
  assert.deepEqual((await readOptions(options)).baseline.selection, roles);
  assert.deepEqual(firestore.snapshot(profilePath).seasons, profile.seasons);
  assert.throws(() => normalizeAthleteProfileProjectionInput(requestFor(profile)), /at most 100 seasons/);
});

test('both save paths validate ten raw clips after create and reject overflow or malformed media without writes', async () => {
  for (const projection of [false, true]) {
    const hooks = {};
    const { firestore, options, ordinary, handler } = makeHandler({ hooks });
    const clips = Array.from({ length: 10 }, (_, i) => ({ title: String(i), url: 'https://example.test/' + i, source: 'external', mediaType: 'link' }));
    const offset = { teamId: seasonPair.teamId, startOffsetMs: 0 };
    const profile = baseProfile({ clips, gameClips: [offset], seasons: [{ ...seasonPair, games: 0, gameClips: [offset] }] });
    const save = async (payload, mutationId, fresh) => projection
      ? handler(requestFor(payload, { mutationId }), context())
      : ordinary(ordinaryRequest(payload, fresh ? null : (await readOptions(options)).baseline), context());
    await save(profile, 'new', true);
    await save({ ...profile, athlete: { headline: 'Edited' } }, 'edit');
    const prior = firestore.snapshot(profilePath), writes = hooks.committedWrites;
    assert.deepEqual(prior.clips, clips);
    const invalid = [
      { clips: [...clips, clips[0]] }, { clips: [{ url: 'file:///tmp/clip' }] },
      ...Object.entries({ mediaType: 'unknown', source: 'unknown', title: 'x'.repeat(161) })
        .map(([key, value]) => ({ clips: [{ ...clips[0], [key]: value }] })),
      { gameClips: [] },
      { gameClips: [{ teamId: 'different' }], seasons: [{ ...seasonPair, gameClips: [{ teamId: 'different' }] }] }
    ];
    for (const bad of invalid) await assert.rejects(save({ ...profile, ...bad }, 'invalid'), { code: 'invalid-argument' });
    assert.equal(hooks.committedWrites, writes);
    assert.deepEqual(firestore.snapshot(profilePath), prior);
  }
});

test('historical projection receipt IDs still replay without writes', async () => {
  for (const [mutationId, digest] of [
    ['__save__', '4c634fe2a2a4c97683268a68dff57d8e066554ab2396444660489c72064f6f19'],
    ['.', '6dd0d64e7f167726467f3bc72daf3787a71a523ac92fd1d7b558d73f1131201c'],
    ['..', '5ae2436e2ef933e5d5b5d4ca4b8b69863757bd490dd289e3c32a52b5456862d0']
  ]) {
    // The old writer accepted these IDs and even historical summary values.
    const profile = baseProfile({ gameClips: [], seasons: [], clips: [], careerSummary: { gamesPlayed: '1' } });
    const request = requestFor(profile, { mutationId });
    const path = 'athleteProfileProjectionMutations/' + digest;
    const receipt = { schema: 'athlete-profile-projection-mutation', version: 1,
      profileId: request.profileId, mutationId, requestHash: request.requestHash };
    const hooks = {};
    const { handler, firestore } = makeHandler({ hooks, seed: {
      [path]: receipt,
      [profilePath]: { ...profile, parentUserId: 'parent-1', profileProjectionSchemaVersion: 1,
        profileProjectionMutationId: mutationId, profileProjectionMutationHash: request.requestHash }
    } });
    assert.equal((await handler(request, context())).profile.profileProjectionMutationId, mutationId);
    assert.equal(hooks.committedWrites, 0);
    assert.deepEqual(firestore.snapshot(path), receipt);
  }
});

test('both writers refuse malformed reservation timestamps and mixed summary edits without writes', async () => {
  for (const projection of [false, true]) {
    const hooks = {};
    const { handler, ordinary, options, firestore } = makeHandler({ hooks });
    const submit = (profile, opened) => projection
      ? handler(requestFor(profile), context()) : ordinary(ordinaryRequest(profile, opened), context());
    for (const audit of [{ createdAt: 'bad' }, { updatedAt: null }, { updatedAt: { seconds: 200, nanoseconds: 0 } }]) {
      const reservation = { parentUserId: 'parent-1', mediaUploadReservation: true, ...audit };
      firestore.reset(profilePath, reservation);
      await assert.rejects(submit(baseProfile(), null), { code: projection ? 'failed-precondition' : 'aborted' });
      assert.deepEqual(firestore.snapshot(profilePath), reservation);
    }
    const stored = { ...baseProfile(), parentUserId: 'parent-1', updatedAt: null };
    firestore.reset(profilePath, stored);
    const opened = (await readOptions(options)).baseline;
    const edit = { ...baseProfile(), athlete: { headline: 'New' } };
    for (const patch of [
      { careerSummary: { gamesPlayed: { value: 5 } } },
      { seasons: [{ ...edit.seasons[0], totalTimeMs: 'bad' }] },
      ...['startMs', 'endMs'].map(key => {
        const clips = [{ ...edit.gameClips[0], [key]: 'bad' }];
        return { gameClips: clips, seasons: [{ ...edit.seasons[0], gameClips: clips }] };
      })
    ]) {
      await assert.rejects(submit({ ...edit, ...patch }, opened), { code: 'invalid-argument' });
      assert.deepEqual(firestore.snapshot(profilePath), stored);
    }
    assert.equal(hooks.committedWrites || 0, 0);
  }
});

test('ordinary limited saves preserve unknown career fields and keep proofs out of storage', async t => {
  const { summarizeAthleteProfileCareer } = await import('../../js/athlete-profile-utils.js');
  const pairs = [seasonPair, { teamId: 'team-2', playerId: 'player-2' }];
  const inventory = [{ sourceStatus: 'completed' }];
  const limited = (pair, fields) => ({
    ...pair, gamesPlayed: 1, gameClips: [], ...fields,
    statEvidence: { scope: 'public-games', visibility: 'public', complete: false, readComplete: true,
      ...(fields.playingTimeComplete === false && { omittedOrIncompleteStatKeys: ['H'] }) }
  });
  const unknown = limited(pairs[0], { totalTimeMs: null, playingTimeComplete: false, statTotals: {} });
  const known = limited(pairs[1], { totalTimeMs: 0, statTotals: { H: 0 } });
  const withProof = row => ({ ...row, statEvidence: { ...row.statEvidence, publicManifest: {
    teamId: row.teamId, playerId: row.playerId, readComplete: true, games: inventory
  } } });

  const cases = [
    ['career minutes', input => Object.assign(input.profile.careerSummary, { totalMinutes: 0, playingTimeComplete: true })],
    ['career total', input => { input.profile.careerSummary.statTotals.H = 0; }],
    ['career average', input => { input.profile.careerSummary.statAverages.H = '0.0'; }],
    ['career proof', input => { input.profile.careerSummary.statEvidence = withProof(known).statEvidence; }],
    ['season minutes', input => { input.profile.seasons.find(row => row.teamId === unknown.teamId).totalTimeMs = 0; }, true],
    ['season total', input => { input.profile.seasons.find(row => row.teamId === unknown.teamId).statTotals.H = 0; }, true],
    ['known zero']
  ];
  for (const keepA of [true, false]) for (const reverse of [false, true]) {
    for (const [name, corrupt, changesA] of cases) {
      if (keepA && changesA) continue;
      await t.test(name + '; ' + (keepA ? 'keep' : 'refresh') + ' A; ' + (reverse ? 'B first' : 'A first'), async () => {
        const a = corrupt ? unknown : limited(pairs[0], { totalTimeMs: 0, statTotals: {} });
        const b = corrupt ? { ...known, totalTimeMs: 60_000, statTotals: { H: 2 } } : known;
        const initial = baseProfile({ seasons: [a], gameClips: [], careerSummary: summarizeAthleteProfileCareer([a]) });
        const reads = [];
        const hooks = { read(ref) { reads.push(ref.path); return ref.get(); } };
        const { firestore, ordinary, options } = makeHandler({
          hooks, loadPublicManifest: async () => inventory,
          seed: { [profilePath]: { ...initial, parentUserId: 'parent-1' }, [parentPath]: { parentOf: pairs },
            'teams/team-1': { isPublic: true }, 'teams/team-2': { isPublic: true }, 'teams/team-2/players/player-2': {} }
        });
        const { baseline } = await readOptions(options);
        const before = await firestore.doc(profilePath).get();
        const selected = reverse ? [b, a] : [a, b];
        const careerSummary = summarizeAthleteProfileCareer(selected);
        const save = ordinaryRequest({
          ...initial, seasons: selected.map(row => row === a && keepA ? row : withProof(row)), careerSummary
        }, baseline, reverse ? [...pairs].reverse() : pairs);

        if (corrupt) {
          const bad = structuredClone(save);
          corrupt(bad);
          const originalBad = structuredClone(bad);
          await assert.rejects(ordinary(bad, context()), { code: 'invalid-argument' });
          assert.deepEqual(bad, originalBad);
          assert.deepEqual((await firestore.doc(profilePath).get()).updateTime, before.updateTime);
          assert.deepEqual(firestore.snapshot(profilePath), before.data());
          assert.equal(hooks.committedWrites || 0, 0);
        }
        const originalSave = structuredClone(save);
        reads.length = 0;
        assert.deepEqual(await ordinary(save, context()), { profileId: 'profile-1' });
        assert.equal(hooks.committedWrites, 2);
        assert.deepEqual(save, originalSave);
        const stored = firestore.snapshot(profilePath);
        assert.deepEqual(stored.seasons, selected);
        assert.deepEqual(stored.careerSummary, summarizeAthleteProfileCareer(stored.seasons));
        assert.equal(stored.careerSummary.statEvidence.publicManifest, undefined);
        assert.ok(stored.seasons.every(row => !Object.hasOwn(row.statEvidence, 'publicManifest')));
        if (keepA) assert.ok(!reads.some(path => path === 'teams/team-1' || path.startsWith('teams/team-1/')));
        if (!corrupt) {
          assert.equal(stored.careerSummary.totalMinutes, 0);
          assert.equal(stored.careerSummary.statTotals.H, 0);
          assert.equal(stored.careerSummary.statAverages.H, '0.0');
        }
      });
    }
  }
});

test('ordinary saves validate career evidence for retained limited seasons', async t => {
  const { summarizeAthleteProfileCareer } = await import('../../js/athlete-profile-utils.js');
  const limited = { ...seasonPair, gamesPlayed: 1, gameClips: [], totalTimeMs: null,
    playingTimeComplete: false, statTotals: {},
    statEvidence: { scope: 'public-games', visibility: 'public', complete: false, readComplete: true,
      omittedOrIncompleteStatKeys: ['H'] } };
  const sibling = { teamId: 'team-2', playerId: 'player-2', gamesPlayed: 1, gameClips: [],
    totalTimeMs: 60_000, statTotals: { H: 2 } };
  for (const refreshSibling of [false, true]) {
    await t.test(refreshSibling ? 'refresh canonical sibling' : 'keep all seasons', async () => {
      const initial = baseProfile({ seasons: [limited, sibling], gameClips: [],
        careerSummary: summarizeAthleteProfileCareer([limited, sibling]) });
      const reads = [];
      const hooks = { read(ref) { reads.push(ref.path); return ref.get(); } };
      const { firestore, ordinary, options } = makeHandler({ hooks,
        loadPublicManifest: async () => assert.fail('Exact keeps must not load a public manifest'),
        seed: { [profilePath]: { ...initial, parentUserId: 'parent-1' },
          [parentPath]: { parentOf: [seasonPair, sibling].map(({ teamId, playerId }) => ({ teamId, playerId })),
            parentTeamIds: [sibling.teamId], parentPlayerKeys: ['team-2::player-2'] },
          'teams/team-2': {}, 'teams/team-2/players/player-2': {} }
      });
      const { baseline } = await readOptions(options);
      const before = await firestore.doc(profilePath).get();
      const seasons = [limited, refreshSibling ? { ...sibling, statTotals: { H: 5 } } : sibling];
      const careerSummary = summarizeAthleteProfileCareer(seasons);
      const save = ordinaryRequest({ ...initial, athlete: { headline: 'Updated' }, seasons, careerSummary }, baseline,
        seasons.map(({ teamId, playerId }) => ({ teamId, playerId })));

      for (const patch of [
        { totalMinutes: 0, playingTimeComplete: true },
        { statTotals: { H: 0 } },
        { statAverages: { H: '0.0' } },
        { statEvidence: { complete: true } },
        { statEvidence: { ...careerSummary.statEvidence, publicManifest: {} } }
      ]) {
        const bad = { ...save, profile: { ...save.profile, careerSummary: { ...careerSummary, ...patch } } };
        await assert.rejects(ordinary(bad, context()), { code: 'invalid-argument' });
        assert.equal(hooks.committedWrites || 0, 0);
        const after = await firestore.doc(profilePath).get();
        assert.deepEqual(after.updateTime, before.updateTime);
        assert.deepEqual(after.data(), before.data());
      }

      reads.length = 0;
      assert.deepEqual(await ordinary(save, context()), { profileId: 'profile-1' });
      const stored = firestore.snapshot(profilePath);
      assert.equal(stored.athlete.headline, 'Updated');
      assert.deepEqual(stored.seasons, seasons);
      assert.deepEqual(stored.careerSummary, careerSummary);
      assert.ok(!reads.some(path => path === 'teams/team-1' || path.startsWith('teams/team-1/')));
      assert.equal(reads.includes('teams/team-2'), refreshSibling);
    });
  }
});

test('reservation options expose only exact owner creation evidence, independently of season access', async () => {
  const profileId = 'profile-🏀', request = { profileId, reservation: true };
  const empty = { parentUserId: 'owner', mediaUploadReservation: true };
  const time = new Timestamp(9, 123);
  let data = empty, reads = 0, override = {}, account = {}, afterRead = {};
  const headers = new Map();
  const createTime = { seconds: 10, nanoseconds: 0 };
  const updateTime = { seconds: 10, nanoseconds: 999999999 };
  const options = createAthleteSeasonOptionsHandler({
    HttpsError, loadPublicManifest: assert.fail,
    auth: { async getUser(uid) {
      if (account.code) throw account;
      return { uid, ...account };
    } },
    firestore: {
      doc: path => path,
      runTransaction(run, config) {
        assert.deepEqual(config, { readOnly: true });
        return run({ get(path) {
          assert.equal(path, 'athleteProfiles/' + profileId);
          reads++;
          account = afterRead;
          if (override.error) throw new Error();
          return { id: profileId, exists: !!data, data: () => data, createTime, updateTime, ...override };
        } });
      }
    }
  });
  const read = (input = request, uid = 'owner') => options(input, {
    auth: uid && { uid, token: { admin: true } }, rawRequest: { res: { setHeader: headers.set.bind(headers) } }
  });
  for (const input of [null, [], { reservation: true }, ...[false, 1, 'true', null].map(reservation =>
    ({ profileId, reservation })), ...['', '/', '.', '..', '__id__', 1, '🏀'.repeat(376)].map(profileId =>
    ({ ...request, profileId })), { ...request, editor: true }, { ...request, manifestFor: {} }, { ...request, extra: 1 }]) {
    await assert.rejects(read(input), { code: 'invalid-argument' });
  }
  assert.equal(reads, 0);
  for (const audit of [{}, { updatedAt: time }, { createdAt: time }, { updatedAt: time, createdAt: time }]) {
    for (const privacy of [{}, { privacy: 'private' }]) {
      data = { ...empty, ...audit, ...privacy };
      for (const emailVerified of [true, false]) {
        account = { emailVerified };
        const before = reads;
        assert.deepEqual(await read(), { profileId, createTime });
        assert.equal(reads, before + 1);
        assert.equal(headers.get('Cache-Control'), 'private, no-store, max-age=0');
      }
    }
  }
  for (const nanoseconds of [1, 999999999]) {
    override = { createTime: { seconds: 10, nanoseconds } };
    assert.deepEqual(await read(), { profileId, createTime: override.createTime });
  }
  for (override of [{ error: true }, { exists: undefined }, { data: () => null }, { id: undefined }, { id: 'other' },
    { createTime: null }, { updateTime: null }, { createTime: updateTime, updateTime: createTime },
    ...[1.5, 2 ** 53].map(seconds => ({ createTime: { seconds, nanoseconds: 0 } })),
    ...[-1, 0.5, 1e9].map(nanoseconds => ({ createTime: { seconds: 10, nanoseconds } }))]) {
    await assert.rejects(read(), { code: 'unavailable' });
  }
  const denial = { code: 'permission-denied', message: 'No owned media reservation at this ID.', details: undefined };
  for (const uid of ['coach', 'assistant', 'parent', 'second-parent', 'player', 'helper', 'other-coach',
    'newcomer', 'admin', 'volunteer', 'scorekeeper']) await assert.rejects(read(request, uid), denial);
  for (data of [null, { parentUserId: 'owner' }, ...[{ mediaUploadReservation: false }, { privacy: null },
    { privacy: 'public' }, { createdAt: {} }, { updatedAt: 0 }, { mediaHold: false }, { extra: null },
    { athlete: {} }, { seasons: [] }, { profileProjectionSchemaVersion: 1 }].map(fields => ({ ...empty, ...fields }))]) {
    await assert.rejects(read(), denial);
  }
  data = empty;
  override = {};
  await assert.rejects(read(request, null), { code: 'unauthenticated' });
  for (const [state, code] of [[{ disabled: true }, 'permission-denied'],
    [{ code: 'auth/user-not-found' }, 'unauthenticated'], [{ code: 'offline' }, 'unavailable']]) {
    account = state;
    await assert.rejects(read(), { code });
    account = {};
    afterRead = state;
    await assert.rejects(read(), { code });
  }
});
