import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadNotificationInternals } = require('./send-category-notification-test-helpers.cjs');

function makeSnapshot(ref, data, exists = true) {
    return {
        id: ref.id,
        ref,
        exists,
        data: () => (data == null ? data : JSON.parse(JSON.stringify(data)))
    };
}

function makeChange(ref, beforeData, afterData) {
    return {
        before: makeSnapshot(ref, beforeData, beforeData != null),
        after: makeSnapshot(ref, afterData, afterData != null)
    };
}

test('notifyGameCreated sends a schedule notification once and records audit output', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { schedule: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { schedule: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-1');
        const snapshot = makeSnapshot(ref, {
            title: 'Game at Lions',
            type: 'game',
            opponent: 'Lions',
            date: '2026-06-20T16:00:00.000Z',
            createdBy: 'coach-1'
        });
        const context = { params: { teamId: 'team-1', gameId: 'game-1' } };

        const firstResult = await moduleExports.notifyGameCreated(snapshot, context);
        const secondResult = await moduleExports.notifyGameCreated(snapshot, context);

        assert.equal(firstResult?.successCount, 1);
        assert.equal(secondResult, null);
        assert.equal(env.counts.dedupTransactions, 2);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'New game: Game at Lions');
        assert.equal(env.messagingCalls[0].body, 'Opponent: Lions. Starts Sat, Jun 20, 11:00 AM');
        assert.equal(env.messagingCalls[0].data.category, 'schedule');
        assert.equal(env.messagingCalls[0].data.eventId, 'game-1');
        assert.equal(env.messagingCalls[0].data.appRoute, '/schedule/team-1/game-1');
        assert.equal(env.auditWrites.length, 1);
        assert.equal(env.auditWrites[0].value.category, 'schedule');
        assert.equal(env.auditWrites[0].value.appRoute, '/schedule/team-1/game-1');
        assert.equal(env.auditWrites[0].value.dedupGuardApplied, true);
    } finally {
        cleanup();
    }
});

test('notifyGameCreated writes schedule inbox items for recipients without push devices', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1', 'parent-2'],
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'] }
        },
        preferenceDocs: {
            'users/parent-1/notificationPreferences/team-1': { schedule: true }
        },
        indexedRecipients: [
            { uid: 'coach-1', roles: ['staff'], tokens: [], categories: { schedule: true } },
            { uid: 'parent-2', roles: ['parent'], deviceId: 'parent-device', token: 'parent-token', categories: { schedule: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-tokenless');
        const result = await moduleExports.notifyGameCreated(makeSnapshot(ref, {
            title: 'Game at Lions',
            type: 'game',
            opponent: 'Lions',
            date: '2026-06-20T16:00:00.000Z',
            createdBy: 'coach-1'
        }), { params: { teamId: 'team-1', gameId: 'game-tokenless' } });

        assert.equal(result?.successCount, 1);
        assert.deepEqual(env.messagingCalls.map((call) => call.tokens), [['parent-token']]);
        assert.deepEqual(env.inboxWrites.map((write) => write.uid).sort(), ['parent-1', 'parent-2']);
        assert.deepEqual(env.auditWrites[0].value.targetUserIds.sort(), ['parent-1', 'parent-2']);
        assert.equal(
            env.dedupWrites.some((write) => write.path === 'teams/team-1/notificationRecipients/parent-1'),
            true
        );
    } finally {
        cleanup();
    }
});

test('notifyGameCreated falls back to and backfills a tokenless recipient missing from a partial index', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1', 'parent-2'],
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'] }
        },
        indexedRecipients: [
            { uid: 'parent-2', roles: ['parent'], deviceId: 'parent-device', token: 'parent-token', categories: { schedule: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-partial-index');
        const result = await moduleExports.notifyGameCreated(makeSnapshot(ref, {
            title: 'Game at Lions',
            type: 'game',
            opponent: 'Lions',
            date: '2026-06-20T16:00:00.000Z',
            createdBy: 'coach-1'
        }), { params: { teamId: 'team-1', gameId: 'game-partial-index' } });

        assert.equal(result?.successCount, 1);
        assert.deepEqual(env.messagingCalls.map((call) => call.tokens), [['parent-token']]);
        assert.deepEqual(env.inboxWrites.map((write) => write.uid).sort(), ['parent-1', 'parent-2']);
        assert.equal(env.dedupWrites.some((write) => write.path === 'teams/team-1/notificationRecipients/parent-1'), true);
    } finally {
        cleanup();
    }
});

test('notifyGameCreated sends one team summary for schedule import batches over three events', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', name: 'Team Bears', adminEmails: [] },
        parentUserIds: ['parent-1'],
        authGetUsersErrors: Array.from({ length: 3 }, () => Object.assign(new Error('Auth outage'), { code: 'auth/internal-error' })),
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { schedule: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { schedule: true } }
        ]
    });

    try {
        const importBatchId = 'schedule-import-1';
        const importedEvents = [
            { id: 'import-game-1', type: 'game', title: 'Game at Lions' },
            { id: 'import-practice-1', type: 'practice', title: 'Tuesday practice' },
            { id: 'import-game-2', type: 'game', title: 'Game vs Tigers' },
            { id: 'import-practice-2', type: 'practice', title: 'Thursday practice' }
        ];
        let finalResult = null;

        for (const [index, event] of importedEvents.entries()) {
            const ref = env.firestoreState.doc(`teams/team-1/games/${event.id}`);
            const snapshot = makeSnapshot(ref, {
                title: event.title,
                type: event.type,
                date: `2026-06-2${index}T16:00:00.000Z`,
                createdBy: 'coach-1',
                importBatch: {
                    batchId: importBatchId,
                    totalCount: importedEvents.length,
                    rowNumber: index + 1,
                    importedBy: 'coach-1'
                }
            });
            const context = { params: { teamId: 'team-1', gameId: event.id } };
            let result;
            if (index === importedEvents.length - 1) {
                await assert.rejects(moduleExports.notifyGameCreated(snapshot, context),
                    (error) => error.notificationAuthResolutionFailed === true);
                const released = (await env.firestoreState.doc(
                    `teams/team-1/scheduleImportNotificationBatches/${importBatchId}`
                ).get()).data();
                assert.equal(released.notificationClaimedAt, undefined);
                assert.equal(released.notificationClaimedByGameId, undefined);
            }
            result = await moduleExports.notifyGameCreated(snapshot, context);

            if (index < importedEvents.length - 1) {
                assert.equal(result, null);
            } else {
                finalResult = result;
            }
        }

        assert.deepEqual(finalResult, {
            title: 'Schedule import complete',
            body: 'Imported 4 schedule events for Team Bears (2 games, 2 practices).'
        });
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, 'Schedule import complete');
        assert.equal(env.messagingCalls[0].body, 'Imported 4 schedule events for Team Bears (2 games, 2 practices).');
        assert.equal(env.messagingCalls[0].data.category, 'schedule');
        assert.equal(env.messagingCalls[0].data.appRoute, '/schedule?teamId=team-1');
        assert.equal(env.auditWrites.length, 1);
        assert.equal(env.auditWrites[0].value.body, 'Imported 4 schedule events for Team Bears (2 games, 2 practices).');

        const scheduleDedupWrites = env.dedupWrites.filter((write) => (
            write.path.startsWith('teams/team-1/notificationSendLog/')
            && write.value?.category === 'schedule'
        ));
        assert.equal(scheduleDedupWrites.length, 5);
        assert.equal(scheduleDedupWrites.some((write) => write.value.dedupKey === `import-batch:${importBatchId}`), true);
        assert.deepEqual(
            scheduleDedupWrites
                .filter((write) => !write.value.dedupKey)
                .map((write) => write.value.gameId)
                .sort(),
            importedEvents.map((event) => event.id).sort()
        );
    } finally {
        cleanup();
    }
});

test('notifyGameUpdated does not double-push an imported event after its batch summary', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', name: 'Team Bears', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { schedule: true } }
        ]
    });

    try {
        const importBatchId = 'schedule-import-2';
        for (let index = 0; index < 4; index += 1) {
            const gameId = `imported-event-${index + 1}`;
            const ref = env.firestoreState.doc(`teams/team-1/games/${gameId}`);
            const snapshot = makeSnapshot(ref, {
                title: `Imported event ${index + 1}`,
                type: 'game',
                date: `2026-07-0${index + 1}T18:00:00.000Z`,
                createdBy: 'coach-1',
                importBatch: {
                    batchId: importBatchId,
                    totalCount: 4,
                    rowNumber: index + 1,
                    importedBy: 'coach-1'
                }
            });
            await moduleExports.notifyGameCreated(snapshot, { params: { teamId: 'team-1', gameId } });
        }

        const updateRef = env.firestoreState.doc('teams/team-1/games/imported-event-1');
        const updateResult = await moduleExports.notifyGameUpdated(
            makeChange(
                updateRef,
                { title: 'Imported event 1', date: '2026-07-01T18:00:00.000Z', location: 'Field 1' },
                { title: 'Imported event 1', date: '2026-07-01T19:00:00.000Z', location: 'Field 1', updatedBy: 'coach-1' }
            ),
            { params: { teamId: 'team-1', gameId: 'imported-event-1' } }
        );

        assert.equal(updateResult, null);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'Schedule import complete');
        assert.equal(env.auditWrites.length, 1);
    } finally {
        cleanup();
    }
});

test('notifyGameCreated respects schedule preferences for practices and skips sends when disabled', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { practice: true, schedule: false } }
        ],
        preferenceDocs: {
            'users/parent-1/notificationPreferences/team-1': { schedule: false, practice: true }
        },
        deviceDocs: {
            'parent-1': [
                { id: 'parent-device', token: 'parent-token' }
            ]
        }
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/practice-1');
        const snapshot = makeSnapshot(ref, {
            title: 'Wednesday practice',
            type: 'practice',
            date: '2026-06-21T16:00:00.000Z',
            createdBy: 'coach-1'
        });
        const context = { params: { teamId: 'team-1', gameId: 'practice-1' } };

        const result = await moduleExports.notifyGameCreated(snapshot, context);

        assert.equal(result, null);
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(env.auditWrites.length, 0);
        assert.equal(env.counts.dedupTransactions, 0);
    } finally {
        cleanup();
    }
});

test('notifyGameCreated sends a practice notification once and records audit output', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { schedule: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { schedule: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/practice-2');
        const snapshot = makeSnapshot(ref, {
            title: 'Thursday practice',
            type: 'practice',
            date: '2026-06-22T16:00:00.000Z',
            createdBy: 'coach-1'
        });
        const context = { params: { teamId: 'team-1', gameId: 'practice-2' } };

        const firstResult = await moduleExports.notifyGameCreated(snapshot, context);
        const secondResult = await moduleExports.notifyGameCreated(snapshot, context);

        assert.equal(firstResult?.successCount, 1);
        assert.equal(secondResult, null);
        assert.equal(env.counts.dedupTransactions, 2);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'New practice: Thursday practice');
        assert.equal(env.messagingCalls[0].body, 'Starts Mon, Jun 22, 11:00 AM');
        assert.equal(env.messagingCalls[0].data.category, 'schedule');
        assert.equal(env.messagingCalls[0].data.appRoute, '/schedule/team-1/practice-2');
        assert.equal(env.auditWrites.length, 1);
        assert.equal(env.auditWrites[0].value.category, 'schedule');
        assert.equal(env.auditWrites[0].value.dedupGuardApplied, true);
    } finally {
        cleanup();
    }
});

test('notifyGameCreated sends one schedule notification for a recurring practice series master', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { schedule: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { schedule: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/practice-series-1');
        const snapshot = makeSnapshot(ref, {
            title: 'Monday skills',
            type: 'practice',
            date: '2026-06-29T16:00:00.000Z',
            createdBy: 'coach-1',
            isSeriesMaster: true,
            seriesId: 'series-1',
            recurrence: {
                freq: 'weekly',
                interval: 1,
                byDays: ['MO'],
                count: 6
            }
        });
        const context = { params: { teamId: 'team-1', gameId: 'practice-series-1' } };

        const result = await moduleExports.notifyGameCreated(snapshot, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, 'New practice series: Monday skills');
        assert.equal(env.messagingCalls[0].body, 'Starts Mon, Jun 29, 11:00 AM');
        assert.equal(env.messagingCalls[0].data.category, 'schedule');
        assert.equal(env.messagingCalls[0].data.eventId, 'practice-series-1');
        assert.equal(env.messagingCalls[0].data.appRoute, '/schedule/team-1/practice-series-1');
        assert.equal(env.auditWrites.length, 1);
        assert.equal(env.auditWrites[0].value.category, 'schedule');

        const scheduleDedupWrites = env.dedupWrites.filter((write) => (
            write.path.startsWith('teams/team-1/notificationSendLog/')
            && write.value?.category === 'schedule'
        ));
        assert.equal(scheduleDedupWrites.length, 1);
        assert.equal(scheduleDedupWrites[0].value.gameId, 'practice-series-1');
    } finally {
        cleanup();
    }
});

test('notifyRideOfferCreated notifies team parents except the driver and marks near events time-sensitive', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['driver-1', 'parent-2'],
        gameDocs: {
            'game-1': {
                title: "Saturday's game",
                date: new Date(Date.now() + (90 * 60 * 1000)).toISOString()
            }
        },
        indexedTargets: [
            { uid: 'driver-1', deviceId: 'driver-device', token: 'driver-token', categories: { rideshare: true } },
            { uid: 'parent-2', deviceId: 'parent-device', token: 'parent-token', categories: { rideshare: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-1/rideOffers/offer-1');
        const snapshot = makeSnapshot(ref, {
            driverUserId: 'driver-1',
            seatCapacity: 3,
            seatCountConfirmed: 0,
            status: 'open'
        });

        const result = await moduleExports.notifyRideOfferCreated(snapshot, {
            params: { teamId: 'team-1', gameId: 'game-1', offerId: 'offer-1' }
        });

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, "Ride offered to Saturday's game — 3 seats");
        assert.equal(env.messagingCalls[0].data.category, 'rideshare');
        assert.equal(env.messagingCalls[0].data.appRoute, '/schedule/team-1/game-1?section=rideshare');
        assert.equal(env.messagingCalls[0].android?.priority, 'high');
        assert.equal(env.messagingCalls[0].apns?.payload?.aps?.['interruption-level'], 'time-sensitive');
        assert.equal(env.auditWrites[0].value.category, 'rideshare');
    } finally {
        cleanup();
    }
});

