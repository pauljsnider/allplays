import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

describe('resource assignment and packet Firestore rules', () => {
    it('runs the assignment suite in the emulator-backed CI step', () => {
        const { scripts } = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'));
        expect(scripts['test:storage-rules:ci']).toContain('tests/unit/resource-assignment-rules.test.js');
    });

    it('explicitly locks resourcePacketTeams, resourcePacketActors, and resourcePacketAccountBarriers to server-only access', () => {
        expect(rules).toContain('match /resourcePacketTeams/{teamId}/{subpath=**}');
        expect(rules).toContain('match /resourcePacketActors/{actorUid}/{subpath=**}');
        expect(rules).toContain('match /resourcePacketAccountBarriers/{barrierId}');
    });

    it('restricts packetCompletions document gets to exact parent-player scope and rejects playback-verification claims', () => {
        const blockStart = rules.indexOf('match /packetCompletions/{completionId}');
        const block = rules.slice(blockStart, blockStart + 1800);
        expect(block).toContain('allow get: if isTeamOwnerOrAdmin(teamId) || isOwnCompletion(resource.data);');
        expect(block).toContain('isParentForPlayer(teamId, d.childId)');
        expect(block).toContain("!d.keys().hasAny(['verifiedPlayback', 'playbackVerified', 'videoWatchCompleted'])");
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('resource assignment Firestore rules emulator coverage', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: 'demo-allplays',
            firestore: { rules }
        });
    }, 60_000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, 'teams/team-a'), {
                ownerId: 'coach-a',
                adminEmails: ['coach-a@example.com']
            });
            await setDoc(doc(db, 'teams/team-b'), {
                ownerId: 'coach-b',
                adminEmails: ['coach-b@example.com']
            });
            await setDoc(doc(db, 'users/global-admin'), { isAdmin: true });
            await setDoc(doc(db, 'users/coach-a'), { email: 'coach-a@example.com', coachOf: ['team-a'] });
            await setDoc(doc(db, 'users/coach-b'), { email: 'coach-b@example.com', coachOf: ['team-b'] });
            await setDoc(doc(db, 'users/parent-a'), {
                email: 'parent-a@example.com',
                parentTeamIds: ['team-a'],
                parentPlayerKeys: ['team-a::player-1']
            });
            await setDoc(doc(db, 'users/parent-sibling'), {
                email: 'parent-sibling@example.com',
                parentTeamIds: ['team-a'],
                parentPlayerKeys: ['team-a::player-2']
            });
            await setDoc(doc(db, 'users/parent-b'), {
                email: 'parent-b@example.com',
                parentTeamIds: ['team-b'],
                parentPlayerKeys: ['team-b::player-9']
            });

            // Server-owned resource packet documents.
            await setDoc(doc(db, 'resourcePacketTeams/team-a/assignments/assign-1'), {
                assignmentId: 'assign-1',
                teamId: 'team-a',
                playerIds: ['player-1'],
                title: 'Ball handling'
            });
            await setDoc(doc(db, 'resourcePacketTeams/team-a/tasks/task-1'), {
                teamId: 'team-a',
                assignmentId: 'assign-1',
                playerId: 'player-1',
                withdrawn: false
            });
            await setDoc(doc(db, 'resourcePacketTeams/team-a/resources/res-1'), {
                resourceId: 'res-1',
                title: 'Footwork drill'
            });
            await setDoc(doc(db, 'resourcePacketTeams/team-a/evidence/ev-1'), {
                assignmentId: 'assign-1',
                playerId: 'player-1',
                kind: 'practiced'
            });
            await setDoc(doc(db, 'resourcePacketActors/parent-a/records/rec-1'), {
                path: 'resourcePacketTeams/team-a/evidence/ev-1'
            });
            await setDoc(doc(db, 'resourcePacketAccountBarriers/barrier-1'), {
                deleted: false
            });

            for (const path of ['assignments/assign-1/versions/1', 'resources/res-1/versions/1', 'operations/op-1', 'outbox/delivery-1']) {
                await setDoc(doc(db, 'resourcePacketTeams/team-a/' + path), { assignmentId: 'assign-1' });
            }

            // Practice session packet completions.
            await setDoc(doc(db, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1'), {
                parentUserId: 'parent-a',
                childId: 'player-1',
                status: 'completed',
                completedAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            });
            await setDoc(doc(db, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-sibling__player-2'), {
                parentUserId: 'parent-sibling',
                childId: 'player-2',
                status: 'completed',
                completedAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            });
        });
    });

    afterAll(async () => {
        await testEnv?.cleanup();
    });

    function dbFor(uid, email = `${uid}@example.com`) {
        return testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    }

    it('rejects all direct client reads and writes to server-only resource packet collections across every role', async () => {
        const paths = [
            'resourcePacketTeams/team-a/assignments/assign-1',
            'resourcePacketTeams/team-a/assignments/assign-1/versions/1',
            'resourcePacketTeams/team-a/resources/res-1/versions/1',
            'resourcePacketTeams/team-a/operations/op-1',
            'resourcePacketTeams/team-a/outbox/delivery-1',
            'resourcePacketTeams/team-a/tasks/task-1',
            'resourcePacketTeams/team-a/resources/res-1',
            'resourcePacketTeams/team-a/evidence/ev-1',
            'resourcePacketActors/parent-a/records/rec-1',
            'resourcePacketAccountBarriers/barrier-1'
        ];
        const callers = [
            dbFor('global-admin'),
            dbFor('coach-a'),
            dbFor('coach-b'),
            dbFor('parent-a'),
            dbFor('parent-sibling'),
            dbFor('parent-b'),
            testEnv.unauthenticatedContext().firestore()
        ];

        for (const clientDb of callers) {
            for (const path of paths) {
                const record = doc(clientDb, path);
                await assertFails(getDoc(record));
                await assertFails(getDocs(record.parent));
                await assertFails(setDoc(doc(record.parent, 'new-record'), { forged: true }));
                await assertFails(setDoc(record, { forged: true }));
                await assertFails(deleteDoc(record));
            }
        }
    }, 60_000);

    it('keeps practice session lists separate from assignment queries and scoped to the team', async () => {
        const path = 'teams/team-a/practiceSessions/session-1/packetCompletions';
        const completions = await assertSucceeds(getDocs(collection(dbFor('coach-a'), path)));
        expect(completions.size).toBe(2);
        for (const db of [dbFor('parent-b'), dbFor('coach-b'), testEnv.unauthenticatedContext().firestore()]) {
            await assertFails(getDocs(collection(db, path)));
        }
    });

    it('enforces exact team and player boundaries on packetCompletions document gets and blocks verified playback claims', async () => {
        const coachA = dbFor('coach-a');
        const coachB = dbFor('coach-b');
        const parentA = dbFor('parent-a');
        const parentSibling = dbFor('parent-sibling');
        const parentB = dbFor('parent-b');

        // Authorized coach and exact linked parent can read their own team/child completion.
        await assertSucceeds(getDoc(doc(coachA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1')));
        await assertSucceeds(getDoc(doc(parentA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1')));

        // Cross-team coach, sibling-player parent, and cross-household/cross-team parents are denied.
        await assertFails(getDoc(doc(coachB, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1')));
        await assertFails(getDoc(doc(parentA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-sibling__player-2')));
        await assertFails(getDoc(doc(parentSibling, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1')));
        await assertFails(getDoc(doc(parentB, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1')));

        // Sibling/cross-team writes are rejected.
        await assertFails(setDoc(doc(parentA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-2'), {
            parentUserId: 'parent-a',
            childId: 'player-2',
            status: 'completed'
        }));
        await assertFails(setDoc(doc(coachB, 'teams/team-a/practiceSessions/session-1/packetCompletions/coach-b__player-1'), {
            parentUserId: 'coach-b',
            childId: 'player-1',
            status: 'completed'
        }));

        // Exercise the same valid creation with and without a playback claim.
        const next = doc(parentA, 'teams/team-a/practiceSessions/session-2/packetCompletions/parent-a__player-1');
        const completion = { parentUserId: 'parent-a', childId: 'player-1', status: 'completed' };
        await assertFails(setDoc(next, { ...completion, playbackVerified: true }));
        await assertSucceeds(setDoc(next, completion));

        // Neither coach nor parent may write verifiedPlayback / videoWatchCompleted claims.
        await assertFails(updateDoc(doc(parentA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1'), {
            verifiedPlayback: true,
            updatedAt: Timestamp.now()
        }));
        await assertFails(updateDoc(doc(coachA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1'), {
            videoWatchCompleted: true,
            updatedAt: Timestamp.now()
        }));

        // Normal status update without playback verification claims succeeds for exact parent and team coach.
        await assertSucceeds(updateDoc(doc(parentA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1'), {
            status: 'completed',
            updatedAt: Timestamp.now()
        }));
        await assertSucceeds(updateDoc(doc(coachA, 'teams/team-a/practiceSessions/session-1/packetCompletions/parent-a__player-1'), {
            status: 'completed',
            updatedAt: Timestamp.now()
        }));
    });
});
