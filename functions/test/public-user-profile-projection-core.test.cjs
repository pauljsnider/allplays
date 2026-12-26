'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildPublicProfileStaffMembershipId,
  buildPublicProfileUserSourceKey,
  buildPublicUserProfileProjection,
  buildTeamStaffMembershipKey,
  derivePublicProfileTeamIds,
  hashPublicProfileEmail,
  isValidPublicProfileTeamId,
  isPublicProfileAuthUserNotFound
} = require('../public-user-profile-projection-core.cjs');

test('builds stable opaque staff membership ids from normalized team and user identity', () => {
  const membershipId = buildPublicProfileStaffMembershipId(' team-1 ', ' user-1 ');
  assert.match(membershipId, /^[a-f0-9]{64}$/);
  assert.equal(
    membershipId,
    buildPublicProfileStaffMembershipId('team-1', 'user-1')
  );
  assert.notEqual(
    membershipId,
    buildPublicProfileStaffMembershipId('team-2', 'user-1')
  );
});

test('combines server-managed parent, coach, and resolved staff teams', () => {
  assert.deepEqual(
    derivePublicProfileTeamIds({
      parentOf: [{ teamId: 'team-parent' }, { teamId: 'team-shared' }],
      parentTeamIds: ['team-shared'],
      coachOf: ['team-coach-of', 'team-shared']
    }, ['team-coach', 'team-parent']),
    ['team-parent', 'team-shared', 'team-coach-of', 'team-coach']
  );
});

test('keeps valid legacy team ids while rejecting invalid Firestore document ids', () => {
  assert.deepEqual(
    derivePublicProfileTeamIds({
      parentTeamIds: [
        'legacy team 1',
        'équipe-2',
        'invalid/path',
        '.',
        '..',
        '__reserved__'
      ]
    }, ['staff-team']),
    ['legacy team 1', 'équipe-2', 'staff-team']
  );
  assert.equal(isValidPublicProfileTeamId('a'.repeat(1500)), true);
  assert.equal(isValidPublicProfileTeamId('é'.repeat(751)), false);
});

test('distinguishes missing Auth users from retryable Auth failures', () => {
  assert.equal(isPublicProfileAuthUserNotFound({ code: 'auth/user-not-found' }), true);
  assert.equal(isPublicProfileAuthUserNotFound({ code: 'user-not-found' }), true);
  assert.equal(isPublicProfileAuthUserNotFound({ code: 'auth/internal-error' }), false);
  assert.equal(isPublicProfileAuthUserNotFound(new Error('network unavailable')), false);
});

test('uses Firebase Auth identity when a legacy user profile has only an email', () => {
  const projection = buildPublicUserProfileProjection({
    email: 'tim@example.com'
  }, {
    trustedEmail: 'Tim@Example.com',
    trustedDisplayName: 'Tim Coach',
    trustedPhotoUrl: 'https://lh3.googleusercontent.com/a/tim-avatar',
    discoveryTeamIds: ['team-coach']
  });

  assert.deepEqual(projection, {
    displayName: 'Tim Coach',
    fullName: 'Tim Coach',
    photoUrl: 'https://lh3.googleusercontent.com/a/tim-avatar',
    discoveryTeamIds: ['team-coach'],
    emailHash: hashPublicProfileEmail('tim@example.com')
  });
});

test('projects only fields accepted by public profile security rules', () => {
  const projection = buildPublicUserProfileProjection({
    email: 'parent@example.com',
    profileName: 'Private profile label'
  });

  assert.deepEqual(
    Object.keys(projection).sort(),
    ['discoveryTeamIds', 'displayName', 'emailHash', 'fullName', 'photoUrl']
  );
});