test('notifyRideClaimCreated targets only the driver with remaining-seat copy', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['driver-1', 'parent-2'],
        gameDocs: {
            'game-1': {
                title: "Saturday's game",
                date: '2026-06-28T16:00:00.000Z'
            }
        },
        rideOfferDocs: {
            'game-1/offer-1': {
                driverUserId: 'driver-1',
                seatCapacity: 3,
                seatCountConfirmed: 0,
                status: 'open'
            }
        },
        indexedTargets: [
            { uid: 'driver-1', deviceId: 'driver-device', token: 'driver-token', categories: { rideshare: true } },
            { uid: 'parent-2', deviceId: 'parent-device', token: 'parent-token', categories: { rideshare: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-1/rideOffers/offer-1/requests/request-1');
        const snapshot = makeSnapshot(ref, {
            parentUserId: 'parent-2',
            childId: 'player-2',
            childName: 'Sam Parker',
            status: 'pending'
        });

        const result = await moduleExports.notifyRideClaimCreated(snapshot, {
            params: { teamId: 'team-1', gameId: 'game-1', offerId: 'offer-1', requestId: 'request-1' }
        });

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['driver-token']);
        assert.equal(env.messagingCalls[0].title, 'Sam P. claimed a seat — 2 seats left');
        assert.equal(env.messagingCalls[0].data.category, 'rideshare');
        assert.equal(env.messagingCalls[0].data.appRoute, '/schedule/team-1/game-1?section=rideshare');
        assert.equal(env.auditWrites[0].value.category, 'rideshare');
    } finally {
        cleanup();
    }
});

test('notifyRideClaimUpdated notifies the driver when a prior request is reactivated', async () => {
    const requestedAt = { seconds: 1800000000, nanoseconds: 0 };
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['driver-1', 'parent-2'],
        gameDocs: {
            'game-1': {
                title: "Saturday's game",
                date: '2026-06-28T16:00:00.000Z'
            }
        },
        rideOfferDocs: {
            'game-1/offer-1': {
                driverUserId: 'driver-1',
                seatCapacity: 3,
                seatCountConfirmed: 1,
                status: 'open'
            }
        },
        indexedTargets: [
            { uid: 'driver-1', deviceId: 'driver-device', token: 'driver-token', categories: { rideshare: true } },
            { uid: 'parent-2', deviceId: 'parent-device', token: 'parent-token', categories: { rideshare: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-1/rideOffers/offer-1/requests/parent-2__player-2');
        const result = await moduleExports.notifyRideClaimUpdated(
            makeChange(ref, {
                parentUserId: 'parent-2',
                childId: 'player-2',
                childName: 'Sam Parker',
                status: 'waitlisted',
                requestedAt: { seconds: 1799999900, nanoseconds: 0 }
            }, {
                parentUserId: 'parent-2',
                childId: 'player-2',
                childName: 'Sam Parker',
                status: 'pending',
                requestedAt
            }),
            { params: { teamId: 'team-1', gameId: 'game-1', offerId: 'offer-1', requestId: 'parent-2__player-2' } }
        );

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['driver-token']);
        assert.equal(env.messagingCalls[0].title, 'Sam P. claimed a seat — 1 seat left');
        assert.equal(env.messagingCalls[0].data.category, 'rideshare');
    } finally {
        cleanup();
    }
});

test('notifyRideClaimUpdated ignores ordinary pending request edits without a new requestedAt', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['driver-1', 'parent-2'],
        rideOfferDocs: {
            'game-1/offer-1': {
                driverUserId: 'driver-1',
                seatCapacity: 3,
                seatCountConfirmed: 0,
                status: 'open'
            }
        },
        indexedTargets: [
            { uid: 'driver-1', deviceId: 'driver-device', token: 'driver-token', categories: { rideshare: true } }
        ]
    });

    try {
        const requestedAt = { seconds: 1800000000, nanoseconds: 0 };
        const ref = env.firestoreState.doc('teams/team-1/games/game-1/rideOffers/offer-1/requests/parent-2__player-2');
        const result = await moduleExports.notifyRideClaimUpdated(
            makeChange(ref, {
                parentUserId: 'parent-2',
                childId: 'player-2',
                childName: 'Sam',
                status: 'pending',
                requestedAt
            }, {
                parentUserId: 'parent-2',
                childId: 'player-2',
                childName: 'Sam Parker',
                status: 'pending',
                requestedAt
            }),
            { params: { teamId: 'team-1', gameId: 'game-1', offerId: 'offer-1', requestId: 'parent-2__player-2' } }
        );

        assert.equal(result, null);
        assert.equal(env.messagingCalls.length, 0);
    } finally {
        cleanup();
    }
});

test('notifyRideOfferCancelled targets only active claimants and respects rideshare preferences', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['driver-1', 'parent-2', 'parent-3'],
        gameDocs: {
            'game-1': {
                title: "Saturday's game",
                date: '2026-06-28T16:00:00.000Z'
            }
        },
        rideRequestDocs: {
            'game-1/offer-1': [
                { id: 'request-1', parentUserId: 'parent-2', status: 'confirmed' },
                { id: 'request-2', parentUserId: 'parent-3', status: 'pending' }
            ]
        },
        indexedTargets: [
            { uid: 'parent-2', deviceId: 'claimant-device', token: 'claimant-token', categories: { rideshare: true } },
            { uid: 'parent-3', deviceId: 'opt-out-device', token: 'opt-out-token', categories: { rideshare: false } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-1/rideOffers/offer-1');
        const result = await moduleExports.notifyRideOfferCancelled(
            makeChange(ref, {
                driverUserId: 'driver-1',
                status: 'open'
            }, {
                driverUserId: 'driver-1',
                status: 'cancelled'
            }),
            { params: { teamId: 'team-1', gameId: 'game-1', offerId: 'offer-1' } }
        );

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['claimant-token']);
        assert.equal(env.messagingCalls[0].title, "Ride canceled for Saturday's game");
        assert.equal(env.messagingCalls[0].data.category, 'rideshare');
        assert.equal(env.auditWrites[0].value.category, 'rideshare');
    } finally {
        cleanup();
    }
});

test('notifyRideOfferCancelled ignores a normal closed offer transition', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['driver-1', 'parent-2'],
        rideRequestDocs: {
            'game-1/offer-1': [
                { id: 'request-1', parentUserId: 'parent-2', status: 'confirmed' }
            ]
        },
        indexedTargets: [
            { uid: 'parent-2', deviceId: 'claimant-device', token: 'claimant-token', categories: { rideshare: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-1/rideOffers/offer-1');
        const result = await moduleExports.notifyRideOfferCancelled(
            makeChange(ref, {
                driverUserId: 'driver-1',
                status: 'open'
            }, {
                driverUserId: 'driver-1',
                status: 'closed'
            }),
            { params: { teamId: 'team-1', gameId: 'game-1', offerId: 'offer-1' } }
        );

        assert.equal(result, null);
        assert.equal(env.messagingCalls.length, 0);
    } finally {
        cleanup();
    }
});

test('notifyGameUpdated sends liveScore notifications and records once-only audit state', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        authGetUsersErrors: Array.from({ length: 3 }, () => Object.assign(new Error('Auth outage'), { code: 'auth/internal-error' })),
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { liveScore: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveScore: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-2');
        const change = makeChange(ref, { homeScore: 10, awayScore: 8 }, { homeScore: 12, awayScore: 8, updatedBy: 'coach-1' });
        const context = { params: { teamId: 'team-1', gameId: 'game-2' } };

        await assert.rejects(moduleExports.notifyGameUpdated(change, context),
            (error) => error.notificationAuthResolutionFailed === true);
        assert.equal(env.counts.dedupTransactions, 0);
        const result = await moduleExports.notifyGameUpdated(change, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].data.category, 'liveScore');
        assert.match(env.messagingCalls[0].data.link, /^https:\/\/allplays\.ai\/live-game-overlay\.html\?teamId=/);
        assert.equal(env.auditWrites.length, 1);
        assert.equal(env.auditWrites[0].value.category, 'liveScore');
        assert.equal(env.auditWrites[0].value.dedupGuardApplied, false);
    } finally {
        cleanup();
    }
});

const finalGame = {
    status: 'completed',
    liveStatus: 'completed',
    homeScore: 6,
    awayScore: 2,
    title: 'Weekend game',
    opponent: 'Tigers',
    location: 'Field 1',
    date: '2026-06-20T23:00:00.000Z',
    timeZone: 'America/Los_Angeles',
    updatedBy: 'coach-1'
};

function loadGameUpdateFixture({ teamId = 'team-1', gameId = 'game-1', ...options } = {}) {
    const categories = { schedule: true, liveScore: true };
    const fixture = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1', 'tokenless-1', 'opted-out-1'],
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'actor-device', token: 'actor-token', categories },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories },
            { uid: 'opted-out-1', deviceId: 'opted-out-device', token: 'opted-out-token', categories: { schedule: false, liveScore: false } },
            { uid: 'unrelated-1', deviceId: 'unrelated-device', token: 'unrelated-token', categories }
        ],
        preferenceDocs: { [`users/opted-out-1/notificationPreferences/${teamId}`]: { schedule: false, liveScore: false } },
        teamId,
        ...options
    });
    const ref = fixture.env.firestoreState.doc(`teams/${teamId}/games/${gameId}`);
    return {
        ...fixture,
        update: (before, after) => fixture.moduleExports.notifyGameUpdated(
            makeChange(ref, before, after), { params: { teamId, gameId } }
        )
    };
}

function assertQuietGameUpdate(result, env) {
    assert.equal(result, null);
    assert.equal(env.messagingCalls.length, 0);
    assert.equal(env.inboxWrites.length, 0);
    assert.equal(env.auditWrites.length, 0);
    assert.equal(env.counts.dedupTransactions, 0);
    assert.equal(env.counts.teamDocGets, 0);
}

function assertGameUpdateDelivery(result, env, category, title, body) {
    assert.equal(result?.successCount, 1);
    assert.equal(env.messagingCalls.length, 1);
    const [push] = env.messagingCalls;
    assert.equal(push.data.category, category);
    assert.deepEqual(push.tokens, ['parent-token']);
    const expectedInbox = [['parent-1', category]];
    if (category === 'schedule') expectedInbox.push(['tokenless-1', category]);
    assert.deepEqual(env.inboxWrites.map(({ uid, value }) => [uid, value.category]).sort(), expectedInbox);
    assert.deepEqual(env.auditWrites.map(({ value }) => value.category), [category]);
    if (title) assert.equal(push.title, title);
    if (body) assert.equal(push.body, body);
}

test.each([
    ['source home score', { status: 'live', liveStatus: ' FiNaL ' }, { homeScore: 0 }],
    ['reciprocal mirror away score', { status: ' CoMpLeTeD ', liveStatus: undefined, homeScore: 2, awayScore: 6 }, { awayScore: 0 }, 'team-2', 'mirror-1'],
    ['status beats liveStatus', { status: ' FiNaL ', liveStatus: 'live' }, { awayScore: 0 }],
    ['missing status', { status: undefined, liveStatus: ' CoMpLeTeD ' }, { homeScore: 7 }],
    ['canonical pair', {}, { homeScore: 7 }],
    ['normalization alone', { status: ' FiNaL ', liveStatus: ' CoMpLeTeD ' }, { status: 'completed', liveStatus: 'completed' }],
    ['normalization and correction', { status: 'live', liveStatus: ' FiNaL ' }, { status: 'completed', liveStatus: 'completed', awayScore: 0 }],
    ['equivalent snapshot values', {}, {}],
    ['strict flags only', { isCancelled: 'true', deleted: 1, isDeleted: 'true' }, { homeScore: 7 }]
])('notifyGameUpdated keeps Final %s quiet', async (_label, previous, changes, teamId, gameId) => {
    const { env, cleanup, update } = loadGameUpdateFixture({ teamId, gameId });
    try {
        const before = { ...finalGame, ...previous };
        assertQuietGameUpdate(await update(before, { ...before, ...changes }), env);
    } finally {
        cleanup();
    }
});

test.each([
    [{ date: '2026-06-21T02:00:00.000Z' }, 'Weekend game moved to Sat, Jun 20, 7:00 PM.'],
    [{ location: 'Field 2' }, 'Weekend game moved to Field 2.'],
    [{ opponent: 'Bears' }, 'Schedule updated: Weekend game. Tap to review.'],
    [{ title: 'New matchup' }, 'Schedule updated: New matchup. Tap to review.'],
    [{ status: 'scheduled' }, 'A team event was updated. Tap to review the latest details.'],
    [{ status: ' COMPLETED ' }, 'A team event was updated. Tap to review the latest details.'],
    [{ date: '2026-06-21T02:00:00.000Z', status: 'completed' }, 'Weekend game moved to Sat, Jun 20, 7:00 PM.', { status: 'Final' }]
])('notifyGameUpdated sends a Final schedule edit for %j with or without a score correction', async (changes, body, previous) => {
    for (const scoreChanges of [{}, { homeScore: 7 }]) {
        const { env, cleanup, update } = loadGameUpdateFixture();
        try {
            const before = { ...finalGame, ...previous };
            const result = await update(before, { ...before, ...changes, ...scoreChanges });
            assertGameUpdateDelivery(result, env, 'schedule', 'Schedule update', body);
        } finally {
            cleanup();
        }
    }
});

test.each([
    [{}, { status: 'cancelled' }, true],
    [{}, { status: ' CANCELED ' }, true],
    [{}, { liveStatus: 'cancelled' }],
    [{}, { status: 'deleted' }],
    [{}, { liveStatus: ' DELETED ' }],
    [{}, { isCancelled: true }],
    [{}, { deleted: true }],
    [{}, { isDeleted: true }],
    [{ isCancelled: true }, { isDeleted: true }],
    [{}, { status: 'cancelled', liveStatus: 'live' }, true]
])('notifyGameUpdated prioritizes Final lifecycle changes between %j and %j', async (first, second, statusCancellation) => {
    for (const reverse of [false, true]) {
        const { env, cleanup, update } = loadGameUpdateFixture();
        try {
            const before = { ...finalGame, ...(reverse ? second : first) };
            const after = { ...finalGame, ...(reverse ? first : second), homeScore: 7 };
            const title = !reverse && statusCancellation ? 'Event canceled' : 'Schedule update';
            const body = title === 'Event canceled' ? 'Weekend game was canceled. Tap to review the latest details.' : null;
            assertGameUpdateDelivery(await update(before, after), env, 'schedule', title, body);
        } finally {
            cleanup();
        }
    }
});

test.each([
    ['live delta with schedule edit', { status: 'scheduled', liveStatus: 'live' }, { awayScore: 3, location: 'Field 2' }, 'liveScore'],
    ['missing markers and score', { status: undefined, liveStatus: undefined, awayScore: undefined }, { awayScore: 3 }, 'liveScore'],
    ['status finish with delta', { status: 'live', liveStatus: 'live' }, { status: 'completed', homeScore: 7 }, 'liveScore'],
    ['liveStatus finish with delta', { status: 'live', liveStatus: 'live' }, { liveStatus: 'completed', homeScore: 7 }, 'liveScore'],
    ['status finish without delta', { status: 'live', liveStatus: 'live' }, { status: 'completed' }, 'schedule'],
    ['liveStatus finish without delta', { status: 'live', liveStatus: 'live' }, { liveStatus: 'completed' }, null],
    ['liveStatus finish with location change', { status: 'live', liveStatus: 'live' }, { liveStatus: 'completed', location: 'Field 2' }, 'schedule'],
    ['numeric representation only', { status: 'live', liveStatus: 'live', homeScore: '6' }, { homeScore: 6 }, null],
    ['unchanged blocker re-encoded', { liveStatus: 'cancelled' }, { liveStatus: ' CANCELED ', homeScore: 7 }, 'liveScore'],
    ['one of two deletion flags cleared', { deleted: true, isDeleted: true }, { deleted: false, homeScore: 7 }, 'liveScore']
])('notifyGameUpdated preserves precedence for %s', async (_label, previous, changes, category) => {
    const { env, cleanup, update } = loadGameUpdateFixture();
    try {
        const before = { ...finalGame, ...previous };
        const result = await update(before, { ...before, ...changes });
        if (category) assertGameUpdateDelivery(result, env, category);
        else assertQuietGameUpdate(result, env);
    } finally {
        cleanup();
    }
});

