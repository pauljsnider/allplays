import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import { deleteField, doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const describeWithFirestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST
    ? describe
    : describe.skip;

describeWithFirestoreEmulator('team admin email mutation Firestore rules', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: 'demo-team-admin-email-mutation',
            firestore: { rules }
        });
    }, 30_000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const firestore = context.firestore();
            await Promise.all([
                setDoc(doc(firestore, 'teams', 'team-a'), {
                    ownerId: 'owner-a',
                    name: 'Team A',
                    adminEmails: ['admin-a@example.com', 'admin-b@example.com']
                }),
                setDoc(doc(firestore, 'teams', 'team-b'), {
                    ownerId: 'owner-b',
                    name: 'Team B',
                    adminEmails: ['admin-c@example.com']
                }),
                setDoc(doc(firestore, 'users', 'platform-admin'), { isAdmin: true })
            ]);
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    function verifiedDb(uid, email) {
        return testEnv.authenticatedContext(uid, {
            email,
            email_verified: true
        }).firestore();
    }

    function deactivate(uid) {
        const now = Timestamp.now();
        return { active: false, deactivatedAt: now, deactivatedBy: uid, updatedAt: now };
    }

    it('accepts the dashboard and app soft delete only from the owner and preserves history', async () => {
        const owner = doc(verifiedDb('owner-a', 'owner-a@example.com'), 'teams', 'team-a');
        await assertSucceeds(updateDoc(owner, deactivate('owner-a')));
        const manager = doc(verifiedDb('admin-a', 'admin-a@example.com'), 'teams', 'team-a');
        await assertSucceeds(updateDoc(manager, { name: 'Updated Team A' }));
        await assertFails(updateDoc(manager, { active: true }));
        await assertFails(updateDoc(manager, { deactivatedAt: deleteField() }));
        await assertFails(updateDoc(manager, { deactivatedBy: 'admin-a' }));
    });

    it.each(['admin-a', 'platform-admin', 'admin-c', 'parent'])('denies lifecycle edits by %s', async (uid) => {
        const team = doc(verifiedDb(uid, uid + '@example.com'), 'teams', 'team-a');
        await assertFails(updateDoc(team, deactivate(uid)));
        await assertFails(updateDoc(team, { active: false }));
        await assertFails(updateDoc(team, { archived: true }));
        await assertFails(updateDoc(team, { status: 'disabled' }));
    });

    it('denies anonymous deactivation', async () => {
        const db = testEnv.unauthenticatedContext().firestore();
        await assertFails(updateDoc(doc(db, 'teams', 'team-a'), { active: false }));
    });

    it('preserves verified, unambiguous legacy email ownership only without a UID', async () => {
        const email = 'legacy@example.com';
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, 'teams', 'legacy'), { ownerEmail: email });
            await setDoc(doc(db, 'teams', 'conflict'), {
                ownerId: '', ownerEmail: email, ownerEmailLower: 'other@example.com'
            });
            await updateDoc(doc(db, 'teams', 'team-a'), { ownerEmail: email });
        });
        const unverified = testEnv.authenticatedContext('legacy', { email, email_verified: false }).firestore();
        const verified = verifiedDb('legacy', email);
        await assertFails(updateDoc(doc(unverified, 'teams', 'legacy'), deactivate('legacy')));
        await assertFails(updateDoc(doc(verified, 'teams', 'conflict'), deactivate('legacy')));
        await assertFails(updateDoc(doc(verified, 'teams', 'team-a'), deactivate('legacy')));
        await assertSucceeds(updateDoc(doc(verified, 'teams', 'legacy'), deactivate('legacy')));
    });

    it('denies same-size adminEmail substitution by an ordinary team admin', async () => {
        const adminDb = verifiedDb('admin-a', 'admin-a@example.com');

        await assertFails(updateDoc(doc(adminDb, 'teams', 'team-a'), {
            adminEmails: ['admin-a@example.com', 'new-admin@example.com']
        }));
    });

    it('allows an ordinary team admin to update metadata while preserving adminEmails', async () => {
        const adminDb = verifiedDb('admin-a', 'admin-a@example.com');

        await assertSucceeds(updateDoc(doc(adminDb, 'teams', 'team-a'), {
            name: 'Updated Team A',
            adminEmails: ['admin-a@example.com', 'admin-b@example.com']
        }));
    });

    it('denies a cross-team admin metadata and grant mutation', async () => {
        const crossTeamAdminDb = verifiedDb('admin-c', 'admin-c@example.com');

        await assertFails(updateDoc(doc(crossTeamAdminDb, 'teams', 'team-a'), {
            name: 'Unauthorized update',
            adminEmails: ['admin-a@example.com', 'admin-c@example.com']
        }));
    });

    it('allows the owner to maintain the adminEmails grant set', async () => {
        const ownerDb = verifiedDb('owner-a', 'owner-a@example.com');

        await assertSucceeds(updateDoc(doc(ownerDb, 'teams', 'team-a'), {
            adminEmails: ['admin-a@example.com', 'owner-added@example.com']
        }));
    });

    it('allows a platform admin to maintain the adminEmails grant set', async () => {
        const platformAdminDb = verifiedDb('platform-admin', 'platform-admin@example.com');

        await assertSucceeds(updateDoc(doc(platformAdminDb, 'teams', 'team-a'), {
            adminEmails: ['platform-maintained@example.com']
        }));
    });
});
