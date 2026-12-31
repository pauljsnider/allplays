import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, getDocFromServer, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

const firestoreRules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const storageRules = readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8');
const dbSource = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');

describe('staged verified-email policy rules', () => {
  it('defines a shared observe/enforce policy and retains explicit account-bootstrap exceptions', () => {
    expect(firestoreRules).toContain('function isVerifiedForSensitiveWrite()');
    expect(firestoreRules).toContain("get(policyPath).data.get('mode', 'observe') != 'enforce'");
    expect(firestoreRules).toContain('match /securityPolicies/{policyId}');
    expect(firestoreRules).toContain('allow create: if isVerifiedForSensitiveWrite() &&\n                       request.resource.data.ownerId == request.auth.uid &&\n                       !(\'athleteProfilesEnabled\' in request.resource.data) &&\n                       hasNoClientCalendarCredentialFields(request.resource.data);');
    expect(firestoreRules).toContain('allow create: if isVerifiedForSensitiveWrite() &&\n                           canAccessChatConversation');
    const nestedChat = firestoreRules.slice(
      firestoreRules.indexOf('match /chatMessages/{messageId} {', firestoreRules.indexOf('match /chatConversations/{conversationId} {')),
      firestoreRules.indexOf('// Server-only dedup log')
    );
    const nestedUpdates = nestedChat.match(/allow update: if [^;]+;/g) ?? [];
    expect(nestedUpdates).toHaveLength(3);
    for (const update of nestedUpdates) {
      expect(update).toContain('allow update: if isVerifiedForSensitiveWrite() &&');
      expect(update).toContain('canAccessChatConversation(teamId, conversationId, parentConversationData())');
    }
    expect(firestoreRules).toContain('allow delete: if (resource == null && isOwnRsvpNoteId() && isParentForTeam(teamId)) ||\n                           (isVerifiedForSensitiveWrite() &&');
    expect(firestoreRules).toContain('allow create: if isGlobalAdmin() ||\n                    (isOwner(userId) && isOwnerUserCreatePayloadValid(request.resource.data));');
    expect(firestoreRules).toContain('allow create: if isVerifiedForSensitiveWrite() &&\n                       ((isGlobalAdmin() && isPublicUserProfilePayloadValid');
    expect(dbSource).toContain("console.warn('[public-user-profile] Presentation sync deferred:', error);");
    expect(dbSource).toContain("console.warn('[public-user-profile] Trusted projection sync deferred:', callableError);");
    expect(storageRules).toContain('function isVerifiedForSensitiveWrite()');
  });

  it('requires a verified claim whenever a team email supplies manager authority', () => {
    expect(firestoreRules).toContain("request.auth.token.get('email_verified', false) == true &&\n             team.get('ownerId', '') == ''");
    expect(firestoreRules).toContain("request.auth.token.get('email_verified', false) == true &&\n             adminEmails is list");
    expect(storageRules).toContain("request.auth.token.get('email_verified', false) == true &&\n          team.get('ownerId', '') == ''");
    expect(storageRules).toContain("request.auth.token.get('email_verified', false) == true &&\n          request.auth.token.email.lower() in team.get('adminEmails', [])");
  });

  it('gates every direct auth-only write rule except mixed invite redemption/revocation', () => {
    const directSignedInWriteLines = firestoreRules.split('\n')
      .filter((line) => /allow\s+(?:create|update|delete|write|create, update|update, delete).*isSignedIn\(\)/.test(line.trim()));
    expect(directSignedInWriteLines).toEqual([
      '      allow update: if isSignedIn() &&'
    ]);
    expect(firestoreRules).toContain('isParentInviteRedemptionUpdate() ||');
    expect(firestoreRules).toContain('isHouseholdInviteRedemptionUpdate() ||');
    expect(firestoreRules).toContain('isStandardAccessCodeRedemptionUpdate() ||');
  });

  const hasEmulatorHosts = Boolean(
    process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_STORAGE_EMULATOR_HOST
  );
  it('requires both emulator hosts in the storage rules CI lifecycle', () => {
    if (process.env.npm_lifecycle_event === 'test:storage-rules:ci') {
      expect(hasEmulatorHosts).toBe(true);
    }
  });

  describe.skipIf(!hasEmulatorHosts)(
    'rules-engine enforcement coverage',
    () => {
      let testEnv;

      beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
          projectId: 'demo-allplays',
          firestore: { rules: firestoreRules },
          storage: { rules: storageRules }
        });
      }, 30_000);

      beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.clearStorage();
        await testEnv.withSecurityRulesDisabled(async (context) => {
          const db = context.firestore();
          await setDoc(doc(db, 'teams/team-a'), {
            ownerId: 'owner-a',
            adminEmails: [],
            isPublic: true
          });
          await setDoc(doc(db, 'securityPolicies/verifiedEmail'), {
            mode: 'observe',
            exemptUserIds: []
          });
        });
      });

      afterAll(async () => {
        await testEnv?.cleanup();
      });

      async function setPolicy(mode, exemptUserIds = []) {
        await testEnv.withSecurityRulesDisabled(async (context) => {
          await setDoc(doc(context.firestore(), 'securityPolicies/verifiedEmail'), { mode, exemptUserIds });
        });
      }

      function user(uid, { verified = false, email = `${uid}@example.com`, claimExempt = false } = {}) {
        const claims = { email_verified: verified, email_verification_exempt: claimExempt };
        if (email) claims.email = email;
        return testEnv.authenticatedContext(uid, claims);
      }

      describe('exact-document Final recap storage contract', () => {
        const teams = ['recap-source', 'recap-mirror'];
        const games = ['source-final', 'mirror-final'];
        const paths = teams.map((team, i) => `teams/${team}/games/${games[i]}`);
        const decoys = games.map(game => `teams/recap-decoy/games/${game}`);
        const uid = 'recap-actor';
        const email = 'Recap.Actor@example.test';
        const lower = email.toLowerCase();
        const editedSummary = 'Résumé 🏀\nFinal whistle';
        const operations = [
          { label: 'edit', summary: editedSummary, at: '2026-01-02T03:04:05.678Z' },
          { label: 'clear', summary: '', at: '2026-01-03T04:05:06.789Z' }
        ];
        const rowTimeout = 30_000;
        const privateTeam = { isPublic: false, ownerId: 'fixture-owner', adminEmails: [] };
        const parent = (...sides) => ({ parentTeamIds: sides.map(side => teams[side]) });

        async function seed({
          side = 0, peerSummary, team = {}, peerTeam = {}, profile = {}, game = {}, missing = false
        } = {}) {
          await setPolicy('enforce');
          const pair = teams.map((teamId, i) => ({
            type: 'game', status: 'completed', liveStatus: 'final', visibility: 'private',
            date: Timestamp.fromMillis(1767225600000), isHome: i === 0,
            scoreOrientation: i === 0 ? 'venue' : 'team-opponent',
            ...(i === 0 ? { awayScore: 7 } : { homeScore: 7, awayScore: 0 }),
            opponentStats: { totals: { points: i + 7 } },
            notes: `Game notes ${i}`, completedBy: `fixture-staff-${i}`,
            completedAt: Timestamp.fromMillis(1767229200000 + i),
            metadata: { revision: i, tags: ['fixture', games[i]] },
            sharedScheduleId: 'linked-final', tournamentId: 'fixture-event',
            sharedScheduleOpponentTeamId: teams[1 - i], sharedScheduleOpponentGameId: games[1 - i],
            opponentTeamId: teams[1 - i],
            ...(i === 1 ? { sharedScheduleSourceTeamId: teams[0] } : {}),
            ...(i === side ? { summary: 'Existing recap', ...game }
              : peerSummary === undefined ? {} : { summary: peerSummary })
          }));
          const expected = {
            [paths[0]]: pair[0], [paths[1]]: pair[1],
            [decoys[0]]: { ...pair[0], summary: 'Decoy source' },
            [decoys[1]]: { ...pair[1], summary: 'Decoy mirror' },
            'organizations/fixture-org/sharedGames/linked-final': { ...pair[0], summary: 'Organization recap' },
            'tournaments/fixture-event/sharedGames/linked-final': { ...pair[1], summary: 'Tournament recap' },
            ...Object.fromEntries(paths.map((path, i) => [
              `${path}/coachNotes/main`, { text: `Coaching note ${i}`, updatedAt: pair[i].completedAt }
            ]))
          };
          if (missing) expected[paths[side]] = undefined;
          await testEnv.withSecurityRulesDisabled(async context => {
            const db = context.firestore();
            const records = {
              ...expected,
              [`teams/${teams[side]}`]: { ...privateTeam, ...team },
              [`teams/${teams[1 - side]}`]: { ...privateTeam, ...peerTeam },
              'teams/recap-decoy': { ...privateTeam, ownerId: uid },
              [`users/${uid}`]: { isAdmin: false, ...profile }
            };
            for (const [path, data] of Object.entries(records)) {
              if (data !== undefined) {
                await setDoc(doc(db, path), Object.fromEntries(
                  Object.entries(data).filter(([, value]) => value !== undefined)
                ));
              }
            }
          });
          return expected;
        }

        async function inspect(expected, operation) {
          await testEnv.withSecurityRulesDisabled(async context => {
            const db = context.firestore();
            await Promise.all(Object.entries(expected).map(async ([path, data]) => {
              const snapshot = await getDocFromServer(doc(db, path));
              const location = `${operation}: ${path}`;
              expect(snapshot.exists(), location).toBe(data !== undefined);
              expect(snapshot.data(), location).toStrictEqual(data);
            }));
          });
        }

        async function attempt(ref, expected, { label, summary, at }, allowed = false) {
          const phase = `${label} ${ref.path}`;
          await inspect(expected, `before ${phase}`);
          const request = updateDoc(ref, {
            summary, summaryUpdatedAt: new Date(at), summaryUpdatedBy: uid
          });
          if (allowed) {
            await request;
            expected = {
              ...expected,
              [ref.path]: {
                ...expected[ref.path], summary: label === 'clear' ? '' : editedSummary,
                summaryUpdatedAt: Timestamp.fromDate(new Date(at)), summaryUpdatedBy: uid
              }
            };
          } else {
            await expect(request, phase).rejects.toMatchObject({ code: 'permission-denied' });
          }
          await inspect(expected, `after ${phase}`);
          return expected;
        }

        async function editAndClear(db, path, before) {
          const afterEdit = await attempt(doc(db, path), before, operations[0], true);
          const reopened = await getDocFromServer(doc(db, path));
          expect(reopened.exists(), path).toBe(true);
          expect(reopened.data(), path).toStrictEqual(afterEdit[path]);
          return attempt(reopened.ref, afterEdit, operations[1], true);
        }

        async function refuseBoth(ref, before) {
          for (const operation of operations) await attempt(ref, before, operation);
        }

        const sides = [{ side: 0, name: 'source' }, { side: 1, name: 'mirror' }];
        it.each(sides.flatMap(({ side, name }) => [
          { side, name, peer: 'absent', peerSummary: undefined },
          { side, name, peer: 'null', peerSummary: null },
          { side, name, peer: 'populated', peerSummary: 'Peer recap' }
        ]))('one-side UID owner: $name edit and clear; $peer peer recap; refuse peer writes',
          async ({ side, peerSummary }) => {
            const before = await seed({ side, peerSummary, team: { ownerId: uid }, profile: parent(1 - side) });
            const db = user(uid, { email: '' }).firestore();
            const peer = doc(db, paths[1 - side]);
            expect((await getDocFromServer(peer)).exists()).toBe(true);
            await refuseBoth(peer, before);
            await editAndClear(db, paths[side], before);
          }, rowTimeout);

        it.each(sides)('both-side UID owner: $name then peer edit and clear independently', async ({ side }) => {
          const owned = { ownerId: uid };
          const before = await seed({ side, peerSummary: 'Peer recap', team: owned, peerTeam: owned });
          const db = user(uid).firestore();
          const after = await editAndClear(db, paths[side], before);
          await editAndClear(db, paths[1 - side], after);
        }, rowTimeout);

        const adminList = value => ({ adminEmails: [value] });
        const legacyEmails = [
          ['ownerEmail', { ownerEmail: email }],
          ['ownerEmailLower', { ownerEmailLower: lower }],
          ['consistent owner emails', { ownerEmail: email, ownerEmailLower: lower }]
        ];
        it.each([
          { grant: 'unverified UID owner', team: { ownerId: uid }, verified: false },
          { grant: 'unverified global admin', profile: { isAdmin: true }, verified: false },
          { grant: 'global admin without an email claim', profile: { isAdmin: true }, verified: false, noEmail: true },
          ...[email, lower].flatMap((value, variant) => ['', ' '].flatMap(left => ['', ' '].map(right => ({
            grant: `admin email case ${variant}, left ${left.length}, right ${right.length}`,
            team: adminList(left + value + right)
          })))),
          ...legacyEmails.flatMap(([grant, fields]) => [
            { grant: `${grant}, absent owner ID`, team: { ...fields, ownerId: undefined } },
            { grant: `${grant}, empty owner ID`, team: { ...fields, ownerId: '' } }
          ])
        ])('$grant: allow edit and clear', async ({ team = {}, profile, verified = true, noEmail }) => {
          const before = await seed({ team, profile });
          await editAndClear(user(uid, { verified, email: noEmail ? '' : email }).firestore(), paths[0], before);
        }, rowTimeout);

        it.each([
          { role: 'unverified admin email', team: adminList(email), verified: false },
          { role: 'unverified legacy owner email', team: { ownerId: '', ownerEmail: email }, verified: false },
          { role: 'profile-only email', team: adminList(email), profile: { email }, authEmail: '' },
          { role: 'stale profile email', team: adminList(email), profile: { email }, authEmail: 'new@example.test' },
          { role: 'two-space email padding', team: adminList(`  ${email}`) },
          { role: 'tab email padding', team: adminList(`\t${email}`) },
          { role: 'different email casing', team: adminList(email.toUpperCase()) },
          { role: 'malformed legacy owner email', team: { ownerId: '', ownerEmail: 123, ownerEmailLower: lower } },
          { role: 'conflicting legacy owner emails', team: { ownerId: '', ownerEmail: email, ownerEmailLower: 'other@example.test' } },
          { role: 'legacy email with a different owner ID', team: { ownerEmail: email } },
          { role: 'other-team coach', peerTeam: { ownerId: uid } },
          { role: 'title-only coach', profile: { role: 'coach' } },
          { role: 'parent of one side', profile: parent(0), readable: true },
          { role: 'parent of both sides', profile: parent(0, 1), readable: true },
          { role: 'player', profile: { role: 'player' } },
          { role: 'newcomer' },
          { role: 'signed-out visitor', signedOut: true },
          ...['scorekeeping', 'streaming', 'videography'].map(permission => ({
            role: `selected ${permission} helper`, readable: true,
            team: { teamPermissions: { [permission]: { mode: 'selected', memberIds: [uid] } } }
          })),
          { role: 'authorized official', game: { officiatingAuthorizedUserIds: [uid] }, readable: true }
        ])('$role: refuse edit and clear', async ({
          team, peerTeam, profile, game, verified = true, authEmail = email, signedOut, readable
        }) => {
          const before = await seed({ team, peerTeam, profile, game });
          const context = signedOut ? testEnv.unauthenticatedContext() : user(uid, { verified, email: authEmail });
          const ref = doc(context.firestore(), paths[0]);
          if (readable) {
            expect((await getDocFromServer(ref)).exists(), ref.path).toBe(true);
          } else {
            await expect(getDocFromServer(ref), ref.path).rejects.toMatchObject({ code: 'permission-denied' });
          }
          await refuseBoth(ref, before);
        }, rowTimeout);

        it('selected streaming helper on a shareable Final: refuse edit and clear', async () => {
          const before = await seed({
            team: { teamPermissions: { streaming: { mode: 'selected', memberIds: [uid] } } }
          });
          const db = user(uid).firestore();
          const path = `teams/${teams[0]}/games/shareable-final`;
          const game = { ...before[paths[0]], visibility: 'public', shareable: true };
          await testEnv.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), path), game));
          const ref = doc(db, path);
          expect((await getDocFromServer(ref)).exists(), ref.path).toBe(true);
          await refuseBoth(ref, { ...before, [path]: game });
        }, rowTimeout);

        it.each([
          { protection: 'Diamond v2', game: { trackingEngine: 'diamond-v2' } },
          { protection: 'badge', game: { badgeScoreControl: true } }
        ])('$protection Final: refuse owner edit and clear', async ({ game }) => {
          const before = await seed({ team: { ownerId: uid }, game });
          const ref = doc(user(uid).firestore(), paths[0]);
          expect((await getDocFromServer(ref)).exists(), ref.path).toBe(true);
          await refuseBoth(ref, before);
        }, rowTimeout);

        it.each(['never created', 'deleted after read', 'grant revoked after read'])(
          '%s: refuse exact update without recreation or partial write', async interruption => {
            const side = 1;
            const missing = interruption === 'never created';
            const before = await seed({ side, missing, team: { ownerId: uid }, profile: parent(side) });
            const ref = doc(user(uid).firestore(), paths[side]);
            if (!missing) {
              expect((await getDocFromServer(ref)).data(), ref.path).toStrictEqual(before[ref.path]);
              await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                if (interruption === 'deleted after read') {
                  await deleteDoc(doc(db, ref.path));
                  before[ref.path] = undefined;
                } else {
                  await updateDoc(doc(db, `teams/${teams[side]}`), { ownerId: 'fixture-owner' });
                }
              });
              if (interruption === 'grant revoked after read') {
                expect((await getDocFromServer(ref)).exists(), ref.path).toBe(true);
              }
            }
            await refuseBoth(ref, before);
          }, rowTimeout);
      });

      it('preserves current authenticated writes in observe mode', async () => {
        const context = user('owner-a');
        await assertSucceeds(setDoc(doc(context.firestore(), 'teams/observe-team'), { ownerId: 'owner-a' }));
        await assertSucceeds(context.storage().ref(
          'team-email-attachments/team-a/draft-a/owner-a/observe.txt'
        ).put(
          new Uint8Array([1]),
          { contentType: 'text/plain' }
        ));
      });

      it('enforce mode blocks unverified writes while preserving reads and verified/no-email identities', async () => {
        await setPolicy('enforce');
        const unverified = user('owner-a');
        const verified = user('verified-owner', { verified: true });
        const noEmail = user('phone-owner', { email: '' });

        await assertFails(setDoc(doc(unverified.firestore(), 'teams/blocked-team'), { ownerId: 'owner-a' }));
        await assertFails(unverified.storage().ref(
          'team-email-attachments/team-a/draft-a/owner-a/blocked.txt'
        ).put(
          new Uint8Array([1]),
          { contentType: 'text/plain' }
        ));
        await assertSucceeds(getDoc(doc(unverified.firestore(), 'teams/team-a')));
        await assertSucceeds(setDoc(doc(verified.firestore(), 'teams/verified-team'), { ownerId: 'verified-owner' }));
        await assertSucceeds(setDoc(doc(noEmail.firestore(), 'teams/phone-team'), { ownerId: 'phone-owner' }));
      });

      it('supports bounded migration and custom-claim exemptions', async () => {
        await setPolicy('enforce', ['legacy-owner']);
        const legacy = user('legacy-owner');
        const claimExempt = user('claim-owner', { claimExempt: true });

        await assertSucceeds(setDoc(doc(legacy.firestore(), 'teams/legacy-team'), { ownerId: 'legacy-owner' }));
        await assertSucceeds(setDoc(doc(claimExempt.firestore(), 'teams/claim-team'), { ownerId: 'claim-owner' }));
      });

      it('keeps the self-profile bootstrap path open so verification and recovery can complete', async () => {
        await setPolicy('enforce');
        const context = user('new-user');
        const verified = user('verified-user', { verified: true });

        await assertSucceeds(setDoc(doc(context.firestore(), 'users/new-user'), {
          email: 'new-user@example.com',
          displayName: 'New User'
        }));
        await assertFails(setDoc(doc(context.firestore(), 'publicUserProfiles/new-user'), {
          displayName: 'New User',
          fullName: 'New User',
          photoUrl: null,
          updatedAt: Timestamp.now()
        }));
        await assertSucceeds(setDoc(doc(verified.firestore(), 'publicUserProfiles/verified-user'), {
          displayName: 'Verified User',
          fullName: 'Verified User',
          photoUrl: null,
          updatedAt: Timestamp.now()
        }));
      });
    }
  );
});
