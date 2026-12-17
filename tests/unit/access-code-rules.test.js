import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const accessCodeMatch = rules.match(/match \/accessCodes\/\{codeId\} \{[\s\S]*?\n\s*\}/);
const accessCodeRules = accessCodeMatch?.[0] || '';
const parentInviteRedemptionMatch = rules.match(/function isParentInviteRedemptionUpdate\(\) \{[\s\S]*?\n    \}/);
const parentInviteRedemptionRule = parentInviteRedemptionMatch?.[0] || '';
const standardCodeRedemptionMatch = rules.match(/function isStandardAccessCodeRedemptionUpdate\(\) \{[\s\S]*?\n    \}/);
const standardCodeRedemptionRule = standardCodeRedemptionMatch?.[0] || '';

describe('access code Firestore rules', () => {
    it('removes the public accessCodes read loophole and scopes raw access to authorized users', () => {
        expect(accessCodeRules).toContain('match /accessCodes/{codeId}');
        expect(rules).toContain('function canReadAccessCode(data)');
        expect(rules).toContain("data.generatedBy == request.auth.uid");
        expect(rules).toContain("request.auth.token.email.lower() == data.email.lower()");
        expect(rules).toContain('isFamilyInviteAccessCode(data) && verifiedAuthEmailMatches');
        expect(rules).toContain('function currentAuthPhoneCanReadAccessCode(data)');
        expect(rules).toContain('!isFamilyInviteAccessCode(data) || familyInviteHasNoTargetEmail');
        expect(rules).toContain('isTeamOwnerOrAdmin(data.teamId)');
        expect(accessCodeRules).toContain('allow get: if resource == null || canReadAccessCode(resource.data);');
        expect(rules).not.toContain('canGetPhoneOnlyFriendInviteAccessCode');
        expect(accessCodeRules).toContain('allow list: if canReadAccessCode(resource.data);');
        expect(accessCodeRules).not.toContain('allow read: if true;');
    });

    it('allows signed-in users to read phone-only activation codes for redemption without reopening public reads', () => {
        expect(rules).toContain('request.auth.token.phone_number != null');
        expect(rules).toContain("data.get('phone', null) is string");
        expect(rules).toContain("request.auth.token.phone_number == data.get('phone', null)");
        expect(accessCodeRules).not.toMatch(/allow\s+read\s*:\s*if\s+true/);
        expect(accessCodeRules).not.toMatch(/allow\s+list\s*:\s*if\s+true/);
        expect(accessCodeRules).not.toMatch(/allow\s+get\s*:\s*if\s+true/);
    });

    it('preserves standard profile access-code creation without reopening typed invite paths', () => {
        expect(rules).toContain('function isStandardAccessCodePayloadValid(data)');
        expect(rules).toContain("'code', 'type', 'generatedBy', 'email', 'phone', 'createdAt', 'used', 'usedBy', 'usedAt'");
        expect(rules).toContain("(!data.keys().hasAny(['type']) || data.type == 'standard')");
        expect(accessCodeRules).toContain("!request.resource.data.keys().hasAny(['type']) ||");
        expect(accessCodeRules).toContain("request.resource.data.type == 'standard'");
        expect(accessCodeRules).toContain('isStandardAccessCodePayloadValid(request.resource.data)');
        expect(accessCodeRules).toContain('request.resource.data.code == codeId');
    });

    it('blocks self-minted admin invites unless the caller already administers the target team', () => {
        expect(rules).toContain('function isAdminInvitePayloadValid(data)');
        expect(accessCodeRules).toContain("request.resource.data.get('type', null) == 'admin_invite'");
        expect(accessCodeRules).toContain('isTeamOwnerOrAdmin(request.resource.data.teamId)');
        expect(accessCodeRules).toContain('isAdminInvitePayloadValid(request.resource.data)');
        expect(accessCodeRules).toContain('request.resource.data.code == codeId');
        expect(accessCodeRules).not.toContain('allow create: if isSignedIn() && request.resource.data.generatedBy == request.auth.uid;');
    });

    it('prevents creators from updating an existing access code into an admin invite without team-admin authorization', () => {
        expect(accessCodeRules).toContain("request.resource.data.get('type', resource.data.get('type', null)) == 'admin_invite'");
        expect(accessCodeRules).toContain('isTeamOwnerOrAdmin(request.resource.data.teamId)');
        expect(accessCodeRules).toContain('isAdminInvitePayloadValid(request.resource.data)');
        expect(accessCodeRules).toContain('request.resource.data.code == codeId');
        expect(accessCodeRules).not.toContain("request.resource.data.generatedBy == request.auth.uid &&\n                         request.resource.data.get('type', resource.data.get('type', null)) != 'admin_invite'");
    });

    it('requires parent_invite creation to use the protected callable', () => {
        expect(rules).not.toContain('function isParentInvitePayloadValid(data)');
        expect(accessCodeRules).not.toContain("request.resource.data.get('type', null) == 'parent_invite'");
        expect(accessCodeRules).not.toContain('isParentInvitePayloadValid(request.resource.data)');
    });

    it('keeps roster-invite idempotency records server-only', () => {
        expect(rules).toContain('match /inviteIdempotency/{idempotencyId}');
        expect(rules).toContain('allow read, write: if false;');
    });

    it('requires co-parent invite creation to use the protected callable', () => {
        expect(rules).not.toContain('function isCoParentInvitePayloadValid(data)');
        expect(accessCodeRules).not.toContain("request.resource.data.get('type', null) == 'coparent_invite'");
        expect(accessCodeRules).not.toContain('isCoParentInvitePayloadValid(request.resource.data)');
    });

    it('locks parent_invite targeting to redemption and revoke-only updates', () => {
        expect(rules).toContain('function isParentInviteRedemptionUpdate()');
        expect(rules).toContain("resource.data.get('type', null) == 'parent_invite'");
        expect(rules).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['used', 'usedBy', 'usedAt'])");
        expect(rules).toContain('function isParentInviteRevocationUpdate()');
        expect(rules).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['revoked', 'revokedAt', 'updatedAt'])");
        expect(accessCodeRules).toContain("resource.data.get('type', null) != 'parent_invite'");
        expect(accessCodeRules).toContain("resource.data.get('type', null) != 'household_invite'");
        expect(accessCodeRules).toContain("resource.data.get('type', null) != 'admin_invite'");
        expect(accessCodeRules).not.toContain("resource.data.type != 'parent_invite'");
    });

    it('excludes admin_invite documents from generic used-field redemption updates', () => {
        expect(accessCodeRules).toContain('isStandardAccessCodeRedemptionUpdate()');
        expect(standardCodeRedemptionRule).toContain("let codeType = resource.data.get('type', null);");
        expect(standardCodeRedemptionRule).toContain('let isLegacyStandardCode = codeType == null');
        expect(standardCodeRedemptionRule).toContain("!resource.data.keys().hasAny([");
        expect(standardCodeRedemptionRule).toContain("'teamId', 'playerId', 'familyMembershipId'");
        expect(standardCodeRedemptionRule).toContain("(codeType == 'standard' || isLegacyStandardCode)");
        expect(standardCodeRedemptionRule).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['used', 'usedBy', 'usedAt'])");
        expect(standardCodeRedemptionRule).toContain('resource.data.used == false');
        expect(standardCodeRedemptionRule).toContain("resource.data.get('status', 'active') != 'revoked'");
        expect(standardCodeRedemptionRule).toContain('request.resource.data.usedBy == request.auth.uid');
        expect(standardCodeRedemptionRule).not.toContain('admin_invite');
        expect(standardCodeRedemptionRule).not.toContain('parent_invite');
        expect(standardCodeRedemptionRule).not.toContain('household_invite');
        expect(standardCodeRedemptionRule).not.toContain('coparent_invite');
    });

    it('keeps typed invite records out of owner-only generic revocation updates', () => {
        const revocationIndex = accessCodeRules.indexOf("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['revoked', 'revokedAt', 'used', 'updatedAt'])");
        expect(revocationIndex).toBeGreaterThanOrEqual(0);

        const revocationBranch = accessCodeRules.slice(revocationIndex - 520, revocationIndex + 180);
        expect(revocationBranch).toContain("resource.data.get('type', null) != 'admin_invite'");
        expect(revocationBranch).toContain("resource.data.get('type', null) != 'parent_invite'");
        expect(revocationBranch).toContain("resource.data.get('type', null) != 'household_invite'");
        expect(revocationBranch).toContain("resource.data.get('type', null) != 'coparent_invite'");
    });

    it('requires parent_invite redemption to use an active invite owned by the signed-in email', () => {
        expect(parentInviteRedemptionRule).toContain('resource.data.used == false');
        expect(parentInviteRedemptionRule).toContain("resource.data.get('revoked', false) != true");
        expect(parentInviteRedemptionRule).toContain("resource.data.get('active', true) != false");
        expect(parentInviteRedemptionRule).toContain("resource.data.get('status', 'active') != 'removed'");
        expect(parentInviteRedemptionRule).toContain("resource.data.get('status', 'active') != 'cancelled'");
        expect(parentInviteRedemptionRule).toContain("resource.data.get('status', 'active') != 'revoked'");
        expect(parentInviteRedemptionRule).toContain("resource.data.get('expiresAt', null) == null");
        expect(parentInviteRedemptionRule).toContain('resource.data.expiresAt > request.time');
        expect(parentInviteRedemptionRule).toContain("!('email' in resource.data)");
        expect(parentInviteRedemptionRule).toContain("verifiedAuthEmailMatches(resource.data.get('email', null))");
    });

    it('does not let parent_invite redemption rely only on writable key narrowing', () => {
        const affectedKeysIndex = parentInviteRedemptionRule.indexOf("affectedKeys().hasOnly(['used', 'usedBy', 'usedAt'])");
        expect(affectedKeysIndex).toBeGreaterThanOrEqual(0);

        const authorizationGuards = parentInviteRedemptionRule.slice(affectedKeysIndex);
        expect(authorizationGuards).toContain('resource.data.used == false');
        expect(authorizationGuards).toContain("resource.data.get('revoked', false) != true");
        expect(authorizationGuards).toContain("resource.data.get('active', true) != false");
        expect(authorizationGuards).toContain("resource.data.get('status', 'active') != 'revoked'");
        expect(authorizationGuards).toContain("verifiedAuthEmailMatches(resource.data.get('email', null))");
    });

    it('denies direct client creation of household_invite access codes so Family Plan entitlement is enforced server-side', () => {
        expect(rules).not.toContain('function householdInviteMembershipMatches');
        expect(rules).not.toContain('function isHouseholdInviteAccessCodePayloadValid');
        expect(accessCodeRules).not.toContain("request.resource.data.get('type', null) == 'household_invite'");
        expect(accessCodeRules).not.toContain('isHouseholdInviteAccessCodePayloadValid');
        expect(accessCodeRules).not.toContain("request.resource.data.get('type', null) != 'admin_invite' &&\n                          request.resource.data.get('type', null) != 'parent_invite'");
    });

    it('locks household_invite updates to invited-email redemption or organizer revocation', () => {
        expect(rules).toContain('function isHouseholdInviteRedemptionUpdate()');
        expect(rules).toContain("resource.data.get('type', null) == 'household_invite'");
        expect(rules).toContain('verifiedAuthEmailMatches(resource.data.email)');
        expect(rules).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['used', 'usedBy', 'usedAt'])");
        expect(rules).toContain('function isHouseholdInviteRevocationUpdate()');
        expect(rules).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['revoked', 'revokedAt', 'used', 'updatedAt'])");
        expect(accessCodeRules).toContain('isHouseholdInviteRedemptionUpdate()');
        expect(accessCodeRules).toContain('isHouseholdInviteRevocationUpdate()');
        expect(accessCodeRules).toContain("resource.data.get('type', null) != 'household_invite'");
    });

    it('validates the allowed admin_invite payload fields before redemption can trust the record', () => {
        expect(rules).toContain("data.keys().hasOnly([");
        expect(rules).toContain("'code', 'type', 'teamId', 'teamName', 'email', 'generatedBy'");
        expect(rules).toContain("'createdAt', 'expiresAt', 'used', 'usedBy', 'usedAt'");
        expect(rules).toContain("data.type == 'admin_invite'");
        expect(rules).toContain('data.used == false');
        expect(rules).toContain('data.usedBy == null');
        expect(rules).toContain('data.usedAt == null');
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('access code rules engine coverage', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: `allplays-access-code-rules-${Date.now()}`,
            firestore: { rules }
        });
    }, 30000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const firestore = context.firestore();
            await setDoc(doc(firestore, 'teams/team-a'), {
                ownerId: 'owner-a',
                adminEmails: ['team-admin@example.com']
            });
            await setDoc(doc(firestore, 'users/linked-parent'), {
                parentPlayerKeys: ['team-a::player-a']
            });
            await setDoc(doc(firestore, 'users/platform-admin'), {
                isAdmin: true
            });
            await setDoc(doc(firestore, 'accessCodeValidationRateLimits/server-owned'), {
                count: 1,
                resetAt: Date.now() + 60_000
            });
            await setDoc(doc(firestore, 'parentInviteRateLimits/server-owned'), {
                count: 1,
                resetAt: Date.now() + 60_000
            });
            const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
            await setDoc(doc(firestore, 'accessCodes/PARENTEMAIL'), {
                code: 'PARENTEMAIL',
                type: 'parent_invite',
                generatedBy: 'owner-a',
                email: 'recipient@example.com',
                phone: '+15555550123',
                teamId: 'team-a',
                playerId: 'player-a',
                createdAt: Timestamp.now(),
                expiresAt,
                used: false,
                usedBy: null,
                usedAt: null
            });
            await setDoc(doc(firestore, 'accessCodes/PARENTLEGACY'), {
                code: 'PARENTLEGACY',
                type: 'parent_invite',
                generatedBy: 'owner-a',
                phone: '+15555550999',
                teamId: 'team-a',
                playerId: 'player-a',
                createdAt: Timestamp.now(),
                expiresAt,
                used: false,
                usedBy: null,
                usedAt: null
            });
            await setDoc(doc(firestore, 'accessCodes/HOUSEEMAIL'), {
                code: 'HOUSEEMAIL',
                type: 'household_invite',
                generatedBy: 'owner-a',
                organizerUserId: 'owner-a',
                familyMembershipId: 'member-a',
                email: 'recipient@example.com',
                phone: '+15555550123',
                teamId: 'team-a',
                playerId: 'player-a',
                createdAt: Timestamp.now(),
                expiresAt,
                used: false,
                usedBy: null,
                usedAt: null,
                revoked: false
            });
            await setDoc(doc(firestore, 'accessCodes/COPEEMAIL'), {
                code: 'COPEEMAIL',
                type: 'coparent_invite',
                generatedBy: 'owner-a',
                email: 'recipient@example.com',
                phone: '+15555550123',
                teamId: 'team-a',
                playerId: 'player-a',
                createdAt: Timestamp.now(),
                expiresAt,
                used: false,
                usedBy: null,
                usedAt: null
            });
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    function coParentInvitePayload(generatedBy) {
        return {
            code: 'COPE1234',
            type: 'coparent_invite',
            teamId: 'team-a',
            playerId: 'player-a',
            playerName: 'Avery Athlete',
            teamName: 'Tigers',
            email: 'coparent@example.com',
            generatedBy,
            createdAt: Timestamp.now(),
            expiresAt: Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000),
            used: false,
            usedBy: null,
            usedAt: null
        };
    }

    it('denies rate-limit document reads and writes to signed-in, team-admin, and platform-admin clients', async () => {
        const clients = [
            testEnv.authenticatedContext('signed-in', {
                email: 'signed-in@example.com',
                email_verified: true
            }).firestore(),
            testEnv.authenticatedContext('team-admin', {
                email: 'team-admin@example.com',
                email_verified: true
            }).firestore(),
            testEnv.authenticatedContext('platform-admin', {
                email: 'platform-admin@example.com',
                email_verified: true
            }).firestore()
        ];

        for (const clientDb of clients) {
            for (const collectionName of ['accessCodeValidationRateLimits', 'parentInviteRateLimits']) {
                await assertFails(getDoc(doc(
                    clientDb,
                    `${collectionName}/server-owned`
                )));
                await assertFails(getDocs(collection(
                    clientDb,
                    collectionName
                )));
                await assertFails(setDoc(doc(
                    clientDb,
                    `${collectionName}/client-write`
                ), {
                    count: 0,
                    resetAt: Date.now()
                }));
            }
        }
    });

    it('denies direct co-parent invite creation by a linked parent', async () => {
        const linkedParentDb = testEnv.authenticatedContext('linked-parent', {
            email: 'linked-parent@example.com',
            email_verified: true
        }).firestore();

        await assertFails(setDoc(
            doc(linkedParentDb, 'accessCodes/COPE1234'),
            coParentInvitePayload('linked-parent')
        ));
    });

    it('denies direct co-parent invite creation by another authenticated client', async () => {
        const unrelatedDb = testEnv.authenticatedContext('unrelated-user', {
            email: 'unrelated@example.com',
            email_verified: true
        }).firestore();

        await assertFails(setDoc(
            doc(unrelatedDb, 'accessCodes/COPE1234'),
            coParentInvitePayload('unrelated-user')
        ));
    });

    it('denies matching unverified reads and redemption writes for email-targeted family invites', async () => {
        const unverifiedDb = testEnv.authenticatedContext('recipient', {
            email: 'recipient@example.com',
            email_verified: false,
            phone_number: '+15555550123'
        }).firestore();

        for (const codeId of ['PARENTEMAIL', 'HOUSEEMAIL', 'COPEEMAIL']) {
            const codeRef = doc(unverifiedDb, `accessCodes/${codeId}`);
            await assertFails(getDoc(codeRef));
        }

        for (const codeId of ['PARENTEMAIL', 'HOUSEEMAIL']) {
            const codeRef = doc(unverifiedDb, `accessCodes/${codeId}`);
            await assertFails(updateDoc(codeRef, {
                used: true,
                usedBy: 'recipient',
                usedAt: Timestamp.now()
            }));
        }
    });

    it('allows verified matching redemption and preserves non-email legacy parent redemption', async () => {
        const verifiedDb = testEnv.authenticatedContext('recipient', {
            email: 'recipient@example.com',
            email_verified: true,
            phone_number: '+15555550123'
        }).firestore();
        const legacyDb = testEnv.authenticatedContext('legacy-parent', {
            email: 'legacy@example.com',
            email_verified: false,
            phone_number: '+15555550999'
        }).firestore();

        for (const codeId of ['PARENTEMAIL', 'HOUSEEMAIL']) {
            const codeRef = doc(verifiedDb, `accessCodes/${codeId}`);
            await assertSucceeds(getDoc(codeRef));
            await assertSucceeds(updateDoc(codeRef, {
                used: true,
                usedBy: 'recipient',
                usedAt: Timestamp.now()
            }));
        }

        await assertSucceeds(getDoc(doc(verifiedDb, 'accessCodes/COPEEMAIL')));

        await assertSucceeds(getDoc(doc(legacyDb, 'accessCodes/PARENTLEGACY')));
        await assertSucceeds(updateDoc(doc(legacyDb, 'accessCodes/PARENTLEGACY'), {
            used: true,
            usedBy: 'legacy-parent',
            usedAt: Timestamp.now()
        }));
    });

    it('denies verified mismatched family invite recipients', async () => {
        const mismatchedDb = testEnv.authenticatedContext('other-recipient', {
            email: 'other@example.com',
            email_verified: true
        }).firestore();

        for (const codeId of ['PARENTEMAIL', 'HOUSEEMAIL', 'COPEEMAIL']) {
            await assertFails(getDoc(doc(mismatchedDb, `accessCodes/${codeId}`)));
        }
        await assertFails(updateDoc(doc(mismatchedDb, 'accessCodes/PARENTEMAIL'), {
            used: true,
            usedBy: 'other-recipient',
            usedAt: Timestamp.now()
        }));
    });

    it('preserves standard creation while denying direct parent invites for every client role', async () => {
        const userDb = testEnv.authenticatedContext('standard-user', {
            email: 'standard@example.com',
            email_verified: true
        }).firestore();

        await assertSucceeds(setDoc(doc(userDb, 'accessCodes/STANDARD1'), {
            code: 'STANDARD1',
            type: 'standard',
            generatedBy: 'standard-user',
            createdAt: Timestamp.now(),
            used: false,
            usedBy: null,
            usedAt: null
        }));
        const clientRoles = [
            ['owner-a', 'owner@example.com'],
            ['team-admin', 'team-admin@example.com'],
            ['unrelated-user', 'unrelated@example.com'],
            ['platform-admin', 'platform-admin@example.com']
        ];
        for (const [uid, email] of clientRoles) {
            const clientDb = testEnv.authenticatedContext(uid, {
                email,
                email_verified: true
            }).firestore();
            await assertFails(setDoc(doc(clientDb, `accessCodes/PARENT-${uid}`), {
                code: `PARENT-${uid}`,
                type: 'parent_invite',
                teamId: 'team-a',
                playerId: 'player-a',
                generatedBy: uid,
                createdAt: Timestamp.now(),
                expiresAt: Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000),
                used: false,
                usedBy: null,
                usedAt: null
            }));
        }
    });

    it('denies direct client creation of familyMemberships and household_invite access codes while preserving server-created records', async () => {
        const linkedParentDb = testEnv.authenticatedContext('linked-parent', {
            email: 'parent@example.com',
            email_verified: true
        }).firestore();

        await assertFails(setDoc(doc(linkedParentDb, 'users/linked-parent/familyMemberships/member-direct'), {
            email: 'caregiver@example.com',
            status: 'pending',
            organizerUserId: 'linked-parent',
            teamId: 'team-a',
            playerId: 'player-a',
            invitedAt: Timestamp.now(),
            updatedAt: Timestamp.now()
        }));

        await testEnv.withSecurityRulesDisabled(async (context) => {
            await setDoc(doc(context.firestore(), 'users/linked-parent/familyMemberships/member-server'), {
                email: 'caregiver@example.com',
                status: 'pending',
                organizerUserId: 'linked-parent',
                teamId: 'team-a',
                playerId: 'player-a',
                accessCodeId: 'HOME5678',
                accessCode: 'HOME5678',
                inviteUrl: 'https://allplays.ai/app/#/accept-invite?code=HOME5678&type=household',
                invitedAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            });
        });

        await assertSucceeds(getDoc(doc(linkedParentDb, 'users/linked-parent/familyMemberships/member-server')));

        await assertFails(setDoc(doc(linkedParentDb, 'accessCodes/HOME9999'), {
            code: 'HOME9999',
            type: 'household_invite',
            email: 'caregiver@example.com',
            generatedBy: 'linked-parent',
            organizerUserId: 'linked-parent',
            familyMembershipId: 'member-server',
            teamId: 'team-a',
            playerId: 'player-a',
            createdAt: Timestamp.now(),
            expiresAt: Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000),
            used: false,
            usedBy: null,
            usedAt: null,
            revoked: false
        }));
    });
});