test('notifyGameUpdated ignores out-of-order and replayed corrections without delivery history or rollout configuration', async () => {
    const earlier = { ...finalGame, status: 'Final' };
    const later = { ...finalGame, homeScore: 7 };
    const latest = { ...later, awayScore: 0 };
    const current = { ...latest, status: 'scheduled', liveStatus: 'live', location: 'Field 3' };
    for (const replay of [false, true]) {
        const { env, cleanup, update } = loadGameUpdateFixture({ gameDocs: { 'game-1': current } });
        try {
            const corrections = replay ? [[earlier, later]] : [[later, latest], [earlier, later]];
            for (const [before, after] of corrections) {
                assertQuietGameUpdate(await update(before, after), env);
            }
            assertGameUpdateDelivery(await update(latest, { ...latest, location: current.location }),
                env, 'schedule', 'Schedule update', 'Weekend game moved to Field 3.');
        } finally {
            cleanup();
        }
    }
});

test('notifyGameUpdated leaves Diamond lifecycle to its outbox but sends an independent Final location change', async () => {
    const { env, cleanup, update } = loadGameUpdateFixture();
    try {
        const before = { ...finalGame, status: 'Final', trackingEngine: 'diamond-v2' };
        const correction = { ...before, status: 'completed', homeScore: 7 };
        assertQuietGameUpdate(await update(before, correction), env);
        assertQuietGameUpdate(await update(before, { ...correction, isCancelled: true }), env);
        assertGameUpdateDelivery(await update(before, { ...correction, location: 'Field 2' }),
            env, 'schedule', 'Schedule update', 'Weekend game moved to Field 2.');
    } finally {
        cleanup();
    }
});

test('notifyGameUpdated suppresses generic liveScore when a matching big-moment live event exists', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { liveScore: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveScore: true } }
        ]
    });

    try {
        await env.firestoreState.doc('teams/team-1/games/game-2/liveEvents/doc-event-1').set({
            type: 'stat',
            statKey: 'PTS',
            value: 2,
            playerName: 'Ava Cole',
            homeScore: 12,
            awayScore: 8,
            createdAt: new Date().toISOString()
        });

        const ref = env.firestoreState.doc('teams/team-1/games/game-2');
        const change = makeChange(ref, { homeScore: 10, awayScore: 8 }, { homeScore: 12, awayScore: 8, updatedBy: 'coach-1' });
        const context = { params: { teamId: 'team-1', gameId: 'game-2' } };

        const result = await moduleExports.notifyGameUpdated(change, context);

        assert.equal(result, null);
        assert.equal(env.counts.dedupTransactions, 0);
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(env.auditWrites.length, 0);
    } finally {
        cleanup();
    }
});

test('notifyGameUpdated does not let a stale matching live event suppress a current score push', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveScore: true } }
        ]
    });

    try {
        await env.firestoreState.doc('teams/team-1/games/game-stale/liveEvents/stale-event').set({
            type: 'stat',
            statKey: 'PTS',
            value: 2,
            homeScore: 12,
            awayScore: 8,
            createdAt: new Date(Date.now() - (11 * 60 * 1000)).toISOString()
        });

        const gameRef = env.firestoreState.doc('teams/team-1/games/game-stale');
        const result = await moduleExports.notifyGameUpdated(
            makeChange(gameRef, { homeScore: 10, awayScore: 8 }, { homeScore: 12, awayScore: 8, updatedBy: 'coach-1' }),
            { params: { teamId: 'team-1', gameId: 'game-stale' } }
        );

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'Live score update');
    } finally {
        cleanup();
    }
});

test('notifyLiveEventCreated sends one deduped big-moment notification to eligible recipients except the actor', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['assistant@example.com'] },
        parentUserIds: ['parent-1'],
        authUsersByEmail: { 'assistant@example.com': 'assistant-1' },
        userDocs: { 'assistant-1': {} },
        authGetUsersErrors: Array.from({ length: 3 }, () => Object.assign(new Error('Auth outage'), { code: 'auth/internal-error' })),
        indexedTargets: [
            { uid: 'coach-1', roles: ['staff'], deviceId: 'actor-device', token: 'actor-token', categories: { liveScore: true } },
            { uid: 'assistant-1', roles: ['staff'], deviceId: 'assistant-device', token: 'assistant-token', categories: { liveScore: true } },
            { uid: 'parent-1', roles: ['parent'], deviceId: 'parent-device', token: 'parent-token', categories: { liveScore: true } },
            { uid: 'opted-out-1', roles: ['parent'], deviceId: 'opted-out-device', token: 'opted-out-token', categories: { liveScore: false } },
            { uid: 'unrelated-1', roles: ['viewer'], deviceId: 'unrelated-device', token: 'unrelated-token', categories: { liveScore: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-3/liveEvents/doc-event-1');
        const snapshot = makeSnapshot(ref, {
            eventId: 'client-event-1',
            type: 'stat',
            statKey: 'PTS',
            value: 3,
            playerName: 'Ava Cole',
            period: 'Q4',
            homeScore: 55,
            awayScore: 53,
            createdAt: new Date().toISOString(),
            createdBy: 'coach-1',
            description: 'Ava hit a three while discussing a private sideline note'
        });
        const context = { params: { teamId: 'team-1', gameId: 'game-3', eventId: 'doc-event-1' } };

        await assert.rejects(moduleExports.notifyLiveEventCreated(snapshot, context),
            (error) => error.notificationAuthResolutionFailed === true);
        assert.equal(env.counts.dedupTransactions, 0);
        const firstResult = await moduleExports.notifyLiveEventCreated(snapshot, context);
        const duplicateResult = await moduleExports.notifyLiveEventCreated(snapshot, context);

        assert.equal(firstResult?.successCount, 2);
        assert.equal(duplicateResult, null);
        assert.equal(env.counts.dedupTransactions, 2);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens.sort(), ['assistant-token', 'parent-token']);
        assert.equal(env.messagingCalls[0].title, '3 points: Ava Cole');
        assert.equal(env.messagingCalls[0].body, 'Q4 · Score 55–53');
        assert.equal(env.messagingCalls[0].body.includes('private'), false);
        assert.equal(env.messagingCalls[0].data.category, 'liveScore');
        assert.equal(env.messagingCalls[0].data.eventId, 'doc-event-1');
        assert.equal(env.messagingCalls[0].data.appRoute, '/schedule/team-1/game-3?section=game');
        assert.equal(env.messagingCalls[0].webLink, 'https://allplays.ai/live-game-overlay.html?teamId=team-1&gameId=game-3');
        assert.equal(env.auditWrites.length, 1);
        assert.deepEqual(env.auditWrites[0].value.targetUserIds.sort(), ['assistant-1', 'parent-1']);
        assert.equal(env.auditWrites[0].value.dedupGuardApplied, false);
        assert.equal(env.dedupWrites.some((write) => write.value?.dedupKey === 'live-event:doc-event-1'), true);
        assert.equal(env.dedupWrites.some((write) => write.value?.dedupKey === 'score-state:55:53'), true);
    } finally {
        cleanup();
    }
});

test('notifyLiveEventCreated shares a score-state claim with an earlier generic liveScore send', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveScore: true } }
        ]
    });

    try {
        const gameRef = env.firestoreState.doc('teams/team-1/games/game-race');
        const gameChange = makeChange(
            gameRef,
            { homeScore: 10, awayScore: 8 },
            { homeScore: 12, awayScore: 8, updatedBy: 'coach-1' }
        );
        await moduleExports.notifyGameUpdated(gameChange, { params: { teamId: 'team-1', gameId: 'game-race' } });

        const eventRef = env.firestoreState.doc('teams/team-1/games/game-race/liveEvents/event-late');
        const eventResult = await moduleExports.notifyLiveEventCreated(makeSnapshot(eventRef, {
            type: 'stat',
            statKey: 'PTS',
            value: 2,
            playerName: 'Ava Cole',
            homeScore: 12,
            awayScore: 8,
            createdAt: new Date().toISOString(),
            createdBy: 'coach-1'
        }), { params: { teamId: 'team-1', gameId: 'game-race', eventId: 'event-late' } });

        assert.equal(eventResult, null);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'Live score update');
        assert.equal(env.dedupWrites.some((write) => write.value?.dedupKey === 'score:10:8->12:8'), true);
        assert.equal(env.dedupWrites.some((write) => write.value?.dedupKey === 'score-state:12:8'), true);
        assert.equal(env.dedupWrites.some((write) => write.value?.dedupKey === 'live-event:event-late'), false);
    } finally {
        cleanup();
    }
});

test('notifyLiveEventCreated skips retried live events whose client creation time is stale', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveScore: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-retry/liveEvents/retried-event');
        const result = await moduleExports.notifyLiveEventCreated(makeSnapshot(ref, {
            type: 'stat',
            statKey: 'PTS',
            value: 2,
            playerName: 'Ava Cole',
            homeScore: 12,
            awayScore: 8,
            clientCreatedAt: new Date(Date.now() - (11 * 60 * 1000)).toISOString(),
            createdAt: new Date().toISOString(),
            createdBy: 'coach-1'
        }), { params: { teamId: 'team-1', gameId: 'game-retry', eventId: 'retried-event' } });

        assert.equal(result, null);
        assert.equal(env.counts.dedupTransactions, 0);
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(env.auditWrites.length, 0);
    } finally {
        cleanup();
    }
});

test('notifyLiveEventCreated ignores routine, generic, and reversed live events', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveScore: true } }
        ]
    });

    try {
        const ignoredEvents = [
            { type: 'clock_start' },
            { type: 'clock_pause' },
            { type: 'period_change' },
            { type: 'lineup' },
            { type: 'substitution' },
            { type: 'undo' },
            { type: 'note', text: 'Routine note' },
            { type: 'stat', statKey: 'rebounds', value: 1 },
            { type: 'stat', statKey: 'pts', value: -2 },
            { type: 'baseball', baseballAction: 'single' },
            { type: 'goal', homeScore: 2, awayScore: 1 },
            {
                type: 'goal',
                homeScore: 2,
                awayScore: 1,
                createdAt: new Date(Date.now() - (11 * 60 * 1000)).toISOString()
            }
        ];

        for (const [index, event] of ignoredEvents.entries()) {
            const eventId = `ignored-${index}`;
            const ref = env.firestoreState.doc(`teams/team-1/games/game-3/liveEvents/${eventId}`);
            const result = await moduleExports.notifyLiveEventCreated(
                makeSnapshot(ref, event),
                { params: { teamId: 'team-1', gameId: 'game-3', eventId } }
            );
            assert.equal(result, null);
        }

        assert.equal(env.counts.dedupTransactions, 0);
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(env.auditWrites.length, 0);
    } finally {
        cleanup();
    }
});

test('notifyTeamChatMessageCreated sends mentions and liveChat only to enabled recipients and records audit entries', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['assistant@example.com'] },
        parentUserIds: ['parent-1'],
        authUsersByEmail: { 'assistant@example.com': 'coach-2' },
        userDocs: {
            'coach-1': { displayName: 'Coach Prime' },
            'coach-2': { displayName: 'Coach Helper' },
            'parent-1': { displayName: 'Jamie Parent' }
        },
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { liveChat: true, mentions: true } },
            { uid: 'coach-2', deviceId: 'assistant-device', token: 'assistant-token', categories: { liveChat: true, mentions: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { mentions: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-1');
        const snapshot = makeSnapshot(ref, {
            text: 'Nice work @Jamie',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'team'
        });
        const context = { params: { teamId: 'team-1', messageId: 'message-1' } };

        const result = await moduleExports.notifyTeamChatMessageCreated(snapshot, context);

        assert.equal(result.length, 2);
        assert.equal(env.messagingCalls.length, 2);
        assert.deepEqual(env.messagingCalls.map((call) => call.data.category).sort(), ['liveChat', 'mentions']);
        assert.deepEqual(env.messagingCalls.map((call) => call.tokens[0]).sort(), ['assistant-token', 'parent-token']);
        assert.deepEqual(env.updatedDocs, [{ path: 'teams/team-1/chatMessages/message-1', value: { mentionedUids: ['parent-1'] } }]);
        assert.equal(env.auditWrites.length, 2);
        assert.deepEqual(env.auditWrites.map((entry) => entry.value.category).sort(), ['liveChat', 'mentions']);
    } finally {
        cleanup();
    }
});

test('notifyTeamChatMessageCreated excludes disabled indexed recipients from push, inbox, and mentions', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        userDocs: {
            'coach-1': { displayName: 'Coach Prime' },
            'parent-1': { displayName: 'Jamie Parent' }
        },
        authUsersByUid: {
            'coach-1': { email: 'coach@example.com', disabled: false },
            'parent-1': { email: 'parent@example.com', disabled: true }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveChat: true, mentions: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-disabled-recipient');
        const snapshot = makeSnapshot(ref, {
            text: 'Nice work @Jamie',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'team'
        });

        const result = await moduleExports.notifyTeamChatMessageCreated(snapshot, {
            params: { teamId: 'team-1', messageId: 'message-disabled-recipient' }
        });

        assert.equal(result, null);
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(env.inboxWrites.length, 0);
        assert.equal(env.auditWrites.length, 0);
        assert.deepEqual(env.updatedDocs, [{
            path: 'teams/team-1/chatMessages/message-disabled-recipient',
            value: { mentionedUids: [] }
        }]);
    } finally {
        cleanup();
    }
});

for (const disabledAtCall of [3, 4]) {
    test(`notifyTeamChatMessageCreated rechecks Auth before delivery (call ${disabledAtCall})`, async () => {
        const authUsersByUid = {
            'coach-1': { disabled: false },
            'parent-1': { disabled: false }
        };
        const { moduleExports, env, cleanup } = loadNotificationInternals({
            teamDoc: { ownerId: 'coach-1', adminEmails: [] },
            parentUserIds: ['parent-1'],
            userDocs: {
                'coach-1': { displayName: 'Coach Prime' },
                'parent-1': { displayName: 'Jamie Parent' }
            },
            authUsersByUid,
            indexedTargets: [
                { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveChat: true, mentions: true } }
            ],
            onAuthGetUsersCall: ({ callCount }) => {
                if (callCount === disabledAtCall) authUsersByUid['parent-1'].disabled = true;
            }
        });
        try {
            const ref = env.firestoreState.doc('teams/team-1/chatMessages/disabled-before-delivery');
            await moduleExports.notifyTeamChatMessageCreated(makeSnapshot(ref, {
                text: 'Nice work @Jamie', senderId: 'coach-1', conversationId: 'team'
            }), { params: { teamId: 'team-1', messageId: 'disabled-before-delivery' } });
            assert.ok(env.counts.authGetUsersCalls >= disabledAtCall);
            assert.equal(env.messagingCalls.length, 0);
            assert.equal(env.inboxWrites.length, 0);
            if (disabledAtCall === 3) {
                assert.deepEqual(env.updatedDocs[0].value.mentionedUids, []);
            }
        } finally {
            cleanup();
        }
    });
}