test('prefers private presentation fields over Auth fallbacks', () => {
  const privatePhoto = 'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/user-photos%2Fbrian.jpg?alt=media';
  const projection = buildPublicUserProfileProjection({
    email: 'parent@example.com',
    fullName: 'Brian Parent',
    photoUrl: privatePhoto,
    parentTeamIds: ['team-parent']
  }, {
    trustedDisplayName: 'Auth Name',
    trustedPhotoUrl: 'https://lh3.googleusercontent.com/a/auth-avatar',
    discoveryTeamIds: ['team-staff']
  });

  assert.equal(projection.displayName, 'Brian Parent');
  assert.equal(projection.fullName, 'Brian Parent');
  assert.equal(projection.photoUrl, privatePhoto);
  assert.deepEqual(projection.discoveryTeamIds, ['team-parent', 'team-staff']);
});

test('normalizes arbitrary tracking hosts, attacker storage buckets, credentials, and unsupported schemes to null', () => {
  const unsafeUrls = [
    'https://tracker.evil.example/avatar.png',
    'https://firebasestorage.googleapis.com/v0/b/attacker-project.firebasestorage.app/o/user-photos%2F1.jpg?alt=media',
    'https://storage.googleapis.com/attacker-project.firebasestorage.app/1.jpg',
    'https://user:pass@allplays.ai/img/a.png',
    'https://allplays.ai:8443/img/a.png',
    'http://allplays.ai/img/a.png',
    'javascript:alert(1)',
    'not-a-url'
  ];

  for (const unsafeUrl of unsafeUrls) {
    const projection = buildPublicUserProfileProjection(
      { email: 'parent@example.com', photoUrl: unsafeUrl },
      { trustedPhotoUrl: 'https://lh3.googleusercontent.com/a/fallback' }
    );
    assert.equal(projection.photoUrl, null, `expected null for ${unsafeUrl}`);
  }

  const approvedUrls = [
    'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/user-photos%2Fp.jpg?alt=media',
    'https://firebasestorage.googleapis.com/v0/b/game-flow-img.firebasestorage.app/o/user-photos%2Fp.jpg?alt=media',
    'https://storage.googleapis.com/game-flow-c6311.firebasestorage.app/user-photos/p.jpg',
    'https://lh3.googleusercontent.com/a/google-photo',
    'https://allplays.ai/img/logo.png'
  ];
  for (const approvedUrl of approvedUrls) {
    const projection = buildPublicUserProfileProjection({ email: 'parent@example.com', photoUrl: approvedUrl });
    assert.equal(projection.photoUrl, approvedUrl);
  }
});

test('normalizes staff membership keys so unrelated team edits do not resync profiles', () => {
  const before = {
    ownerId: 'owner-1',
    adminEmails: ['Coach@Example.com', 'assistant@example.com'],
    name: 'Old name'
  };
  const after = {
    ownerId: 'owner-1',
    adminEmails: ['assistant@example.com', 'coach@example.com'],
    name: 'New name'
  };

  assert.equal(buildTeamStaffMembershipKey(before), buildTeamStaffMembershipKey(after));
  assert.notEqual(
    buildTeamStaffMembershipKey(before),
    buildTeamStaffMembershipKey({ ...after, adminEmails: ['assistant@example.com'] })
  );
});

test('ignores unrelated user activity when deciding whether to refresh a profile', () => {
  const before = {
    email: 'parent@example.com',
    fullName: 'Parent One',
    parentTeamIds: ['team-1'],
    lastLogin: 'old'
  };
  const after = {
    ...before,
    lastLogin: 'new',
    chatLastRead: { 'team-1': 'now' }
  };

  assert.equal(buildPublicProfileUserSourceKey(before), buildPublicProfileUserSourceKey(after));
  assert.notEqual(
    buildPublicProfileUserSourceKey(before),
    buildPublicProfileUserSourceKey({ ...after, parentTeamIds: ['team-1', 'team-2'] })
  );
  assert.notEqual(
    buildPublicProfileUserSourceKey(before),
    buildPublicProfileUserSourceKey({ ...after, coachOf: ['team-coach'] })
  );
});

test('detects clearing a legacy untrusted private avatar', () => {
  assert.notEqual(
    buildPublicProfileUserSourceKey({ photoUrl: 'https://unapproved.example/avatar.png' }),
    buildPublicProfileUserSourceKey({ photoUrl: '' })
  );
});
