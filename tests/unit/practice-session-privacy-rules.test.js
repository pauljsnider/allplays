import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const dbSource = readFileSync(resolve(process.cwd(), 'js/db.js'), 'utf8');
const parentDashboardSource = readFileSync(resolve(process.cwd(), 'parent-dashboard.html'), 'utf8');
const scheduleServiceSource = readFileSync(resolve(process.cwd(), 'apps/app/src/lib/scheduleService.ts'), 'utf8');

const practiceSessionsMatch = rules.match(
    /match \/practiceSessions\/\{sessionId\} \{[\s\S]*?match \/packetCompletions\/\{completionId\}/
);
const practiceSessionRuleBlock = practiceSessionsMatch?.[0] || '';

describe('practice session privacy rules and client boundaries (#5063)', () => {
    it('restricts direct canonical practiceSessions reads to team owners and admins', () => {
        expect(practiceSessionRuleBlock).toContain('allow read: if isTeamOwnerOrAdmin(teamId);');
        expect(practiceSessionRuleBlock).not.toContain('allow read: if isTeamOwnerOrAdmin(teamId) || isParentForTeam(teamId);');
        expect(practiceSessionRuleBlock).toContain('allow create, update, delete: if isTeamOwnerOrAdmin(teamId);');
    });

    it('routes legacy parent-dashboard.html through getParentPracticeSessions without direct practiceSessions fallback', () => {
        expect(parentDashboardSource).toContain('getParentPracticeSessions');
        expect(parentDashboardSource).not.toContain('getPracticeSessions(');
        const fnStart = dbSource.indexOf('export async function getParentPracticeSessions(');
        const fnEnd = dbSource.indexOf('export async function createPracticeSession(', fnStart);
        const parentWrapperSlice = dbSource.slice(fnStart, fnEnd);
        expect(parentWrapperSlice).toContain("httpsCallable(functions, 'listParentPracticeSessions')");
        expect(parentWrapperSlice).not.toContain('getDocs(');
        expect(parentWrapperSlice).not.toContain('collection(db,');
        expect(parentWrapperSlice).not.toContain('getPracticeSessions(');
    });

    it('routes React/Capacitor parent schedule loaders through the callable without direct practiceSessions fallback', () => {
        const fnStart = scheduleServiceSource.indexOf('async function loadParentPracticeSessions(');
        const fnEnd = scheduleServiceSource.indexOf('async function loadRsvps(', fnStart);
        const loaderSlice = scheduleServiceSource.slice(fnStart, fnEnd);
        expect(loaderSlice).toContain("callNativeFirebaseFunction(\n      'listParentPracticeSessions'");
        expect(loaderSlice).toContain('getParentPracticeSessions(teamId, range)');
        expect(loaderSlice).toContain('getParentPracticeSessionByEvent(teamId, normalizedEventId)');
        expect(loaderSlice).not.toContain('nativeListCollection');
        expect(loaderSlice).not.toContain('nativeQueryPracticeSessionDocuments');
        expect(loaderSlice).not.toContain('nativeRunQuery');
        expect(loaderSlice).not.toContain('getPracticeSessions(');
        expect(loaderSlice).not.toContain('getPracticeSessionByEvent(');
    });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('practice session privacy rules engine coverage (#5063)', () => {
    let testEnv;

    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: `allplays-practice-privacy-${Date.now()}`,
            firestore: { rules }
        });
    }, 60000);

    beforeEach(async () => {
        await testEnv.clearFirestore();
        await testEnv.withSecurityRulesDisabled(async (context) => {
            const db = context.firestore();
            await setDoc(doc(db, 'teams/team-1'), {
                ownerId: 'owner-1',
                adminEmails: ['admin@example.com'],
                isPublic: true
            });
            await setDoc(doc(db, 'users/parent-1'), {
                parentTeamIds: ['team-1'],
                parentPlayerKeys: ['team-1__player-1'],
                parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
            });
            await setDoc(doc(db, 'users/parent-2'), {
                parentTeamIds: ['team-1'],
                parentPlayerKeys: ['team-1__player-2'],
                parentOf: [{ teamId: 'team-1', playerId: 'player-2' }]
            });
            await setDoc(doc(db, 'users/other-parent'), {
                parentTeamIds: ['team-2'],
                parentPlayerKeys: ['team-2__player-9'],
                parentOf: [{ teamId: 'team-2', playerId: 'player-9' }]
            });
            await setDoc(doc(db, 'teams/team-1/practiceSessions/session-1'), {
                eventId: 'practice-1',
                title: 'Evening Practice',
                date: new Date('2026-06-15T18:00:00.000Z'),
                attendance: {
                    rosterSize: 2,
                    players: [
                        { playerId: 'player-1', displayName: 'Child 1', status: 'present', note: 'On time' },
                        { playerId: 'player-2', displayName: 'Child 2', status: 'absent', note: 'Sick note' }
                    ]
                }
            });
        });
    });

    afterAll(async () => {
        if (testEnv) {
            await testEnv.cleanup();
        }
    });

    it('denies team parents direct get and list access to canonical practiceSessions documents', async () => {
        const parentDb = testEnv.authenticatedContext('parent-1', {
            email: 'parent1@example.com',
            email_verified: true
        }).firestore();
        const otherParentDb = testEnv.authenticatedContext('other-parent', {
            email: 'other@example.com',
            email_verified: true
        }).firestore();
        const anonDb = testEnv.unauthenticatedContext().firestore();

        await assertFails(getDoc(doc(parentDb, 'teams/team-1/practiceSessions/session-1')));
        await assertFails(getDocs(collection(parentDb, 'teams/team-1/practiceSessions')));
        await assertFails(getDoc(doc(otherParentDb, 'teams/team-1/practiceSessions/session-1')));
        await assertFails(getDoc(doc(anonDb, 'teams/team-1/practiceSessions/session-1')));
    });

    it('preserves direct get, list, and attendance write access for team owners and admins', async () => {
        const ownerDb = testEnv.authenticatedContext('owner-1', {
            email: 'owner@example.com',
            email_verified: true
        }).firestore();
        const adminDb = testEnv.authenticatedContext('admin-uid', {
            email: 'admin@example.com',
            email_verified: true
        }).firestore();

        const ownerSnap = await assertSucceeds(getDoc(doc(ownerDb, 'teams/team-1/practiceSessions/session-1')));
        expect(ownerSnap.data().attendance.players).toHaveLength(2);
        await assertSucceeds(getDocs(collection(ownerDb, 'teams/team-1/practiceSessions')));

        const adminSnap = await assertSucceeds(getDoc(doc(adminDb, 'teams/team-1/practiceSessions/session-1')));
        expect(adminSnap.data().attendance.players).toHaveLength(2);
        await assertSucceeds(updateDoc(doc(adminDb, 'teams/team-1/practiceSessions/session-1'), {
            'attendance.rosterSize': 3
        }));
    });
});