test('notifyTeamChatMessageCreated writes inbox items for members without push devices', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1', 'parent-2', 'parent-3'],
        userDocs: {
            'coach-1': { displayName: 'Coach Prime' },
            'parent-1': { displayName: 'Jamie Parent' },
            'parent-2': { displayName: 'Taylor Parent' },
            'parent-3': { displayName: 'Opted Out Parent' }
        },
        preferenceDocs: {
            'users/parent-3/notificationPreferences/team-1': { liveChat: false }
        },
        indexedTargets: []
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-no-devices');
        const snapshot = makeSnapshot(ref, {
            text: 'Nice work @Jamie',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'team'
        });

        const result = await moduleExports.notifyTeamChatMessageCreated(snapshot, {
            params: { teamId: 'team-1', messageId: 'message-no-devices' }
        });

        assert.equal(result.length, 2);
        assert.equal(env.messagingCalls.length, 0);
        assert.deepEqual(env.updatedDocs, [{
            path: 'teams/team-1/chatMessages/message-no-devices',
            value: { mentionedUids: ['parent-1'] }
        }]);
        assert.deepEqual(env.inboxWrites.map((write) => ({
            uid: write.uid,
            category: write.value.category
        })).sort((left, right) => left.uid.localeCompare(right.uid)), [
            { uid: 'parent-1', category: 'mentions' },
            { uid: 'parent-2', category: 'liveChat' }
        ]);
        assert.equal(env.inboxWrites.some((write) => write.uid === 'coach-1'), false);
        assert.equal(env.inboxWrites.some((write) => write.uid === 'parent-3'), false);
        assert.deepEqual(env.auditWrites.map((entry) => entry.value.targetUserIds).sort(), [
            ['parent-1'],
            ['parent-2']
        ]);
    } finally {
        cleanup();
    }
});

test('notifyTeamChatMessageCreated persists inbox delivery when push transport rejects', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        userDocs: {
            'coach-1': { displayName: 'Coach Prime' },
            'parent-1': { displayName: 'Jamie Parent' }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveChat: true } }
        ],
        sendEachErrors: [new Error('temporary FCM outage')]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-push-failure');
        const snapshot = makeSnapshot(ref, {
            text: 'Team update',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'team'
        });

        await assert.rejects(() => moduleExports.notifyTeamChatMessageCreated(snapshot, {
            params: { teamId: 'team-1', messageId: 'message-push-failure' }
        }), /temporary FCM outage/);

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.inboxWrites.map((write) => ({
            uid: write.uid,
            category: write.value.category
        })), [{ uid: 'parent-1', category: 'liveChat' }]);
    } finally {
        cleanup();
    }
});

test('notifyTeamChatMessageCreated falls mentioned users back to live chat when mentions are disabled', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        userDocs: {
            'coach-1': { displayName: 'Coach Prime' },
            'parent-1': { displayName: 'Jamie Parent' }
        },
        preferenceDocs: {
            'users/parent-1/notificationPreferences/team-1': { mentions: false, liveChat: true }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { mentions: true, liveChat: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-mention-fallback');
        const snapshot = makeSnapshot(ref, {
            text: 'Nice work @Jamie',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'team'
        });

        const result = await moduleExports.notifyTeamChatMessageCreated(snapshot, {
            params: { teamId: 'team-1', messageId: 'message-mention-fallback' }
        });

        assert.equal(result.length, 1);
        assert.deepEqual(env.updatedDocs, [{
            path: 'teams/team-1/chatMessages/message-mention-fallback',
            value: { mentionedUids: ['parent-1'] }
        }]);
        assert.deepEqual(env.messagingCalls.map((call) => `${call.data.category}:${call.tokens[0]}`), [
            'liveChat:parent-token'
        ]);
        assert.deepEqual(env.inboxWrites.map((write) => ({
            uid: write.uid,
            category: write.value.category
        })), [{ uid: 'parent-1', category: 'liveChat' }]);
    } finally {
        cleanup();
    }
});

test('notifyTeamChatMessageCreated honors conversation mutes for inbox while preserving direct mention push', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['assistant@example.com'] },
        parentUserIds: ['parent-1', 'parent-2'],
        authUsersByEmail: { 'assistant@example.com': 'coach-2' },
        userDocs: {
            'coach-1': { displayName: 'Coach Prime' },
            'coach-2': { displayName: 'Coach Helper' },
            'parent-1': {
                displayName: 'Jamie Parent',
                teamChatState: {
                    'team-1': {
                        mutedConversations: {
                            'thread-7': true
                        }
                    }
                }
            },
            'parent-2': {
                displayName: 'Taylor Parent',
                teamChatState: {
                    'team-1': {
                        mutedConversations: {
                            'thread-7': true
                        }
                    }
                }
            }
        },
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { liveChat: true, mentions: true } },
            { uid: 'coach-2', deviceId: 'assistant-device', token: 'assistant-token', categories: { liveChat: true, mentions: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { liveChat: true, mentions: true } },
            { uid: 'parent-2', deviceId: 'parent-2-device', token: 'parent-2-token', categories: { liveChat: true, mentions: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-2');
        const snapshot = makeSnapshot(ref, {
            text: 'Heads up @Jamie',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'thread-7'
        });
        const context = { params: { teamId: 'team-1', messageId: 'message-2' } };

        const result = await moduleExports.notifyTeamChatMessageCreated(snapshot, context);

        assert.equal(result.length, 2);
        assert.equal(env.messagingCalls.length, 2);
        assert.deepEqual(env.messagingCalls.map((call) => `${call.data.category}:${call.tokens[0]}`).sort(), [
            'liveChat:assistant-token',
            'mentions:parent-token'
        ]);
        assert.equal(env.messagingCalls.some((call) => call.tokens.includes('parent-2-token')), false);
        assert.equal(env.inboxWrites.some((write) => write.uid === 'parent-2'), false);
        assert.deepEqual(env.inboxWrites.map((write) => write.uid), ['coach-2']);
        assert.equal(env.messagingCalls.every((call) => call.data.conversationId === 'thread-7'), true);
        assert.deepEqual(env.updatedDocs, [{ path: 'teams/team-1/chatMessages/message-2', value: { mentionedUids: ['parent-1'] } }]);
    } finally {
        cleanup();
    }
});

test('notifyTeamChatMessageCreated detects roster name mentions and does not double-push live chat', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-2'],
        userDocs: {
            'coach-1': { displayName: 'Coach Prime' },
            'parent-1': {
                displayName: 'Pat Parent',
                teamChatState: {
                    'team-1': {
                        mutedConversations: {
                            'thread-9': true
                        }
                    }
                }
            },
            'parent-2': { displayName: 'Taylor Parent' }
        },
        playerDocs: {
            'player-1': {
                name: 'Avery Smith',
                parents: [{ userId: 'parent-1', name: 'Pat Parent' }]
            }
        },
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { liveChat: true, mentions: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { mentions: true, liveChat: false } },
            { uid: 'parent-2', deviceId: 'parent-2-device', token: 'parent-2-token', categories: { liveChat: true, mentions: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-2594');
        const snapshot = makeSnapshot(ref, {
            text: 'Can @Avery Smith bring both jerseys?',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'thread-9'
        });
        const context = { params: { teamId: 'team-1', messageId: 'message-2594' } };

        const result = await moduleExports.notifyTeamChatMessageCreated(snapshot, context);

        assert.equal(result.length, 2);
        assert.deepEqual(env.messagingCalls.map((call) => `${call.data.category}:${call.tokens[0]}`).sort(), [
            'liveChat:parent-2-token',
            'mentions:parent-token'
        ]);
        assert.equal(env.messagingCalls.filter((call) => call.tokens.includes('parent-token')).length, 1);
        const mentionCall = env.messagingCalls.find((call) => call.data.category === 'mentions');
        assert.equal(mentionCall.data.appRoute, '/messages/team-1?conversation=thread-9');
        assert.equal(mentionCall.data.conversationId, 'thread-9');
        assert.equal(mentionCall.webLink, 'https://allplays.ai/app/#/messages/team-1?conversationId=thread-9');
        assert.deepEqual(env.updatedDocs, [{ path: 'teams/team-1/chatMessages/message-2594', value: { mentionedUids: ['parent-1'] } }]);
    } finally {
        cleanup();
    }
});

test('notifyTeamChatMessageCreated batches a large shared roster and staff email set', async () => {
    const rosterEntries = Array.from({ length: 249 }, (_, index) => ({
        email: `roster-${index}@example.com`,
        uid: `roster-${index}`,
        playerId: `player-${index}`,
        playerName: index === 0 ? 'Avery Unique' : `Roster Player ${index}`
    }));
    const authUsersByEmail = Object.fromEntries([
        ['staff@example.com', 'staff-1'],
        ...rosterEntries.map((entry) => [entry.email, entry.uid])
    ]);
    const userDocs = Object.fromEntries([
        ['coach-1', { displayName: 'Coach Prime' }],
        ['staff-1', { displayName: 'Coach Helper' }],
        ...rosterEntries.map((entry) => [entry.uid, { displayName: `Parent ${entry.uid}` }])
    ]);
    const playerDocs = Object.fromEntries(rosterEntries.map((entry) => [entry.playerId, {
        name: entry.playerName,
        parents: [{ email: entry.email, name: `Parent ${entry.uid}` }]
    }]));
    const authBatchSizes = [];
    const authEmailIdentifiers = [];
    let activeAuthRequests = 0;
    let peakAuthRequests = 0;

    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['staff@example.com'] },
        authUsersByEmail,
        userDocs,
        playerDocs,
        indexedTargets: [
            { uid: 'staff-1', deviceId: 'staff-device', token: 'staff-token', categories: { liveChat: true, mentions: true } },
            { uid: 'roster-0', deviceId: 'parent-device', token: 'parent-token', categories: { liveChat: true, mentions: true } }
        ],
        onAuthGetUsersCall: async ({ identifiers }) => {
            activeAuthRequests += 1;
            peakAuthRequests = Math.max(peakAuthRequests, activeAuthRequests);
            authBatchSizes.push(identifiers.length);
            authEmailIdentifiers.push(...identifiers.map((identifier) => identifier.email).filter(Boolean));
            await Promise.resolve();
            activeAuthRequests -= 1;
        }
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/chatMessages/message-large-roster');
        const result = await moduleExports.notifyTeamChatMessageCreated(makeSnapshot(ref, {
            text: 'Can @Avery Unique bring both jerseys?',
            senderId: 'coach-1',
            senderName: 'Coach Prime',
            conversationId: 'team'
        }), { params: { teamId: 'team-1', messageId: 'message-large-roster' } });

        assert.equal(result.length, 2);
        // Three batched identity lookups plus fresh member, delivery, and effect checks.
        assert.equal(env.counts.authGetUsersCalls, 13);
        assert.deepEqual(authBatchSizes.slice(0, 3), [100, 100, 51]);
        assert.ok(authBatchSizes.every((size) => size > 0 && size <= 100));
        assert.equal(Math.max(...authBatchSizes), 100);
        assert.equal(peakAuthRequests, 1);
        assert.equal(env.counts.authGetUserByEmailCalls, 0);
        assert.equal(new Set(authEmailIdentifiers).size, 250);
        assert.deepEqual(env.updatedDocs, [{
            path: 'teams/team-1/chatMessages/message-large-roster',
            value: { mentionedUids: ['roster-0'] }
        }]);
        assert.deepEqual(env.messagingCalls.map((call) => `${call.data.category}:${call.tokens[0]}`).sort(), [
            'liveChat:staff-token',
            'mentions:parent-token'
        ]);
    } finally {
        cleanup();
    }
});

test('notifyOfficiatingNotificationCreated mirrors assignment records to the linked official', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        indexedTargets: [
            { uid: 'official-1', deviceId: 'official-device', token: 'official-token', categories: { officiating: true } },
            { uid: 'other-official', deviceId: 'other-device', token: 'other-token', categories: { officiating: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/officiatingNotifications/notification-1');
        const snapshot = makeSnapshot(ref, {
            type: 'officiating_assignment',
            event: 'assigned',
            position: 'Center Referee',
            gameId: 'game-1',
            gameReference: { gameId: 'game-1', opponent: 'Tigers' },
            recipientOfficialUserId: 'official-1',
            actorUserId: 'coach-1'
        });
        const context = { params: { teamId: 'team-1', notificationId: 'notification-1' } };

        const result = await moduleExports.notifyOfficiatingNotificationCreated(snapshot, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['official-token']);
        assert.equal(env.messagingCalls[0].title, 'Officiating assignment: Center Referee');
        assert.equal(env.messagingCalls[0].body, 'vs. Tigers is ready for your response.');
        assert.equal(env.messagingCalls[0].data.category, 'officiating');
        assert.equal(env.messagingCalls[0].data.appRoute, '/officials?teamId=team-1');
    } finally {
        cleanup();
    }
});

test('notifyOfficiatingNotificationCreated resolves official recipients by email', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        authUsersByEmail: { 'ref@example.com': 'official-2' },
        indexedTargets: [
            { uid: 'official-2', deviceId: 'official-device', token: 'official-token', categories: { officiating: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/officiatingNotifications/notification-2');
        const snapshot = makeSnapshot(ref, {
            type: 'officiating_assignment',
            event: 'rescheduled',
            position: 'Line Judge',
            gameId: 'game-2',
            gameReference: { gameId: 'game-2', title: 'Cup semifinal' },
            recipientOfficialEmail: 'REF@example.com',
            actorUserId: 'coach-1'
        });
        const context = { params: { teamId: 'team-1', notificationId: 'notification-2' } };

        await moduleExports.notifyOfficiatingNotificationCreated(snapshot, context);

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['official-token']);
        assert.equal(env.messagingCalls[0].title, 'Officiating assignment updated: Line Judge');
        assert.equal(env.messagingCalls[0].body, 'Cup semifinal was rescheduled.');
    } finally {
        cleanup();
    }
});

test('notifyOfficiatingNotificationCreated routes assigner records to staff recipients', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['assistant@example.com'] },
        authUsersByEmail: { 'assistant@example.com': 'coach-2' },
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { officiating: true } },
            { uid: 'coach-2', deviceId: 'assistant-device', token: 'assistant-token', categories: { officiating: true } },
            { uid: 'official-1', deviceId: 'official-device', token: 'official-token', categories: { officiating: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/officiatingNotifications/notification-assigner');
        const snapshot = makeSnapshot(ref, {
            type: 'officiating_assignment',
            event: 'declined',
            position: 'Line Judge',
            gameId: 'game-2',
            gameReference: { gameId: 'game-2', title: 'Cup semifinal' },
            recipientType: 'assigner',
            recipientOfficialUserId: 'official-1',
            actorUserId: 'official-1'
        });
        const context = { params: { teamId: 'team-1', notificationId: 'notification-assigner' } };

        const result = await moduleExports.notifyOfficiatingNotificationCreated(snapshot, context);

        assert.equal(result?.successCount, 2);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens.sort(), ['assistant-token', 'coach-token']);
        assert.equal(env.messagingCalls[0].title, 'Officiating assignment declined: Line Judge');
        assert.equal(env.messagingCalls[0].body, 'Cup semifinal needs coverage.');
    } finally {
        cleanup();
    }
});

