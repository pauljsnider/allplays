import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import { collectionGroup, deleteDoc, doc, getDocs, query, runTransaction, setDoc, where } from 'firebase/firestore';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const hasFirestoreEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

function parseEmulatorHost(rawHost, fallbackPort) {
    const [host, portText] = String(rawHost || '').split(':');
    return {
        host: host || '127.0.0.1',
        port: Number(portText || fallbackPort)
    };
}

describe('membershipRequests cancel delete Firestore rules (#4436)', () => {
    it('restricts membershipRequests delete to the verified requesting parent and pending status', () => {
        const block = rules.match(/match \/membershipRequests\/\{requestId\} \{[\s\S]*?\n      \}/)?.[0] || '';
        expect(block).toContain('allow delete: if isVerifiedForSensitiveWrite()');
        expect(block).toContain('resource.data.requesterUserId == request.auth.uid');
        expect(block).toContain('requestId == request.auth.uid + "__" + resource.data.playerId');
        expect(block).toContain("resource.data.status == 'pending'");
    });

    describe.skipIf(!hasFirestoreEmulator)('Firestore emulator enforcement', () => {
        let testEnv;

        beforeAll(async () => {
            const firestore = parseEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST, 8080);
            testEnv = await initializeTestEnvironment({
                projectId: 'demo-allplays',
                firestore: {
                    host: firestore.host,
                    port: firestore.port,
                    rules
                }
            });
        }, 60000);

        beforeEach(async () => {
            await testEnv.clearFirestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const db = context.firestore();
                await setDoc(doc(db, 'teams/team-1/membershipRequests/parent-1__player-1'), {
                    requesterUserId: 'parent-1',
                    teamId: 'team-1',
                    playerId: 'player-1',
                    status: 'pending'
                });
                await setDoc(doc(db, 'teams/team-1/membershipRequests/parent-1__player-2'), {
                    requesterUserId: 'parent-1',
                    teamId: 'team-1',
                    playerId: 'player-2',
                    status: 'approved'
                });
            });
        });

        afterAll(async () => {
            await testEnv?.cleanup();
        });

        it('allows the verified requester to delete their own pending request', async () => {
            const db = testEnv.authenticatedContext('parent-1', { email: 'p1@example.com', email_verified: true }).firestore();
            await assertSucceeds(deleteDoc(doc(db, 'teams/team-1/membershipRequests/parent-1__player-1')));
        });

        const requestPath = 'teams/team-1/membershipRequests/parent-1__player-1';
        const email = 'fixture@example.test';
        const withdraw = db => runTransaction(db, async transaction => {
            const ref = doc(db, requestPath);
            const snapshot = await transaction.get(ref);
            if (!snapshot.exists() || snapshot.data().status !== 'pending') return false;
            transaction.delete(ref);
            return true;
        });

        it.each([
            ['verified', 'enforce', { email, email_verified: true }, [], true],
            ['unverified', 'enforce', { email, email_verified: false }, [], false],
            ['phone', 'enforce', {}, [], true],
            ['exempt claim', 'enforce', { email, email_verification_exempt: true }, [], true],
            ['exempt list', 'enforce', { email }, ['parent-1'], true],
            ['observe', 'observe', { email }, [], true],
            ['disabled', 'disabled', { email }, [], true],
            ['no policy', null, { email }, [], true]
        ])('applies verification policy in the transaction for %s', async (_, mode, claims, exemptUserIds, allowed) => {
            if (mode) await testEnv.withSecurityRulesDisabled(async ctx => {
                await setDoc(doc(ctx.firestore(), 'securityPolicies/verifiedEmail'), { mode, exemptUserIds });
            });
            const db = testEnv.authenticatedContext('parent-1', claims).firestore();
            const list = () => getDocs(query(collectionGroup(db, 'membershipRequests'), where('requesterUserId', '==', 'parent-1')));
            expect((await assertSucceeds(list())).docs.map(row => row.ref.path)).toContain(requestPath);
            if (allowed) expect(await assertSucceeds(withdraw(db))).toBe(true);
            else await assertFails(withdraw(db));
            const paths = (await assertSucceeds(list())).docs.map(row => row.ref.path);
            expect(paths.includes(requestPath)).toBe(!allowed);
            expect(paths).toContain('teams/team-1/membershipRequests/parent-1__player-2');
        });

        it('preserves denied, wrong-ID, foreign and signed-out controls, even for staff', async () => {
            const denied = 'teams/team-1/membershipRequests/parent-1__denied';
            const wrong = 'teams/team-1/membershipRequests/unrelated-id';
            await testEnv.withSecurityRulesDisabled(async ctx => {
                const db = ctx.firestore();
                await setDoc(doc(db, 'teams/team-1'), { ownerId: 'coach' });
                await setDoc(doc(db, denied), {
                    requesterUserId: 'parent-1', teamId: 'team-1', playerId: 'denied', status: 'denied'
                });
                await setDoc(doc(db, wrong), {
                    requesterUserId: 'parent-1', teamId: 'team-1', playerId: 'wrong', status: 'pending'
                });
            });
            const parent = testEnv.authenticatedContext('parent-1', { email, email_verified: true }).firestore();
            const coach = testEnv.authenticatedContext('coach', { email, email_verified: true }).firestore();
            const visitor = testEnv.unauthenticatedContext().firestore();
            await assertFails(deleteDoc(doc(parent, denied)));
            await assertFails(deleteDoc(doc(parent, wrong)));
            await assertFails(withdraw(coach));
            await assertFails(withdraw(visitor));
            expect((await getDocs(query(collectionGroup(parent, 'membershipRequests'),
                where('requesterUserId', '==', 'parent-1')))).docs.map(row => row.ref.path))
                .toEqual(expect.arrayContaining([requestPath, denied, wrong]));
        });

        it('denies deleting an approved request or another user request', async () => {
            const ownerDb = testEnv.authenticatedContext('parent-1', { email: 'p1@example.com', email_verified: true }).firestore();
            const otherDb = testEnv.authenticatedContext('parent-2', { email: 'p2@example.com', email_verified: true }).firestore();
            await assertFails(deleteDoc(doc(ownerDb, 'teams/team-1/membershipRequests/parent-1__player-2')));
            await assertFails(deleteDoc(doc(otherDb, 'teams/team-1/membershipRequests/parent-1__player-1')));
        });
    });
});
