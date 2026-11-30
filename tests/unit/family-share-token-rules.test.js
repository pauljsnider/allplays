import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
    collection,
    deleteDoc,
    doc,
    getDoc,
    getDocs,
    query,
    setDoc,
    Timestamp,
    updateDoc,
    where
} from 'firebase/firestore';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const familyShareTokenMatch = rules.match(/match \/familyShareTokens\/\{tokenId\} \{[\s\S]*?\n\s*}/);
const familyShareTokenRules = familyShareTokenMatch?.[0] || '';

describe('family share token Firestore rules', () => {
    it('restricts raw familyShareTokens reads to the token owner and global admins', () => {
        expect(familyShareTokenRules).toContain('match /familyShareTokens/{tokenId}');
        expect(familyShareTokenRules).toContain(
            'allow get: if (isSignedIn() && resource.data.ownerUserId == request.auth.uid) ||\n                    isGlobalAdmin();'
        );
        expect(familyShareTokenRules).toContain(
            'allow list: if (isSignedIn() && resource.data.ownerUserId == request.auth.uid) ||\n                     isGlobalAdmin();'
        );
        expect(familyShareTokenRules).not.toContain("resource.data.get('active'");
        expect(familyShareTokenRules).not.toContain("resource.data.get('revoked'");
    });

    it('requires expiresAt on owner-created and owner-updated share tokens', () => {
        expect(familyShareTokenRules).toContain('request.resource.data.expiresAt is timestamp');
        expect(familyShareTokenRules).toContain('request.resource.data.expiresAt > request.time');
    });

    it('prevents token owners from reassigning bearer tokens to another user', () => {
        expect(familyShareTokenRules).toContain('request.resource.data.ownerUserId == resource.data.ownerUserId');
    });

    it('reserves management access for verified owners and global admins', () => {
        expect(familyShareTokenRules).toContain('isSignedIn() && resource.data.ownerUserId == request.auth.uid');
        expect(familyShareTokenRules).toContain('isGlobalAdmin()');
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('family share token Firestore rules emulator actor matrix', () => {
    const tokenId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const ownerUid = 'owner-user-1';
    const otherUid = 'other-user-2';
    const adminUid = 'platform-admin-1';
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: `demo-allplays-family-share-${Date.now()}`,
            firestore: { rules }
        });
    }, 60_000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, 'users', adminUid), {
                email: 'admin@example.com',
                isAdmin: true
            });
            await setDoc(doc(db, 'familyShareTokens', tokenId), {
                ownerUserId: ownerUid,
                label: 'Grandma schedule',
                active: true,
                expiresAt: Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000),
                children: [
                    { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Sam' }
                ],
                extraCalendarUrls: [
                    'https://calendar.example.com/private.ics?secret=SENTINEL_SECRET'
                ]
            });
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    it('denies anonymous get and list reads of active, unexpired familyShareTokens documents', async () => {
        const anonDb = testEnv.unauthenticatedContext().firestore();

        await assertFails(getDoc(doc(anonDb, 'familyShareTokens', tokenId)));
        await assertFails(getDocs(collection(anonDb, 'familyShareTokens')));
        await assertFails(getDocs(query(
            collection(anonDb, 'familyShareTokens'),
            where('ownerUserId', '==', ownerUid)
        )));
    });

    it('denies unrelated authenticated users from reading or listing another owner token document', async () => {
        const otherDb = testEnv.authenticatedContext(otherUid, {
            email: 'other@example.com',
            email_verified: true
        }).firestore();

        await assertFails(getDoc(doc(otherDb, 'familyShareTokens', tokenId)));
        await assertFails(getDocs(query(
            collection(otherDb, 'familyShareTokens'),
            where('ownerUserId', '==', ownerUid)
        )));
    });

    it('allows the token owner to read, list, create, update, revoke, and delete their own share tokens', async () => {
        const ownerDb = testEnv.authenticatedContext(ownerUid, {
            email: 'owner@example.com',
            email_verified: true
        }).firestore();

        const existingSnap = await assertSucceeds(getDoc(doc(ownerDb, 'familyShareTokens', tokenId)));
        expect(existingSnap.exists()).toBe(true);
        expect(existingSnap.data().ownerUserId).toBe(ownerUid);

        const listed = await assertSucceeds(getDocs(query(
            collection(ownerDb, 'familyShareTokens'),
            where('ownerUserId', '==', ownerUid)
        )));
        expect(listed.docs.map((entry) => entry.id)).toEqual([tokenId]);

        const createdTokenId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
        const futureExpiry = Timestamp.fromMillis(Date.now() + 14 * 24 * 60 * 60 * 1000);
        await assertSucceeds(setDoc(doc(ownerDb, 'familyShareTokens', createdTokenId), {
            ownerUserId: ownerUid,
            label: 'Aunt schedule',
            active: true,
            expiresAt: futureExpiry,
            children: []
        }));

        await assertSucceeds(updateDoc(doc(ownerDb, 'familyShareTokens', createdTokenId), {
            active: false,
            revoked: true,
            expiresAt: futureExpiry
        }));

        await assertFails(updateDoc(doc(ownerDb, 'familyShareTokens', createdTokenId), {
            ownerUserId: otherUid,
            expiresAt: futureExpiry
        }));

        await assertSucceeds(deleteDoc(doc(ownerDb, 'familyShareTokens', createdTokenId)));
    });

    it('allows a platform admin to get, list, and delete familyShareTokens documents', async () => {
        const adminDb = testEnv.authenticatedContext(adminUid, {
            email: 'admin@example.com',
            email_verified: true
        }).firestore();

        const snap = await assertSucceeds(getDoc(doc(adminDb, 'familyShareTokens', tokenId)));
        expect(snap.exists()).toBe(true);
        const listed = await assertSucceeds(getDocs(collection(adminDb, 'familyShareTokens')));
        expect(listed.docs.map((entry) => entry.id)).toEqual([tokenId]);
        await assertSucceeds(deleteDoc(doc(adminDb, 'familyShareTokens', tokenId)));
    });
});