test('notifyOpenOfficiatingSlots sends open-slot pushes only for newly posted slots', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['official-1'],
        indexedTargets: [
            { uid: 'official-1', deviceId: 'official-device', token: 'official-token', categories: { officiating: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-3');
        const context = { params: { teamId: 'team-1', gameId: 'game-3' } };
        const change = makeChange(ref, {
            title: 'Cup final',
            officiatingSelfAssignmentEnabled: true,
            officiatingSlots: [
                { id: 'center', position: 'Center Referee', status: 'open' }
            ]
        }, {
            title: 'Cup final',
            updatedBy: 'coach-1',
            officiatingSelfAssignmentEnabled: true,
            officiatingSlots: [
                { id: 'center', position: 'Center Referee', status: 'open' },
                { id: 'line', position: 'Line Judge', status: 'open' },
                { id: 'claimed', position: 'Assistant Referee', status: 'accepted', officialUserId: 'official-2' }
            ]
        });

        const result = await moduleExports.notifyOpenOfficiatingSlots(change, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['official-token']);
        assert.equal(env.messagingCalls[0].title, 'Open assignment: Line Judge');
        assert.equal(env.messagingCalls[0].body, 'Cup final needs an official. Claim it before someone else does.');
    } finally {
        cleanup();
    }
});

test('notifyOpenOfficiatingSlots sends notifications when self-assignment is enabled for existing open slots', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['official-1'],
        indexedTargets: [
            { uid: 'official-1', deviceId: 'official-device', token: 'official-token', categories: { officiating: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-4');
        const context = { params: { teamId: 'team-1', gameId: 'game-4' } };
        const change = makeChange(ref, {
            title: 'Semifinal',
            officiatingSelfAssignmentEnabled: false,
            officiatingSlots: [
                { id: 'center', position: 'Center Referee', status: 'open' }
            ]
        }, {
            title: 'Semifinal',
            updatedBy: 'coach-1',
            officiatingSelfAssignmentEnabled: true,
            officiatingSlots: [
                { id: 'center', position: 'Center Referee', status: 'open' }
            ]
        });

        const result = await moduleExports.notifyOpenOfficiatingSlots(change, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'Open assignment: Center Referee');
    } finally {
        cleanup();
    }
});

test('notifyOpenOfficiatingSlots sends notifications when a game is created with open self-assignment slots', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['official-1'],
        indexedTargets: [
            { uid: 'official-1', deviceId: 'official-device', token: 'official-token', categories: { officiating: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/games/game-5');
        const context = { params: { teamId: 'team-1', gameId: 'game-5' } };
        const change = makeChange(ref, null, {
            title: 'Championship',
            createdBy: 'coach-1',
            officiatingSelfAssignmentEnabled: true,
            officiatingSlots: [
                { id: 'line', position: 'Line Judge', status: 'open' }
            ]
        });

        const result = await moduleExports.notifyOpenOfficiatingSlots(change, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'Open assignment: Line Judge');
        assert.equal(env.messagingCalls[0].body, 'Championship needs an official. Claim it before someone else does.');
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders sends eligible unpaid parent fee reminders with amount due date and fee route', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/recipient-1');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-30T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, 'Reminder: Tournament dues is due soon');
        assert.equal(env.messagingCalls[0].body, '$45.00 is due Jun 30, 2026 (3 days or less).');
        assert.equal(env.messagingCalls[0].data.category, 'fees');
        assert.equal(env.messagingCalls[0].data.appRoute, '/parent-tools/fees?teamId=team-1&batchId=batch-1&recipientId=recipient-1');
        assert.equal(env.messagingCalls[0].webLink, 'https://allplays.ai/app/#/parent-tools/fees?teamId=team-1&batchId=batch-1&recipientId=recipient-1');
        assert.deepEqual([...new Set(env.updatedDocs.map((write) => write.path))], [
            'teams/team-1/feeBatches/batch-1/feeRecipients/recipient-1'
        ]);
        assert.equal(env.updatedDocs.some((write) => write.value.reminderThresholdHours === 72), true);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders pages upcoming recipients and reports bounded delivery counts', async () => {
    const nowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const recipientCount = 51;
    const initialDocs = Object.fromEntries(Array.from({ length: recipientCount }, (_, index) => {
        const recipientId = `recipient-${String(index + 1).padStart(2, '0')}`;
        return [
            `teams/team-1/feeBatches/batch-1/feeRecipients/${recipientId}`,
            {
                status: 'unpaid',
                parentUserId: 'parent-1',
                feeTitle: `Fee ${index + 1}`,
                amountCents: 1000 + index,
                dueDate: new Date(nowMillis + (index + 1) * 60 * 1000).toISOString()
            }
        ];
    }));
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        initialDocs,
        nowMillis
    });

    try {
        await moduleExports.sendFeeUnpaidDueReminders();

        const pageSize = moduleExports._internal.FEE_REMINDER_QUERY_PAGE_SIZE;
        assert.equal(pageSize, 50);
        assert.equal(env.messagingCalls.length, recipientCount);
        assert.equal(env.messagingCalls.some((call) => (
            call.data.appRoute?.endsWith('&recipientId=recipient-51')
        )), true);

        const upcomingQueries = env.feeRecipientQueryLog.filter((entry) => (
            entry.filters.some((filter) => filter.field === 'dueDate')
        ));
        assert.equal(upcomingQueries.length, 2);
        assert.deepEqual(upcomingQueries.map((entry) => entry.limit), [pageSize, pageSize]);
        assert.deepEqual(upcomingQueries.map((entry) => entry.resultPaths.length), [pageSize, 1]);
        assert.equal(upcomingQueries[0].order?.field, 'dueDate');
        assert.equal(upcomingQueries[0].cursorPath, null);
        assert.equal(upcomingQueries[1].cursorPath, upcomingQueries[0].resultPaths.at(-1));

        const completionLog = env.platformLogs.find(({ level, args }) => (
            level === 'info' && args[0] === 'sendFeeUnpaidDueReminders: upcoming delivery complete'
        ));
        assert.deepEqual(completionLog?.args[1], {
            pagesAttempted: 2,
            stoppedBecause: 'drained',
            examinedCount: recipientCount,
            sentCount: recipientCount,
            failedCount: 0
        });
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders pages expired leases and deduplicates overlapping upcoming recipients', async () => {
    const nowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const recipientCount = 101;
    const initialDocs = Object.fromEntries(Array.from({ length: recipientCount }, (_, index) => {
        const recipientId = `leased-recipient-${String(index + 1).padStart(3, '0')}`;
        return [
            `teams/team-1/feeBatches/batch-1/feeRecipients/${recipientId}`,
            {
                status: 'unpaid',
                parentUserId: 'parent-1',
                feeTitle: `Leased fee ${index + 1}`,
                amountCents: 2000 + index,
                dueDate: new Date(nowMillis + (index + 1) * 60 * 1000).toISOString(),
                reminderDeliveryClaimId: `expired-claim-${index + 1}`,
                reminderDeliveryClaimExpiresAtMillis: nowMillis - recipientCount + index
            }
        ];
    }));
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        initialDocs,
        nowMillis
    });

    try {
        await moduleExports.sendFeeUnpaidDueReminders();

        const pageSize = moduleExports._internal.FEE_REMINDER_QUERY_PAGE_SIZE;
        const leasedQueries = env.feeRecipientQueryLog.filter((entry) => (
            entry.filters.some((filter) => filter.field === 'reminderDeliveryClaimExpiresAtMillis')
        ));
        assert.equal(pageSize, 50);
        assert.equal(leasedQueries.length, 3);
        assert.deepEqual(leasedQueries.map((entry) => entry.limit), [pageSize, pageSize, pageSize]);
        assert.deepEqual(leasedQueries.map((entry) => entry.resultPaths.length), [pageSize, pageSize, 1]);
        assert.deepEqual(leasedQueries.map((entry) => entry.order?.field), [
            'reminderDeliveryClaimExpiresAtMillis',
            'reminderDeliveryClaimExpiresAtMillis',
            'reminderDeliveryClaimExpiresAtMillis'
        ]);
        assert.equal(leasedQueries[0].cursorPath, null);
        assert.equal(leasedQueries[1].cursorPath, leasedQueries[0].resultPaths.at(-1));
        assert.equal(leasedQueries[2].cursorPath, leasedQueries[1].resultPaths.at(-1));

        const upcomingQueries = env.feeRecipientQueryLog.filter((entry) => (
            entry.filters.some((filter) => filter.field === 'dueDate')
        ));
        assert.equal(upcomingQueries.length, 3);
        assert.equal(upcomingQueries.flatMap((entry) => entry.resultPaths).length, recipientCount);

        const pageThreeRecipientId = 'leased-recipient-101';
        const matchingPushes = env.messagingCalls.filter((call) => (
            call.data.appRoute?.endsWith(`&recipientId=${pageThreeRecipientId}`)
        ));
        const matchingInboxWrites = env.inboxWrites.filter((write) => (
            write.value?.appRoute?.endsWith(`&recipientId=${pageThreeRecipientId}`)
        ));
        assert.equal(env.messagingCalls.length, recipientCount);
        assert.equal(env.inboxWrites.length, recipientCount);
        assert.equal(matchingPushes.length, 1);
        assert.equal(matchingInboxWrites.length, 1);

        const finalRecipient = env.getStoredDoc(
            `teams/team-1/feeBatches/batch-1/feeRecipients/${pageThreeRecipientId}`
        );
        assert.ok(finalRecipient.reminderSentAt);
        assert.equal(finalRecipient.reminderDeliveryClaimId, undefined);
        assert.equal(finalRecipient.reminderDeliveryClaimExpiresAtMillis, undefined);

        const leasedCompletionLog = env.platformLogs.find(({ level, args }) => (
            level === 'info' && args[0] === 'sendFeeUnpaidDueReminders: leased delivery complete'
        ));
        assert.deepEqual(leasedCompletionLog?.args[1], {
            pagesAttempted: 3,
            stoppedBecause: 'drained',
            examinedCount: recipientCount,
            sentCount: recipientCount,
            failedCount: 0
        });
        const completionLog = env.platformLogs.find(({ level, args }) => (
            level === 'info' && args[0] === 'sendFeeUnpaidDueReminders: delivery complete'
        ));
        assert.deepEqual(completionLog?.args[1], {
            pagesAttempted: 6,
            stoppedBecause: 'drained',
            examinedCount: recipientCount,
            sentCount: recipientCount,
            failedCount: 0,
            leasedStoppedBecause: 'drained',
            upcomingStoppedBecause: 'drained'
        });
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders excludes paid fees and parents with disabled fee notifications', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] },
            'parent-2': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-2'] },
            'parent-3': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-3'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } },
            { uid: 'parent-2', deviceId: 'paid-device', token: 'paid-token', categories: { fees: true } },
            { uid: 'parent-3', deviceId: 'disabled-device', token: 'disabled-token', categories: { fees: false } }
        ],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        await env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/eligible').set({
            status: 'pending',
            playerKey: 'team-1::player-1',
            feeTitle: 'Open dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });
        await env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/paid').set({
            status: 'paid',
            playerKey: 'team-1::player-2',
            feeTitle: 'Paid dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });
        await env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/disabled').set({
            status: 'unpaid',
            playerKey: 'team-1::player-3',
            feeTitle: 'Silent dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, 'Reminder: Open dues is due soon');
        assert.deepEqual([...new Set(env.updatedDocs.map((write) => write.path))], [
            'teams/team-1/feeBatches/batch-1/feeRecipients/eligible'
        ]);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders dedupes repeated scheduler runs without suppressing different fees', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        await env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/recipient-a').set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-30T12:00:00.000Z'
        });
        await env.firestoreState.doc('teams/team-1/feeBatches/batch-2/feeRecipients/recipient-b').set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Uniform dues',
            amountCents: 3000,
            dueDate: '2026-06-30T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();
        await moduleExports.sendFeeUnpaidDueReminders();

        assert.equal(env.messagingCalls.length, 2);
        assert.deepEqual(env.messagingCalls.map((call) => call.data.appRoute).sort(), [
            '/parent-tools/fees?teamId=team-1&batchId=batch-1&recipientId=recipient-a',
            '/parent-tools/fees?teamId=team-1&batchId=batch-2&recipientId=recipient-b'
        ]);
        assert.deepEqual([...new Set(env.updatedDocs.map((write) => write.path))].sort(), [
            'teams/team-1/feeBatches/batch-1/feeRecipients/recipient-a',
            'teams/team-1/feeBatches/batch-2/feeRecipients/recipient-b'
        ]);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders sends a new 24-hour reminder after an earlier 72-hour reminder', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: {
            ownerId: 'coach-1',
            adminEmails: [],
            scheduleNotifications: { reminderHours: 24 }
        },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/later-threshold');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z',
            reminderSentAt: { seconds: 1 },
            reminderThresholdHours: 72
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(recipient.reminderThresholdHours, 24);
        assert.ok(recipient.reminderSentAt);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders releases its lease when final Auth validation fails', async () => {
    const authError = () => Object.assign(new Error('temporary Auth outage'), { code: 'auth/internal-error' });
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentPlayerKeys: ['team-1::player-1'], parentTeamIds: ['team-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        authGetUsersErrors: [null, authError(), authError(), authError()],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/retryable');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Retryable dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await assert.rejects(
            moduleExports.sendFeeUnpaidDueReminders(),
            (error) => error.notificationAuthResolutionFailed === true
        );
        const failedRecipient = (await ref.get()).data();
        assert.equal(failedRecipient.reminderSentAt, undefined);
        assert.equal(failedRecipient.reminderDeliveryClaimId, undefined);
        assert.equal(env.messagingCalls.length, 0);

        await moduleExports.sendFeeUnpaidDueReminders();
        assert.equal(env.messagingCalls.length, 1);
        assert.ok((await ref.get()).data().reminderSentAt);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders blocks a parent disabled after lease acquisition', async () => {
    const userDocs = {
        'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
    };
    const authUsersByUid = {
        'parent-1': { email: 'parent@example.com', disabled: false }
    };
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs,
        authUsersByUid,
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        onAuthGetUsersCall: ({ callCount }) => {
            if (callCount === 2) authUsersByUid['parent-1'].disabled = true;
        },
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/disabled-after-claim');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Private dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(recipient.reminderSentAt, undefined);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders blocks team access revoked after lease acquisition', async () => {
    const userDocs = {
        'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
    };
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs,
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        onAuthGetUsersCall: ({ callCount }) => {
            if (callCount === 2) {
                userDocs['parent-1'].parentTeamIds = [];
                userDocs['parent-1'].parentPlayerKeys = [];
            }
        },
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/revoked-after-claim');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Private dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(recipient.reminderSentAt, undefined);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders rechecks payment state after lease acquisition', async () => {
    let recipientRef;
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        onAuthGetUsersCall: async ({ callCount }) => {
            if (callCount === 2) {
                await recipientRef.update({ status: 'paid', amountPaidCents: 2500 });
            }
        },
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        recipientRef = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/paid-after-claim');
        await recipientRef.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Private dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await recipientRef.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(recipient.status, 'paid');
        assert.equal(recipient.reminderSentAt, undefined);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders rejects an inactive player link even when a sibling keeps team access', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': {
                parentTeamIds: ['team-1'],
                parentPlayerKeys: ['team-1::inactive-player', 'team-1::active-sibling']
            }
        },
        playerDocs: {
            'inactive-player': { active: false },
            'active-sibling': { active: true }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/inactive-player-fee');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::inactive-player',
            feeTitle: 'Inactive player dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(recipient.reminderSentAt, undefined);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders filters an unlinked parent while delivering to the linked co-parent', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'removed-parent': {
                parentTeamIds: ['team-1'],
                parentPlayerKeys: ['team-1::active-sibling']
            },
            'linked-parent': {
                parentTeamIds: ['team-1'],
                parentPlayerKeys: ['team-1::fee-player']
            }
        },
        playerDocs: {
            'fee-player': { active: true },
            'active-sibling': { active: true }
        },
        indexedTargets: [
            { uid: 'removed-parent', deviceId: 'removed-device', token: 'removed-token', categories: { fees: true } },
            { uid: 'linked-parent', deviceId: 'linked-device', token: 'linked-token', categories: { fees: true } }
        ],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/coparent-filter');
        await ref.set({
            status: 'unpaid',
            parentUserId: 'removed-parent',
            playerKey: 'team-1::fee-player',
            feeTitle: 'Player dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.deepEqual(env.messagingCalls.map((call) => call.tokens), [['linked-token']]);
        assert.deepEqual(env.inboxWrites.map((write) => write.uid), ['linked-parent']);
        assert.ok(recipient.reminderSentAt);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('fee reminder claim lease expires after an interrupted Auth-failure release', async () => {
    const nowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({ nowMillis });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/stale-lease');
        await ref.set({
            status: 'unpaid',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        const abandonedClaimId = await moduleExports._internal.claimFeeDueReminder(ref, {
            nowMillis,
            reminderThresholdHours: 72
        });
        assert.ok(abandonedClaimId);

        const replacementClaimId = await moduleExports._internal.claimFeeDueReminder(ref, {
            nowMillis: nowMillis + moduleExports._internal.FEE_REMINDER_CLAIM_LEASE_MS + 1,
            reminderThresholdHours: 72
        });
        assert.ok(replacementClaimId);
        assert.notEqual(replacementClaimId, abandonedClaimId);
        assert.equal((await ref.get()).data().reminderSentAt, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders retries an orphan lease and sends once after expiry', async () => {
    let currentNowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: {
            ownerId: 'coach-1',
            adminEmails: [],
            scheduleNotifications: { reminderHours: 24 }
        },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        nowMillis: currentNowMillis,
        nowMillisProvider: () => currentNowMillis
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/orphan-lease');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: new Date(currentNowMillis + 60 * 1000).toISOString(),
            reminderDeliveryClaimId: 'orphaned-attempt',
            reminderDeliveryClaimExpiresAtMillis: currentNowMillis + moduleExports._internal.FEE_REMINDER_CLAIM_LEASE_MS
        });

        await assert.rejects(
            moduleExports.sendFeeUnpaidDueReminders(),
            (error) => error.feeReminderClaimActive === true
        );
        assert.equal(env.messagingCalls.length, 0);
        assert.equal((await ref.get()).data().reminderSentAt, undefined);

        currentNowMillis += moduleExports._internal.FEE_REMINDER_CLAIM_LEASE_MS + 1;
        await moduleExports.sendFeeUnpaidDueReminders();
        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 1);
        assert.ok(recipient.reminderSentAt);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders retries a transient sent-marker transaction failure', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        transactionErrors: [null, new Error('temporary marker transaction failure')],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/marker-retry');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await assert.rejects(
            moduleExports.sendFeeUnpaidDueReminders(),
            (error) => error.feeReminderPreEffectFailed === true
        );
        assert.equal(env.messagingCalls.length, 0);
        assert.equal((await ref.get()).data().reminderSentAt, undefined);
        assert.equal((await ref.get()).data().reminderDeliveryClaimId, undefined);

        await moduleExports.sendFeeUnpaidDueReminders();
        assert.equal(env.messagingCalls.length, 1);
        assert.ok((await ref.get()).data().reminderSentAt);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders reconciles an ambiguously committed sent marker before delivery', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        transactionPostCommitErrors: [null, new Error('marker commit acknowledgement lost')],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/marker-reconcile');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 1);
        assert.ok(recipient.reminderSentAt);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
        assert.equal(recipient.reminderSentClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders clears a claim-owned marker when acknowledgement reconciliation fails', async () => {
    const recipientPath = 'teams/team-1/feeBatches/batch-1/feeRecipients/marker-release';
    let currentNowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        transactionPostCommitErrors: [null, new Error('marker commit acknowledgement lost')],
        transactionErrors: [null, null, new Error('release transaction failed')],
        docGetErrors: {
            [recipientPath]: [null, null, new Error('marker reconciliation read failed')]
        },
        nowMillis: currentNowMillis,
        nowMillisProvider: () => currentNowMillis
    });

    try {
        const ref = env.firestoreState.doc(recipientPath);
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await assert.rejects(
            moduleExports.sendFeeUnpaidDueReminders(),
            (error) => error.feeReminderPreEffectFailed === true
        );
        const strandedRecipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.ok(strandedRecipient.reminderSentAt);
        assert.ok(strandedRecipient.reminderSentClaimId);
        assert.ok(strandedRecipient.reminderDeliveryClaimId);
        assert.equal(strandedRecipient.reminderEffectsStartedAt, undefined);

        await assert.rejects(
            moduleExports.sendFeeUnpaidDueReminders(),
            (error) => error.feeReminderClaimActive === true
        );
        assert.equal(env.messagingCalls.length, 0);

        currentNowMillis += moduleExports._internal.FEE_REMINDER_CLAIM_LEASE_MS + 1;
        await moduleExports.sendFeeUnpaidDueReminders();
        assert.equal(env.messagingCalls.length, 1);
        const recoveredRecipient = (await ref.get()).data();
        assert.ok(recoveredRecipient.reminderSentAt);
        assert.equal(recoveredRecipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('expired prepared recovery cannot clear a claim after its effects boundary starts', async () => {
    const nowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({ nowMillis });

    try {
        const claimId = 'effect-started-claim';
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/effect-race');
        await ref.set({
            status: 'unpaid',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z',
            reminderDeliveryClaimId: claimId,
            reminderDeliveryClaimExpiresAtMillis: nowMillis - 1,
            reminderSentAt: { seconds: 1 },
            reminderThresholdHours: 72,
            reminderSentClaimId: claimId,
            reminderSentTargetUserIds: ['parent-1'],
            reminderEffectsStartedAt: { seconds: 2 }
        });

        const released = await moduleExports._internal.releaseFeeDueReminderClaim(
            ref,
            claimId,
            new Error('stale recovery'),
            {
                requireExpiredAtMillis: nowMillis,
                requireNoEffectsStarted: true,
                requirePreparedMarker: true
            }
        );

        const recipient = (await ref.get()).data();
        assert.equal(released, false);
        assert.equal(recipient.reminderDeliveryClaimId, claimId);
        assert.equal(recipient.reminderSentClaimId, claimId);
        assert.ok(recipient.reminderEffectsStartedAt);

        await moduleExports.sendFeeUnpaidDueReminders();
        const finalizedRecipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(finalizedRecipient.reminderDeliveryClaimId, undefined);
        assert.equal(finalizedRecipient.reminderDeliveryClaimExpiresAtMillis, undefined);
        assert.equal(finalizedRecipient.reminderSentClaimId, undefined);
        assert.equal(finalizedRecipient.reminderEffectsStartedAt, undefined);
        assert.ok(finalizedRecipient.reminderSentAt);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders leaves an active effects-started claim intact until expiry', async () => {
    let currentNowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        nowMillis: currentNowMillis,
        nowMillisProvider: () => currentNowMillis
    });

    try {
        const claimId = 'active-effect-claim';
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/active-effect');
        await ref.set({
            status: 'unpaid',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z',
            reminderDeliveryClaimId: claimId,
            reminderDeliveryClaimExpiresAtMillis: currentNowMillis + moduleExports._internal.FEE_REMINDER_CLAIM_LEASE_MS,
            reminderSentAt: { seconds: 1 },
            reminderThresholdHours: 72,
            reminderSentClaimId: claimId,
            reminderSentTargetUserIds: ['parent-1'],
            reminderEffectsStartedAt: { seconds: 2 }
        });

        await moduleExports.sendFeeUnpaidDueReminders();
        const activeRecipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(activeRecipient.reminderDeliveryClaimId, claimId);
        assert.ok(activeRecipient.reminderDeliveryClaimExpiresAtMillis);
        assert.equal(activeRecipient.reminderSentClaimId, claimId);
        assert.ok(activeRecipient.reminderEffectsStartedAt);

        currentNowMillis += moduleExports._internal.FEE_REMINDER_CLAIM_LEASE_MS + 1;
        await moduleExports.sendFeeUnpaidDueReminders();
        const finalizedRecipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.ok(finalizedRecipient.reminderSentAt);
        assert.equal(finalizedRecipient.reminderDeliveryClaimId, undefined);
        assert.equal(finalizedRecipient.reminderDeliveryClaimExpiresAtMillis, undefined);
        assert.equal(finalizedRecipient.reminderSentClaimId, undefined);
        assert.equal(finalizedRecipient.reminderEffectsStartedAt, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders clears an expired terminally ineligible lease', async () => {
    const nowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({ nowMillis });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/paid-stale-lease');
        await ref.set({
            status: 'paid',
            amountCents: 4500,
            amountPaidCents: 4500,
            dueDate: '2026-06-27T12:00:00.000Z',
            reminderDeliveryClaimId: 'stale-paid-claim',
            reminderDeliveryClaimExpiresAtMillis: nowMillis - 1
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
        assert.equal(recipient.reminderDeliveryClaimExpiresAtMillis, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders reconciles an ambiguously committed lease acquisition', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        transactionPostCommitErrors: [new Error('claim commit acknowledgement lost')],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/claim-reconcile');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();

        const recipient = (await ref.get()).data();
        assert.equal(env.messagingCalls.length, 1);
        assert.ok(recipient.reminderSentAt);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders retries a transient lease-acquisition transaction failure', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        transactionErrors: [new Error('temporary claim transaction failure')],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/claim-retry');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await assert.rejects(
            moduleExports.sendFeeUnpaidDueReminders(),
            (error) => error.feeReminderPreEffectFailed === true
        );
        assert.equal(env.messagingCalls.length, 0);
        assert.equal((await ref.get()).data().reminderSentAt, undefined);
        assert.equal((await ref.get()).data().reminderDeliveryClaimId, undefined);

        await moduleExports.sendFeeUnpaidDueReminders();
        assert.equal(env.messagingCalls.length, 1);
        assert.ok((await ref.get()).data().reminderSentAt);
    } finally {
        cleanup();
    }
});

test('fee reminder sent marker prevents duplicates when finalization is interrupted', async () => {
    const nowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({ nowMillis });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/interrupted-finalize');
        await ref.set({
            status: 'unpaid',
            parentUserId: 'parent-1',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        const claimId = await moduleExports._internal.claimFeeDueReminder(ref, {
            nowMillis,
            reminderThresholdHours: 72
        });
        assert.ok(claimId);
        assert.deepEqual(await moduleExports._internal.markFeeDueReminderClaimSent(ref, claimId, {
            nowMillis,
            reminderThresholdHours: 72,
            teamId: 'team-1',
            authorizedPayerUserIds: ['parent-1']
        }), ['parent-1']);
        assert.equal(await moduleExports._internal.claimFeeDueReminder(ref, {
            nowMillis: nowMillis + moduleExports._internal.FEE_REMINDER_CLAIM_LEASE_MS + 1,
            reminderThresholdHours: 72
        }), null);
        assert.ok((await ref.get()).data().reminderSentAt);
    } finally {
        cleanup();
    }
});

test('sendFeeUnpaidDueReminders retains its sent marker after an ambiguous delivery failure', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        sendEachErrors: [new Error('ambiguous messaging failure')],
        nowMillis: Date.parse('2026-06-28T12:00:00.000Z')
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/ambiguous-send');
        await ref.set({
            status: 'unpaid',
            playerKey: 'team-1::player-1',
            feeTitle: 'Private dues',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        await moduleExports.sendFeeUnpaidDueReminders();
        const recipient = (await ref.get()).data();
        assert.ok(recipient.reminderSentAt);
        assert.equal(recipient.reminderDeliveryClaimId, undefined);
        assert.match(recipient.reminderLastError, /ambiguous messaging failure/);
        const failureLog = env.platformLogs.find(({ level, args }) => (
            level === 'info'
            && args[0] === 'sendFeeUnpaidDueReminders: upcoming delivery complete'
            && args[1]?.failedCount === 1
        ));
        assert.deepEqual(failureLog?.args[1], {
            pagesAttempted: 1,
            stoppedBecause: 'drained',
            examinedCount: 1,
            sentCount: 0,
            failedCount: 1
        });

        await moduleExports.sendFeeUnpaidDueReminders();
        assert.equal(env.messagingCalls.length, 1);
    } finally {
        cleanup();
    }
});

test('fee reminder finalization cannot clear a marker owned by another delivery claim', async () => {
    const nowMillis = Date.parse('2026-06-28T12:00:00.000Z');
    const { moduleExports, env, cleanup } = loadNotificationInternals({ nowMillis });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/concurrent');
        await ref.set({
            status: 'unpaid',
            amountCents: 2500,
            dueDate: '2026-06-29T12:00:00.000Z'
        });

        const failedClaimId = await moduleExports._internal.claimFeeDueReminder(ref, {
            nowMillis,
            reminderThresholdHours: 72
        });
        assert.ok(failedClaimId);
        await assert.rejects(
            moduleExports._internal.claimFeeDueReminder(ref, {
                nowMillis,
                reminderThresholdHours: 72
            }),
            (error) => error.feeReminderClaimActive === true
        );

        await ref.update({
            reminderDeliveryClaimId: 'successful-overlapping-run',
            reminderSentAt: { __serverTimestamp: true }
        });
        const released = await moduleExports._internal.finalizeFeeDueReminderClaim(
            ref,
            failedClaimId,
            { error: new Error('failed overlapping run') }
        );

        assert.equal(released, false);
        const finalRecipient = (await ref.get()).data();
        assert.equal(finalRecipient.reminderDeliveryClaimId, 'successful-overlapping-run');
        assert.ok(finalRecipient.reminderSentAt);
    } finally {
        cleanup();
    }
});

test('notifyFeeAssigned sends fees notifications only to opted-in payer targets', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        parentUserIds: ['parent-1'],
        playerDocs: {
            'player-1': { parents: [{ userId: 'parent-1' }] }
        },
        privateProfileDocs: {
            'player-1': { parents: [{ userId: 'parent-1' }] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/recipient-1');
        const snapshot = makeSnapshot(ref, {
            playerId: 'player-1',
            feeTitle: 'Tournament dues',
            amountCents: 4500,
            dueDate: '2026-07-01T12:00:00.000Z'
        });
        const context = { params: { teamId: 'team-1', batchId: 'batch-1', recipientId: 'recipient-1' } };

        const result = await moduleExports.notifyFeeAssigned(snapshot, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'New fee assigned: Tournament dues ($45.00)');
        assert.equal(env.messagingCalls[0].body, '$45.00 has been assigned, due Jul 1, 2026.');
        assert.equal(env.messagingCalls[0].data.category, 'fees');
        assert.equal(env.messagingCalls[0].data.appRoute, '/parent-tools/fees?teamId=team-1&batchId=batch-1');
        assert.equal(env.auditWrites.length, 1);
        assert.equal(env.auditWrites[0].value.category, 'fees');
    } finally {
        cleanup();
    }
});

test('notifyFeeAssigned resolves app-created child fee recipients through parentPlayerKeys', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-2': { parentPlayerKeys: ['team-1::player-2'] }
        },
        indexedTargets: [
            { uid: 'parent-2', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-2/feeRecipients/recipient-2');
        const snapshot = makeSnapshot(ref, {
            childId: 'player-2',
            playerKey: 'team-1::player-2',
            feeTitle: 'Winter dues',
            balanceDueCents: 8000
        });
        const context = { params: { teamId: 'team-1', batchId: 'batch-2', recipientId: 'recipient-2' } };

        const result = await moduleExports.notifyFeeAssigned(snapshot, context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, 'New fee assigned: Winter dues ($80.00)');
    } finally {
        cleanup();
    }
});

test('notifyFeeAssigned finds payer siblings when recipient document IDs differ from player IDs', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': {
                parentPlayerKeys: ['team-1::player-1', 'team-1::player-2', 'team-2::other-team-player']
            }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ]
    });

    try {
        const recipientA = {
            childId: 'player-1',
            childName: 'Avery',
            feeTitle: 'Spring dues',
            amountCents: 2500,
            dueDate: '2026-07-01T12:00:00.000Z'
        };
        const recipientB = {
            childId: 'player-2',
            childName: 'Blake',
            feeTitle: 'Spring dues',
            amountCents: 2500,
            dueDate: '2026-07-01T12:00:00.000Z'
        };
        const refA = env.firestoreState.doc('teams/team-1/feeBatches/batch-3/feeRecipients/recipient-a');
        const refB = env.firestoreState.doc('teams/team-1/feeBatches/batch-3/feeRecipients/recipient-b');
        await refA.set(recipientA);
        await refB.set(recipientB);
        for (let index = 3; index <= 100; index += 1) {
            await env.firestoreState
                .doc(`teams/team-1/feeBatches/batch-3/feeRecipients/player-${index}`)
                .set({
                    playerKey: `team-1::player-${index}`,
                    childName: `Player ${index}`,
                    feeTitle: 'Spring dues',
                    amountCents: 2500
                });
        }
        const contextA = { params: { teamId: 'team-1', batchId: 'batch-3', recipientId: 'recipient-a' } };
        const contextB = { params: { teamId: 'team-1', batchId: 'batch-3', recipientId: 'recipient-b' } };

        const firstResult = await moduleExports.notifyFeeAssigned(makeSnapshot(refA, recipientA), contextA);
        const secondResult = await moduleExports.notifyFeeAssigned(makeSnapshot(refB, recipientB), contextB);

        assert.equal(firstResult?.successCount, 1);
        assert.equal(secondResult, null);
        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, 'New fees assigned: Spring dues ($50.00 total)');
        assert.equal(env.messagingCalls[0].body, '$50.00 has been assigned for Avery and Blake, due Jul 1, 2026.');
        assert.equal(env.counts.parentQueries, 2);
        assert.equal(env.counts.userRecordGets, 1);
        assert.equal(env.counts.feeRecipientDocGets, 0);
    } finally {
        cleanup();
    }
});

