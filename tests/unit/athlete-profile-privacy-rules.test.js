import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const dbSource = readFileSync(resolve(process.cwd(), 'js/db.js'), 'utf8');

describe('athlete profile privacy save-flow contracts (#4918)', () => {
    it('routes existing-profile privacy transitions in js/db.js through updateAthleteProfilePrivacy callable', () => {
        const fnStart = dbSource.indexOf('export async function updateAthleteProfilePrivacy(');
        const fnEnd = dbSource.indexOf('// Team Chat Functions', fnStart);
        const slice = dbSource.slice(fnStart, fnEnd);

        expect(slice).toContain("httpsCallable(functions, 'updateAthleteProfilePrivacy')");
        expect(slice).toContain('privacy: requiresServerPrivacyTransition ? existingPrivacy : targetPrivacy');
        expect(slice).toContain('privacyTransitionResult = await updateAthleteProfilePrivacy(profileRef.id, targetPrivacy)');
        expect(slice).toContain('profilePhotoUrl: privacyTransitionResult.profilePhotoUrl');
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('athlete profile privacy Firestore rules enforcement (#4918)', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: `allplays-athlete-privacy-${Date.now()}`,
            firestore: { rules }
        });
    }, 60000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, 'athleteProfiles/public-profile'), {
                parentUserId: 'parent-1',
                privacy: 'public',
                athlete: { name: 'Avery', headline: 'Forward' },
                seasons: [{ teamId: 'team-1' }],
                bio: 'Public bio'
            });
            await setDoc(doc(db, 'athleteProfiles/private-profile'), {
                parentUserId: 'parent-1',
                privacy: 'private',
                athlete: { name: 'Avery', headline: 'Forward' },
                seasons: [{ teamId: 'team-1' }],
                bio: 'Private bio'
            });
            await setDoc(doc(db, 'athleteProfiles/reservation-stub'), {
                parentUserId: 'parent-1',
                privacy: 'private',
                mediaUploadReservation: true
            });
        });
    });

    afterAll(async () => {
        if (testEnv) {
            await testEnv.cleanup();
        }
    });

    it('denies direct client privacy mutations on existing profiles while allowing same-privacy content updates', async () => {
        const ownerDb = testEnv.authenticatedContext('parent-1', {
            email: 'parent1@example.com',
            email_verified: true
        }).firestore();
        const otherDb = testEnv.authenticatedContext('other-user', {
            email: 'other@example.com',
            email_verified: true
        }).firestore();
        const anonDb = testEnv.unauthenticatedContext().firestore();

        // Owner can edit content while keeping existing privacy unchanged
        await assertSucceeds(updateDoc(doc(ownerDb, 'athleteProfiles/public-profile'), {
            bio: 'Updated public bio',
            privacy: 'public'
        }));
        await assertSucceeds(updateDoc(doc(ownerDb, 'athleteProfiles/private-profile'), {
            bio: 'Updated private bio',
            privacy: 'private'
        }));

        // Owner CANNOT change privacy directly via client write (public -> private or private -> public)
        await assertFails(updateDoc(doc(ownerDb, 'athleteProfiles/public-profile'), {
            privacy: 'private'
        }));
        await assertFails(updateDoc(doc(ownerDb, 'athleteProfiles/private-profile'), {
            privacy: 'public'
        }));

        // Owner CAN finalize a brand-new unfinalized reservation stub to public on initial save
        await assertSucceeds(setDoc(doc(ownerDb, 'athleteProfiles/reservation-stub'), {
            parentUserId: 'parent-1',
            privacy: 'public',
            athlete: { name: 'New Athlete', headline: 'Midfielder' },
            seasons: [{ teamId: 'team-1' }]
        }, { merge: true }));

        // Unrelated authenticated & unauthenticated users remain denied from private profiles and all writes
        await assertFails(getDoc(doc(otherDb, 'athleteProfiles/private-profile')));
        await assertFails(getDoc(doc(anonDb, 'athleteProfiles/private-profile')));
        await assertSucceeds(getDoc(doc(anonDb, 'athleteProfiles/public-profile')));
        await assertFails(updateDoc(doc(otherDb, 'athleteProfiles/public-profile'), {
            bio: 'Tampered'
        }));
    });
});
