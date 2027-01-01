import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc, writeBatch } from 'firebase/firestore';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const teamPlayersMatch = rules.match(/match \/teams\/\{teamId\} \{[\s\S]*?match \/players\/\{playerId\} \{[\s\S]*?match \/private\/profile \{/);
const teamPlayerRules = teamPlayersMatch?.[0] || '';
const collectionGroupPlayersMatch = rules.match(/match \/\{path=\*\*\}\/players\/\{playerId\} \{[\s\S]*?\}/);
const collectionGroupPlayerRules = collectionGroupPlayersMatch?.[0] || '';

describe('player Firestore privacy rules', () => {
    it('classifies parent and household contact fields as restricted player data', () => {
        expect(rules).toContain("'contacts'");
        expect(rules).toContain("'contactEmail'");
        expect(rules).toContain("'contactPhone'");
        expect(rules).toContain("'parents'");
        expect(rules).toContain("'guardianEmail'");
        expect(rules).toContain("'householdContacts'");
    });

    it('blocks collection-group reads of player docs to prevent cross-team leakage', () => {
        expect(collectionGroupPlayerRules).toContain('match /{path=**}/players/{playerId}');
        expect(collectionGroupPlayerRules).toContain('allow read: if false;');
    });

    it('limits direct player reads to public teams unless the viewer is a coach, admin, or linked parent', () => {
        expect(teamPlayerRules).toContain('allow read: if isTeamOwnerOrAdmin(teamId) ||');
        expect(teamPlayerRules).toContain('isParentForPlayer(teamId, playerId) ||');
        expect(teamPlayerRules).toContain('get(/databases/$(database)/documents/teams/$(teamId)).data.isPublic == true');
        expect(teamPlayerRules).toContain('!hasRestrictedRosterFieldValues(resource.data)');
    });

    it('checks nested profile custom roster maps before allowing public player doc reads', () => {
        expect(rules).toContain("'birthDate', 'gender', 'grade', 'school', 'jerseySize', 'memberId', 'dominantHandFoot', 'address'");
        expect(rules).toContain("profile.keys().hasAny(restrictedKeys)");
        expect(rules).toContain("hasRestrictedRosterNestedMap(data, 'profile', 'rosterFields', restrictedKeys)");
        expect(rules).toContain("hasRestrictedRosterNestedMap(data, 'profile', 'customFields', restrictedKeys)");
        expect(rules).toContain("hasRestrictedRosterNestedMap(data, 'profile', 'profileFields', restrictedKeys)");
        expect(rules).toContain("hasRestrictedRosterNestedMap(data, 'profile', 'extraFields', restrictedKeys)");
    });

    it('permits public-only updates to legacy players without permitting protected field mutations', () => {
        expect(teamPlayerRules).toContain('keepsRestrictedRosterFieldsImmutable()');
        expect(rules).toContain('request.resource.data.diff(resource.data).affectedKeys().hasAny(restrictedContainers)');
    });

    it('keeps linked-parent private-profile writes limited to medical data and cleanup paths', () => {
        expect(rules).toContain("request.resource.data.keys().hasOnly(['emergencyContact', 'medicalInfo', 'photoPath', 'updatedAt'])");
        expect(rules).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['emergencyContact', 'medicalInfo', 'photoPath', 'updatedAt'])");
        expect(rules).not.toContain("request.resource.data.keys().hasOnly(['emergencyContact', 'medicalInfo', 'parents', 'updatedAt'])");
        expect(rules).not.toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['emergencyContact', 'medicalInfo', 'parents', 'updatedAt'])");
        expect(rules).not.toContain('request.resource.data.parents.hasAll(resource.data.parents)');
    });

    it('keeps cleanup paths private and scoped to the linked player', () => {
        expect(teamPlayerRules).toContain("hasOnly(['photoUrl', 'updatedAt'])");
        expect(rules).toContain("hasOnly(['emergencyContact', 'medicalInfo', 'photoPath', 'updatedAt'])");
        expect(rules).toContain("'^profile-photos/teams/' + teamId + '/players/' + playerId + '/[^/]+$'");
        expect(rules).toContain("'photoPath'");
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('player privacy rules engine coverage', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: `allplays-player-privacy-${Date.now()}`,
            firestore: { rules }
        });
    }, 30000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, 'teams/team-1'), {
                ownerId: 'owner-1',
                adminEmails: ['manager@example.com'],
                isPublic: true
            });
            await setDoc(doc(db, 'users/parent-1'), {
                parentPlayerKeys: [
                    'team-1::player-1',
                    'team-1::player-create-medical',
                    'team-1::player-create-parents'
                ]
            });
            await setDoc(doc(db, 'teams/team-1/players/player-1'), {
                name: 'Avery Lee',
                profile: { address: { street: '123 Main' } }
            });
            await setDoc(doc(db, 'teams/team-1/players/player-2'), {
                name: 'Sam Lee',
                profile: { birthDate: '2014-02-03' }
            });
            await setDoc(doc(db, 'teams/team-1/players/player-3'), {
                name: 'Jordan Lee',
                profile: { profileFields: { birthDate: '2014-02-03' } }
            });
            await setDoc(doc(db, 'teams/team-1/players/player-4'), {
                name: 'Riley Lee',
                profile: { extraFields: { address: { street: '123 Main' } } }
            });
            await setDoc(doc(db, 'teams/team-1/players/player-1/private/profile'), {
                parents: [{ userId: 'trusted-parent', email: 'trusted@example.com' }],
                rosterFields: { birthDate: '2014-02-03', address: { street: '123 Main' } }
            });
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    it('keeps parent membership proof server-managed on initial profile creation and later edits', async () => {
        const uid = 'fixture-profile-owner';
        const db = testEnv.authenticatedContext(uid).firestore();
        const ref = doc(db, 'users/' + uid);
        const grants = {
            parentOf: [{ teamId: 'team-1', childId: 'player-1' }],
            parentTeamIds: ['team-1'],
            parentPlayerKeys: ['team-1::player-1']
        };
        await assertFails(setDoc(ref, { ...grants, displayName: 'Fixture profile' }));
        expect((await assertSucceeds(getDoc(ref))).exists()).toBe(false);
        await assertSucceeds(setDoc(ref, { displayName: 'Fixture profile' }));
        await assertFails(updateDoc(ref, grants));
        await assertSucceeds(updateDoc(ref, { displayName: 'Updated fixture profile' }));
        await testEnv.withSecurityRulesDisabled(async context => {
            const stored = await getDoc(doc(context.firestore(), ref.path));
            expect(stored.data()).toEqual({ displayName: 'Updated fixture profile' });
        });
    });

    it('denies anonymous legacy protected fields while allowing authorized private-profile reads', async () => {
        const anonymousDb = testEnv.unauthenticatedContext().firestore();
        const ownerDb = testEnv.authenticatedContext('owner-1', { email: 'owner@example.com' }).firestore();
        const parentDb = testEnv.authenticatedContext('parent-1', { email: 'parent@example.com' }).firestore();

        await assertFails(getDoc(doc(anonymousDb, 'teams/team-1/players/player-1')));
        await assertFails(getDoc(doc(anonymousDb, 'teams/team-1/players/player-2')));
        await assertFails(getDoc(doc(anonymousDb, 'teams/team-1/players/player-3')));
        await assertFails(getDoc(doc(anonymousDb, 'teams/team-1/players/player-4')));
        await assertSucceeds(getDoc(doc(ownerDb, 'teams/team-1/players/player-1/private/profile')));
        await assertSucceeds(getDoc(doc(parentDb, 'teams/team-1/players/player-1/private/profile')));
    });

    it('rejects protected public writes while allowing public-safe roster fields', async () => {
        const ownerDb = testEnv.authenticatedContext('owner-1', { email: 'owner@example.com' }).firestore();

        await assertFails(setDoc(doc(ownerDb, 'teams/team-1/players/rejected-address'), {
            name: 'Private Address',
            profile: { address: { city: 'Kansas City' } }
        }));
        await assertFails(updateDoc(doc(ownerDb, 'teams/team-1/players/player-1'), {
            profile: { birthDate: '2014-02-03' }
        }));
        await assertFails(setDoc(doc(ownerDb, 'teams/team-1/players/rejected-profile-fields'), {
            name: 'Private Birth Date',
            profile: { profileFields: { birthDate: '2014-02-03' } }
        }));
        await assertFails(setDoc(doc(ownerDb, 'teams/team-1/players/rejected-extra-fields'), {
            name: 'Private Address',
            profile: { extraFields: { address: { city: 'Kansas City' } } }
        }));
        await assertSucceeds(setDoc(doc(ownerDb, 'teams/team-1/players/public-safe'), {
            name: 'Public Safe',
            number: '4',
            position: 'Forward',
            profile: { preferredName: 'Rocket', position: 'Forward', alternateNumber: '14' }
        }));
        await assertFails(setDoc(doc(ownerDb, 'teams/team-1/players/public-path-leak'), {
            name: 'Public Path Leak',
            photoPath: 'profile-photos/teams/team-1/players/public-path-leak/private.jpg'
        }));
    });

    it('allows status and public-field updates on legacy docs while keeping protected containers immutable', async () => {
        const ownerDb = testEnv.authenticatedContext('owner-1', { email: 'owner@example.com' }).firestore();

        await assertSucceeds(updateDoc(doc(ownerDb, 'teams/team-1/players/player-1'), {
            active: false,
            deactivatedAt: 'now'
        }));
        await assertSucceeds(updateDoc(doc(ownerDb, 'teams/team-1/players/player-1'), {
            active: true,
            deactivatedAt: null,
            number: '8'
        }));
        await assertFails(updateDoc(doc(ownerDb, 'teams/team-1/players/player-1'), {
            profile: { address: { street: '456 Other' } }
        }));
    });

    it('allows linked-parent medical writes but denies every client mutation of parents', async () => {
        const parentDb = testEnv.authenticatedContext('parent-1', { email: 'parent@example.com' }).firestore();
        const existingProfileRef = doc(parentDb, 'teams/team-1/players/player-1/private/profile');

        await assertSucceeds(updateDoc(existingProfileRef, { medicalInfo: 'Asthma inhaler' }));
        await assertSucceeds(setDoc(
            doc(parentDb, 'teams/team-1/players/player-create-medical/private/profile'),
            { emergencyContact: { name: 'Pat Parent', phone: '555-0100' }, medicalInfo: 'Allergy' }
        ));
        await assertFails(setDoc(
            doc(parentDb, 'teams/team-1/players/player-create-parents/private/profile'),
            { parents: [{ userId: 'attacker', email: 'attacker@example.com' }] }
        ));
        await assertFails(updateDoc(existingProfileRef, {
            parents: [
                { userId: 'trusted-parent', email: 'trusted@example.com' },
                { userId: 'attacker', email: 'attacker@example.com' }
            ]
        }));
        await assertFails(updateDoc(existingProfileRef, {
            parents: [{ userId: 'replacement', email: 'replacement@example.com' }]
        }));
        await assertFails(updateDoc(existingProfileRef, { parents: [] }));
    });

    it('atomically keeps linked-parent player-photo cleanup paths in the private profile', async () => {
        const parentDb = testEnv.authenticatedContext('parent-1', { email: 'parent@example.com' }).firestore();
        const playerRef = doc(parentDb, 'teams/team-1/players/player-1');
        const privateRef = doc(parentDb, 'teams/team-1/players/player-1/private/profile');
        const ownedPath = 'profile-photos/teams/team-1/players/player-1/new.jpg';

        const saveBatch = writeBatch(parentDb);
        saveBatch.update(playerRef, {
            photoUrl: 'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/owned'
        });
        saveBatch.set(privateRef, { photoPath: ownedPath }, { merge: true });
        await assertSucceeds(saveBatch.commit());
        await assertSucceeds(getDoc(playerRef));
        await assertSucceeds(getDoc(privateRef));
        await assertFails(updateDoc(playerRef, { photoPath: ownedPath }));
        await assertFails(updateDoc(privateRef, {
            photoPath: 'profile-photos/teams/team-1/players/player-2/other.jpg'
        }));
        await assertFails(updateDoc(privateRef, {
            photoPath: 'profile-photos/teams/team-1/players/player-1/nested/other.jpg'
        }));
        const removeBatch = writeBatch(parentDb);
        removeBatch.update(playerRef, { photoUrl: null });
        removeBatch.set(privateRef, { photoPath: null }, { merge: true });
        await assertSucceeds(removeBatch.commit());
    });

    it('retains authorized team-manager contact-list management', async () => {
        const managerDb = testEnv.authenticatedContext('manager-1', {
            email: 'manager@example.com',
            email_verified: true
        }).firestore();

        await assertSucceeds(updateDoc(
            doc(managerDb, 'teams/team-1/players/player-1/private/profile'),
            { parents: [{ userId: 'manager-approved', email: 'approved@example.com' }] }
        ));
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('private team detail authority', () => {
    let env;
    const team = (id) => `teams/${id}`;
    const player = (id, row) => `${team(id)}/players/${row}`;
    const listedEmail = ['fixture-admin', 'example.invalid'].join('@');

    beforeAll(async () => {
        env = await initializeTestEnvironment({
            projectId: 'demo-allplays',
            firestore: { rules: rules }
        });
        await env.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            const parent = (row) => ({
                parentTeamIds: ['detail-a', 'detail-b'],
                parentPlayerKeys: [`detail-a::${row}`, `detail-b::${row}`]
            });
            const docs = {
                [team('detail-a')]: { ownerId: 'fixture-owner', adminEmails: [listedEmail], isPublic: false },
                [team('detail-b')]: { ownerId: 'fixture-other-coach', isPublic: false },
                'users/fixture-platform': { isAdmin: true },
                'users/fixture-helper': { roles: ['coach'], coachOf: ['detail-a'] },
                'users/fixture-other-coach': { roles: ['coach'], coachOf: ['detail-b'] },
                'users/fixture-parent': parent('first'),
                'users/fixture-second-parent': parent('second'),
                'users/fixture-self': { parentPlayerKeys: ['detail-a::first'] }
            };
            for (const id of ['detail-a', 'detail-b']) {
                for (const row of ['first', 'second']) {
                    docs[player(id, row)] = { active: true };
                    docs[`${player(id, row)}/private/profile`] = { contacts: [] };
                }
            }
            await Promise.all(Object.entries(docs).map(([path, data]) => setDoc(doc(db, path), data)));
        });
    }, 60000);

    afterAll(async () => env?.cleanup());

    const assertTeamAndRoster = async (db, id, result) => {
        await result(getDoc(doc(db, team(id))));
        await result(getDocs(collection(db, `${team(id)}/players`)));
        await result(getDoc(doc(db, `${player(id, 'first')}/private/profile`)));
    };

    it('allows the exact owner, verified listed admin and platform admin, not a coach label or other team ownership', async () => {
        for (const db of [
            env.authenticatedContext('fixture-owner').firestore(),
            env.authenticatedContext('fixture-platform').firestore(),
            env.authenticatedContext('fixture-listed', { email: listedEmail, email_verified: true }).firestore()
        ]) await assertTeamAndRoster(db, 'detail-a', assertSucceeds);

        const other = env.authenticatedContext('fixture-other-coach').firestore();
        await assertTeamAndRoster(other, 'detail-b', assertSucceeds);
        for (const db of [
            other,
            env.authenticatedContext('fixture-newcomer').firestore(),
            env.authenticatedContext('fixture-helper').firestore(),
            env.authenticatedContext('fixture-listed', { email: listedEmail, email_verified: false }).firestore(),
            env.unauthenticatedContext().firestore()
        ]) await assertTeamAndRoster(db, 'detail-a', assertFails);
    });

    it('preserves exact verified links without authorizing roster lists', async () => {
        for (const [uid, allowed, denied] of [
            ['fixture-parent', 'first', 'second'],
            ['fixture-second-parent', 'second', 'first']
        ]) {
            const db = env.authenticatedContext(uid).firestore();
            for (const id of ['detail-a', 'detail-b']) {
                await assertSucceeds(getDoc(doc(db, team(id))));
                await assertFails(getDocs(collection(db, `${team(id)}/players`)));
                for (const suffix of ['', '/private/profile']) {
                    await assertSucceeds(getDoc(doc(db, player(id, allowed) + suffix)));
                    await assertFails(getDoc(doc(db, player(id, denied) + suffix)));
                }
            }
        }
        const self = env.authenticatedContext('fixture-self').firestore();
        await assertFails(getDocs(collection(self, 'teams/detail-a/players')));
        await assertSucceeds(getDoc(doc(self, player('detail-a', 'first'))));
        await assertFails(getDoc(doc(self, player('detail-a', 'second'))));
    });
});