test('notifyFeeAssigned falls back to the trigger recipient when a payer sibling document is missing', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentPlayerKeys: ['team-1::player-1', 'team-1::missing-player'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ]
    });

    try {
        const recipient = {
            playerKey: 'team-1::player-1',
            childName: 'Avery',
            feeTitle: 'Spring dues',
            amountCents: 2500
        };
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-missing/feeRecipients/player-1');
        const context = { params: { teamId: 'team-1', batchId: 'batch-missing', recipientId: 'player-1' } };

        const result = await moduleExports.notifyFeeAssigned(makeSnapshot(ref, recipient), context);

        assert.equal(result?.successCount, 1);
        assert.equal(env.messagingCalls.length, 1);
        assert.equal(env.messagingCalls[0].title, 'New fee assigned: Spring dues ($25.00)');
        assert.equal(env.counts.feeRecipientDocGets, 0);
    } finally {
        cleanup();
    }
});

test('notifyFeeAssigned writes a fees inbox item when the payer has no push device', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedRecipients: [
            { uid: 'parent-1', roles: ['parent'], tokens: [], categories: { fees: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-tokenless/feeRecipients/player-1');
        const result = await moduleExports.notifyFeeAssigned(makeSnapshot(ref, {
            playerKey: 'team-1::player-1',
            feeTitle: 'Spring dues',
            amountCents: 2500
        }), { params: { teamId: 'team-1', batchId: 'batch-tokenless', recipientId: 'player-1' } });

        assert.equal(result?.successCount, 0);
        assert.equal(env.messagingCalls.length, 0);
        assert.deepEqual(env.inboxWrites.map((write) => ({
            uid: write.uid,
            category: write.value.category
        })), [{ uid: 'parent-1', category: 'fees' }]);
    } finally {
        cleanup();
    }
});

test('notifyFeeAssigned releases assignment claims when delivery fails so retries can resend', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentPlayerKeys: ['team-1::player-1'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } }
        ],
        sendEachErrors: [new Error('temporary FCM outage')]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-5/feeRecipients/recipient-5');
        const snapshot = makeSnapshot(ref, {
            playerKey: 'team-1::player-1',
            feeTitle: 'Retry dues',
            amountCents: 2500
        });
        const context = { params: { teamId: 'team-1', batchId: 'batch-5', recipientId: 'recipient-5' } };

        await assert.rejects(() => moduleExports.notifyFeeAssigned(snapshot, context), /temporary FCM outage/);
        const retryResult = await moduleExports.notifyFeeAssigned(snapshot, context);

        assert.equal(retryResult?.successCount, 1);
        assert.equal(env.messagingCalls.length, 2);
        assert.equal(env.deletedPaths.includes('teams/team-1/feeBatches/batch-5/assignmentNotificationClaims/parent-1'), true);
        assert.equal(env.auditWrites.length, 1);
    } finally {
        cleanup();
    }
});

