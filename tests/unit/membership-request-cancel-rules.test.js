import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, setDoc } from 'firebase/firestore';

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

        it('denies deleting an approved request or another user request', async () => {
            const ownerDb = testEnv.authenticatedContext('parent-1', { email: 'p1@example.com', email_verified: true }).firestore();
            const otherDb = testEnv.authenticatedContext('parent-2', { email: 'p2@example.com', email_verified: true }).firestore();
            await assertFails(deleteDoc(doc(ownerDb, 'teams/team-1/membershipRequests/parent-1__player-2')));
            await assertFails(deleteDoc(doc(otherDb, 'teams/team-1/membershipRequests/parent-1__player-1')));
        });
    });
});