test('notifyFeeAssigned stays silent when the payer disabled fee notifications', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-3': { parentPlayerKeys: ['team-1::player-3'] }
        },
        indexedTargets: [
            { uid: 'parent-3', deviceId: 'parent-device', token: 'parent-token', categories: { fees: false } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-4/feeRecipients/recipient-4');
        const snapshot = makeSnapshot(ref, {
            playerKey: 'team-1::player-3',
            feeTitle: 'Silent dues',
            amountCents: 2500
        });
        const context = { params: { teamId: 'team-1', batchId: 'batch-4', recipientId: 'recipient-4' } };

        const result = await moduleExports.notifyFeeAssigned(snapshot, context);

        assert.equal(result, null);
        assert.equal(env.messagingCalls.length, 0);
        assert.equal(env.auditWrites.length, 0);
    } finally {
        cleanup();
    }
});

test('notifyFeeMarkedPaid sends fees notifications to payer and staff and records audit entries', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['assistant@example.com'] },
        parentUserIds: ['parent-1'],
        authUsersByEmail: { 'assistant@example.com': 'coach-2' },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } },
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { fees: true } },
            { uid: 'coach-2', deviceId: 'assistant-device', token: 'assistant-token', categories: { fees: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/recipient-2');
        const change = makeChange(ref, { status: 'pending', amountPaidCents: 0 }, {
            status: 'paid',
            feeTitle: 'Tournament dues',
            userId: 'parent-1',
            parentName: 'Pat Parent',
            amountPaidCents: 2500,
            manualPayment: { amountPaidCents: 2500 }
        });
        const context = { params: { teamId: 'team-1', batchId: 'batch-1', recipientId: 'recipient-2' } };

        const result = await moduleExports.notifyFeeMarkedPaid(change, context);

        assert.equal(result, null);
        assert.equal(env.messagingCalls.length, 2);
        assert.deepEqual(env.messagingCalls.map((call) => call.tokens.length).sort(), [1, 2]);
        const payerNotification = env.messagingCalls.find((call) => call.tokens.includes('parent-token'));
        const staffNotification = env.messagingCalls.find((call) => call.tokens.includes('coach-token'));
        assert.equal(payerNotification.title, 'Payment received: Tournament dues');
        assert.equal(payerNotification.body, 'We received your $25.00 payment. Thank you!');
        assert.equal(payerNotification.data.appRoute, '/parent-tools/fees?teamId=team-1&batchId=batch-1&recipientId=recipient-2');
        assert.equal(staffNotification.title, 'Fee paid: Tournament dues');
        assert.equal(staffNotification.body, 'Pat Parent paid $25.00.');
        assert.equal(staffNotification.data.appRoute, '/teams/team-1/fees/batch-1?recipientId=recipient-2');
        assert.equal(env.auditWrites.length, 2);
        assert.deepEqual(env.auditWrites.map((entry) => entry.value.category), ['fees', 'fees']);
        assert.deepEqual(env.auditWrites.map((entry) => entry.value.appRoute).sort(), [
            '/parent-tools/fees?teamId=team-1&batchId=batch-1&recipientId=recipient-2',
            '/teams/team-1/fees/batch-1?recipientId=recipient-2'
        ]);
    } finally {
        cleanup();
    }
});


test('notifyFeeMarkedPaid avoids payment wording when a credit marks the fee as paid', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['assistant@example.com'] },
        parentUserIds: ['parent-1'],
        authUsersByEmail: { 'assistant@example.com': 'coach-2' },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { fees: true } },
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { fees: true } },
            { uid: 'coach-2', deviceId: 'assistant-device', token: 'assistant-token', categories: { fees: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/feeBatches/batch-1/feeRecipients/recipient-3');
        const change = makeChange(ref, { status: 'pending', amountPaidCents: 2500 }, {
            status: 'paid',
            feeTitle: 'Tournament dues',
            userId: 'parent-1',
            parentName: 'Pat Parent',
            amountPaidCents: 2500,
            amountDueCents: 2500
        });
        const context = { params: { teamId: 'team-1', batchId: 'batch-1', recipientId: 'recipient-3' } };

        const result = await moduleExports.notifyFeeMarkedPaid(change, context);

        assert.equal(result, null);
        assert.equal(env.messagingCalls.length, 2);
        const payerNotification = env.messagingCalls.find((call) => call.tokens.includes('parent-token'));
        const staffNotification = env.messagingCalls.find((call) => call.tokens.includes('coach-token'));
        assert.equal(payerNotification.title, 'Fee paid: Tournament dues');
        assert.equal(payerNotification.body, 'Your fee balance is now marked as paid.');
        assert.equal(staffNotification.title, 'Fee paid: Tournament dues');
        assert.equal(staffNotification.body, "Pat Parent's fee balance is now marked as paid.");
    } finally {
        cleanup();
    }
});

test('notifyPublishedCertificateAward sends awards notifications to linked parents', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-1': { parentPlayerKeys: ['team-1::player-1'] },
            'parent-2': { parentPlayerKeys: ['team-1::player-2'] }
        },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { awards: true } },
            { uid: 'parent-2', deviceId: 'other-parent-device', token: 'other-parent-token', categories: { awards: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/certificates/certificate-1');
        const publishedCertificate = {
            status: 'published',
            playerId: 'player-1',
            recipientName: 'Jordan B.',
            awardTitle: 'Player of the Match'
        };
        await ref.set(publishedCertificate);

        await moduleExports.notifyPublishedCertificateAward(
            makeChange(ref, { status: 'draft', playerId: 'player-1' }, publishedCertificate),
            { params: { teamId: 'team-1', certificateId: 'certificate-1' }, eventId: 'event-award-1' }
        );

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['parent-token']);
        assert.equal(env.messagingCalls[0].title, 'Award published for Jordan B.');
        assert.equal(env.messagingCalls[0].body, 'Player of the Match is ready to view in ParentTools.');
        assert.equal(env.messagingCalls[0].data.category, 'awards');
        assert.equal(env.messagingCalls[0].data.appRoute, '/parent-tools/certificates?teamId=team-1&certificateId=certificate-1');
        assert.equal(env.messagingCalls[0].webLink, 'https://allplays.ai/app/#/parent-tools/certificates?teamId=team-1&certificateId=certificate-1');
        assert.equal(env.auditWrites.length, 1);
        assert.equal(env.auditWrites[0].value.category, 'awards');
        assert.equal(env.updatedDocs.some((write) => (
            write.path === 'teams/team-1/certificates/certificate-1'
            && write.value.awardNotificationProcessedEventId === 'event-award-1'
        )), true);

        const storedCertificate = (await ref.get()).data();
        assert.equal(storedCertificate.awardNotificationProcessedEventId, 'event-award-1');
        assert.equal('awardNotificationProcessingEventId' in storedCertificate, false);
        assert.equal('awardNotificationProcessingStartedAt' in storedCertificate, false);
    } finally {
        cleanup();
    }
});

test('notifyParentMembershipRequestCreated sends access notifications only to staff reviewers', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: ['assistant@example.com'] },
        parentUserIds: ['parent-1'],
        authUsersByEmail: { 'assistant@example.com': 'coach-2' },
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { access: true } },
            { uid: 'coach-2', deviceId: 'assistant-device', token: 'assistant-token', categories: { access: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { access: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/membershipRequests/request-1');
        const snapshot = makeSnapshot(ref, {
            requesterUserId: 'parent-1',
            requesterName: 'Sam P.',
            playerName: 'Jordan B.',
            relation: 'Parent'
        });
        const context = { params: { teamId: 'team-1', requestId: 'request-1' } };

        await moduleExports.notifyParentMembershipRequestCreated(snapshot, context);

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens.sort(), ['assistant-token', 'coach-token']);
        assert.equal(env.messagingCalls[0].title, 'Access request: Sam P. for Jordan B.');
        assert.equal(env.messagingCalls[0].data.category, 'access');
        assert.equal(env.messagingCalls[0].data.appRoute, '/teams/team-1?tab=roster');
        assert.equal(env.messagingCalls[0].webLink, 'https://allplays.ai/app/#/teams/team-1?tab=roster');
    } finally {
        cleanup();
    }
});

test('notifyParentMembershipRequestUpdated sends approval and decline decisions only once to the requester', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', name: 'Team Bears', adminEmails: [] },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { access: true } }
        ]
    });

    try {
        const approveRef = env.firestoreState.doc('teams/team-1/membershipRequests/request-2');
        const declineRef = env.firestoreState.doc('teams/team-1/membershipRequests/request-3');
        const approveContext = { params: { teamId: 'team-1', requestId: 'request-2' } };
        const declineContext = { params: { teamId: 'team-1', requestId: 'request-3' } };

        const firstResult = await moduleExports.notifyParentMembershipRequestUpdated(
            makeChange(approveRef,
                { requesterUserId: 'parent-1', playerName: 'Jordan B.', status: 'pending' },
                { requesterUserId: 'parent-1', playerName: 'Jordan B.', status: 'approved' }
            ),
            approveContext
        );
        const secondResult = await moduleExports.notifyParentMembershipRequestUpdated(
            makeChange(approveRef,
                { requesterUserId: 'parent-1', playerName: 'Jordan B.', status: 'approved' },
                { requesterUserId: 'parent-1', playerName: 'Jordan B.', status: 'approved', decisionNote: 'Still approved' }
            ),
            approveContext
        );
        await moduleExports.notifyParentMembershipRequestUpdated(
            makeChange(declineRef,
                { requesterUserId: 'parent-1', playerName: 'Casey B.', status: 'pending' },
                { requesterUserId: 'parent-1', playerName: 'Casey B.', status: 'declined' }
            ),
            declineContext
        );
        await moduleExports.notifyParentMembershipRequestUpdated(
            makeChange(declineRef,
                { requesterUserId: 'parent-1', playerName: 'Casey B.', status: 'declined' },
                { requesterUserId: 'parent-1', playerName: 'Casey B.', status: 'declined', decisionNote: 'Still declined' }
            ),
            declineContext
        );

        assert.equal(firstResult, null);
        assert.equal(secondResult, null);
        assert.equal(env.messagingCalls.length, 2);
        assert.equal(env.messagingCalls[0].tokens[0], 'parent-token');
        assert.equal(env.messagingCalls[0].title, 'You now have access to Team Bears');
        assert.equal(env.messagingCalls[0].webLink, 'https://allplays.ai/app/#/teams/team-1');
        assert.equal(env.messagingCalls[1].tokens[0], 'parent-token');
        assert.equal(env.messagingCalls[1].title, 'Access request declined for Team Bears');
        assert.equal(env.messagingCalls[1].body, 'Your request for Casey B. was declined.');
    } finally {
        cleanup();
    }
});

test('notifyRegistrationSubmitted sends access notifications to staff review targets', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { access: true } },
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { access: true } }
        ],
        parentUserIds: ['parent-1']
    });

    try {
        const ref = env.firestoreState.doc('teams/team-1/registrationForms/form-1/registrations/reg-1');
        const snapshot = makeSnapshot(ref, {
            participant: { name: 'Jordan B.' },
            programName: 'Summer Skills Camp'
        });
        const context = { params: { teamId: 'team-1', formId: 'form-1', registrationId: 'reg-1' } };

        await moduleExports.notifyRegistrationSubmitted(snapshot, context);

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['coach-token']);
        assert.equal(env.messagingCalls[0].title, 'Registration submitted: Jordan B.');
        assert.equal(env.messagingCalls[0].data.appRoute, '/teams/team-1/registrations/form-1');
        assert.equal(env.messagingCalls[0].webLink, 'https://allplays.ai/app/#/teams/team-1/registrations/form-1');
    } finally {
        cleanup();
    }
});

test('notifyRegistrationStatusChanged sends distinct approve, decline, and promotion notifications without refiring on resave', async () => {
    const baseOptions = {
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        authUsersByEmail: { 'guardian@example.com': 'parent-1' },
        indexedTargets: [
            { uid: 'parent-1', deviceId: 'parent-device', token: 'parent-token', categories: { access: true } }
        ]
    };

    const approvedEnv = loadNotificationInternals(baseOptions);
    try {
        const ref = approvedEnv.env.firestoreState.doc('teams/team-1/registrationForms/form-1/registrations/reg-approved');
        const context = { params: { teamId: 'team-1', formId: 'form-1', registrationId: 'reg-approved' } };
        await approvedEnv.moduleExports.notifyRegistrationStatusChanged(
            makeChange(ref,
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'pending' },
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'enrolled' }
            ),
            context
        );
        await approvedEnv.moduleExports.notifyRegistrationStatusChanged(
            makeChange(ref,
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'enrolled' },
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'enrolled', decisionNote: 'Resaved' }
            ),
            context
        );

        assert.equal(approvedEnv.env.messagingCalls.length, 1);
        assert.equal(approvedEnv.env.messagingCalls[0].title, 'Registration approved: Jordan B.');
        assert.equal(approvedEnv.env.messagingCalls[0].body, 'Jordan B. is approved for Summer Skills Camp.');
        assert.equal(approvedEnv.env.messagingCalls[0].data.appRoute, '/parent-tools/registrations/team-1/form-1?registrationId=reg-approved');
    } finally {
        approvedEnv.cleanup();
    }

    const declinedEnv = loadNotificationInternals(baseOptions);
    try {
        const ref = declinedEnv.env.firestoreState.doc('teams/team-1/registrationForms/form-1/registrations/reg-declined');
        const context = { params: { teamId: 'team-1', formId: 'form-1', registrationId: 'reg-declined' } };
        await declinedEnv.moduleExports.notifyRegistrationStatusChanged(
            makeChange(ref,
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'pending' },
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'rejected' }
            ),
            context
        );

        assert.equal(declinedEnv.env.messagingCalls.length, 1);
        assert.equal(declinedEnv.env.messagingCalls[0].title, 'Registration declined: Jordan B.');
        assert.equal(declinedEnv.env.messagingCalls[0].body, "Jordan B.'s Summer Skills Camp application was declined.");
    } finally {
        declinedEnv.cleanup();
    }

    const promotedEnv = loadNotificationInternals(baseOptions);
    try {
        const ref = promotedEnv.env.firestoreState.doc('teams/team-1/registrationForms/form-1/registrations/reg-promoted');
        const context = { params: { teamId: 'team-1', formId: 'form-1', registrationId: 'reg-promoted' } };
        await promotedEnv.moduleExports.notifyRegistrationStatusChanged(
            makeChange(ref,
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'waitlisted' },
                { guardian: { email: 'guardian@example.com' }, participant: { name: 'Jordan B.' }, programName: 'Summer Skills Camp', status: 'offer-extended' }
            ),
            context
        );

        assert.equal(promotedEnv.env.messagingCalls.length, 1);
        assert.equal(promotedEnv.env.messagingCalls[0].title, 'Spot available: Jordan B.');
        assert.equal(promotedEnv.env.messagingCalls[0].body, 'Summer Skills Camp has an available spot for Jordan B..');
    } finally {
        promotedEnv.cleanup();
    }
});

test('notifyInviteRedeemed resolves the inviter only when a roster or staff invite is accepted', async () => {
    const { moduleExports, env, cleanup } = loadNotificationInternals({
        teamDoc: { ownerId: 'coach-1', adminEmails: [] },
        userDocs: {
            'parent-2': { displayName: 'Pat R.' }
        },
        indexedTargets: [
            { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { access: true } },
            { uid: 'coach-2', deviceId: 'other-coach-device', token: 'other-coach-token', categories: { access: true } }
        ]
    });

    try {
        const ref = env.firestoreState.doc('accessCodes/CODE123');
        const context = { params: { codeId: 'CODE123' } };

        await moduleExports.notifyInviteRedeemed(
            makeChange(ref,
                { type: 'parent_invite', teamId: 'team-1', generatedBy: 'coach-1', used: false },
                { type: 'parent_invite', teamId: 'team-1', generatedBy: 'coach-1', used: true, usedBy: 'parent-2' }
            ),
            context
        );
        await moduleExports.notifyInviteRedeemed(
            makeChange(ref,
                { type: 'parent_invite', teamId: 'team-1', generatedBy: 'coach-1', used: true, usedBy: 'parent-2' },
                { type: 'parent_invite', teamId: 'team-1', generatedBy: 'coach-1', used: true, usedBy: 'parent-2', note: 'Resaved' }
            ),
            context
        );

        assert.equal(env.messagingCalls.length, 1);
        assert.deepEqual(env.messagingCalls[0].tokens, ['coach-token']);
        assert.equal(env.messagingCalls[0].title, 'Pat R. accepted your invite');
        assert.equal(env.messagingCalls[0].webLink, 'https://allplays.ai/app/#/teams/team-1');
    } finally {
        cleanup();
    }
});

for (const category of ['schedule', 'practice', 'liveScore', 'liveChat', 'mentions', 'fees', 'access']) {
    test(`sendCategoryNotification suppresses ${category} when every indexed recipient opted out`, async () => {
        const { internals, env, cleanup } = loadNotificationInternals({
            teamDoc: { ownerId: 'coach-1', adminEmails: [] },
            indexedRecipients: [
                { uid: 'coach-1', deviceId: 'coach-device', token: 'coach-token', categories: { [category]: false } }
            ]
        });

        try {
            const result = await internals.sendCategoryNotification({
                teamId: 'team-1',
                gameId: `${category}-game`,
                category,
                title: 'Notification regression check',
                body: 'This should not send.'
            });

            assert.equal(result, null);
            assert.equal(env.messagingCalls.length, 0);
            assert.equal(env.inboxWrites.length, 0);
            assert.equal(env.auditWrites.length, 0);
        } finally {
            cleanup();
        }
    });
}

test('discard notification proof is exact, retries before delivery, and does not affect ordinary routing', async () => {
    const { Timestamp } = require('firebase-admin/firestore');
    const { discardIdWithTag, discardProjection, discardMarker, discardReceipt } = require('../game-notification-core.cjs');
    const uid = 'coach-1';
    const path = 'teams/team-1/games/game-1';
    const tupleDigest = 'a'.repeat(64);
    const first = 'Q1';
    const resetId = discardIdWithTag('discard-00000000-0000-4000-8000-000000000001-' + tupleDigest, first, null);
    const stamp = new Timestamp(1782600000, 123456000);
    const version = new Timestamp(1782600000, 123789000);
    const later = new Timestamp(1782600000, 123990000);
    const proof = { resetId, path, uid, first, stamp, version, serve: null, tupleDigest };
    const proofPath = 'trackingDiscardReceipts/' + resetId;
    const baseReceipt = makeSnapshot({ id: resetId, path: proofPath }, null);
    const realReceipt = { ...baseReceipt, data: () => discardReceipt(proof), createTime: version, updateTime: version };
    const before = { homeScore: 2, awayScore: 0, status: 'live', updatedBy: uid,
        currentPeriod: 'Q2', gameClockMs: 120, opponentStats: { a: { number: 44, fouls: 1 } },
        saved: { stamp, bytes: Buffer.from('one'), list: [0, null] } };
    const after = discardProjection(before, proof).expected;
    const context = { params: { teamId: 'team-1', gameId: 'game-1', eventId: resetId } };
    const event = (afterData, afterVersion = version, afterPath = path) => ({
        before: { exists: true, ref: { path }, data: () => before },
        after: { exists: true, ref: { path: afterPath }, updateTime: afterVersion, data: () => afterData }
    });
    async function run(check) {
        let reads = 0;
        let receipt = realReceipt;
        let lookupFailure;
        const fixture = loadGameUpdateFixture({
            readDiscardReceipt(p) {
                assert.equal(p, proofPath);
                reads++;
                if (lookupFailure) throw lookupFailure;
                return receipt;
            }
        });
        const { moduleExports, env, cleanup } = fixture;
        try {
            await check({ env, producers: moduleExports, get reads() { return reads; },
                set receipt(next) { receipt = next; }, set failure(error) { lookupFailure = error; },
                update: (afterData, afterVersion, afterPath) =>
                    moduleExports.notifyGameUpdated(event(afterData, afterVersion, afterPath), context) });
        } finally {
            cleanup();
        }
    }

    await run(async (h) => {
        assertGameUpdateDelivery(await h.update({ ...before, homeScore: 3 }), h.env, 'liveScore');
        assert.equal(h.reads, 0);
    });
    await run(async (h) => {
        const failure = new Error('Synthetic receipt lookup outage');
        h.failure = failure;
        await assert.rejects(h.update(after), failure);
        assertQuietGameUpdate(null, h.env);
        h.failure = null;
        assertQuietGameUpdate(await h.update(after), h.env);
        assertQuietGameUpdate(await h.update(after), h.env);
        assert.equal(h.reads, 3);
        assertQuietGameUpdate(await h.producers.notifyOpenOfficiatingSlots(event(after), context), h.env);
        assertQuietGameUpdate(await h.producers.notifyLiveEventCreated({ data: () => discardMarker(proof) }, context), h.env);
    });

    for (const receipt of [
        { ...realReceipt, exists: false },
        { ...realReceipt, ref: { path: proofPath + '-other' } },
        { ...realReceipt, createTime: later },
        { ...realReceipt, updateTime: later },
        ...Object.entries({ gamePath: path + '-other', actorUid: 'different', tupleDigest: 'b'.repeat(64),
            createdAt: later, unexpected: true }).map(([key, value]) =>
            ({ ...realReceipt, data: () => ({ ...discardReceipt(proof), [key]: value }) }))
    ]) {
        await run(async (h) => {
            h.receipt = receipt;
            assertGameUpdateDelivery(await h.update(after), h.env, 'liveScore');
            assert.equal(h.reads, 1);
        });
    }
    for (const patch of [
        { liveResetEventId: resetId.slice(0, -1) + (resetId.endsWith('0') ? '1' : '0') },
        { liveResetAt: later }, { scoreUpdatedAt: later }, { liveClockUpdatedAt: later },
        { scoreUpdatedBy: 'different' }, { liveClockUpdatedBy: 'different' },
        { servingTeam: 'home' }, { liveClockPeriod: 'Q2' }, { currentPeriod: 'Q2' },
        { period: 'Q2', currentPeriod: 'Q2', liveClockPeriod: 'Q2' }, { gameClockMs: 1 },
        { saved: { ...before.saved, stamp: later } }, { saved: { ...before.saved, bytes: Buffer.from('two') } },
        { saved: { ...before.saved, list: [null, 0] } }, { officiatingSlots: [] }
    ]) {
        await run(async (h) => {
            assertGameUpdateDelivery(await h.update({ ...after, ...patch }), h.env, 'liveScore');
            assert.equal(h.reads, 0);
        });
    }
    await run(async (h) => {
        assertGameUpdateDelivery(await h.update(after, version, path + '-other'), h.env, 'liveScore');
        assert.equal(h.reads, 0);
    });
    await run(async (h) => {
        assertGameUpdateDelivery(await h.update(after, later), h.env, 'liveScore');
        assert.equal(h.reads, 1);
    });
});
