import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ getDoc: vi.fn(), getDocs: vi.fn(), count: vi.fn(), flush: vi.fn() }));
vi.mock('@legacy/vendor/firebase-firestore.js', async original => ({
    ...await original<object>(),
    documentId: () => '__id__',
    endBefore: (id: string) => ({ before: id }),
    getDocFromServer: server.getDoc,
    getDocsFromServer: server.getDocs,
    getCountFromServer: server.count,
    waitForPendingWrites: server.flush
}));

vi.mock('@legacy/db.js', () => ({
    addGame: vi.fn(),
    addEvent: vi.fn(),
    broadcastLiveEvent: vi.fn(),
    cancelOccurrence: vi.fn(),
    deleteEvent: vi.fn(),
    deleteGame: vi.fn(),
    deleteSeries: vi.fn(),
    clearOccurrenceOverride: vi.fn(),
    cancelRideRequest: vi.fn(),
    claimAssignmentSlot: vi.fn(),
    claimOpenOfficiatingSlot: vi.fn(),
    closeRideOffer: vi.fn(),
    createRideOffer: vi.fn(),
    getConfigs: vi.fn(),
    getAssignmentClaims: vi.fn(),
    getGame: vi.fn(),
    getGames: vi.fn(),
    getLiveEvents: vi.fn(),
    getPlayers: vi.fn(),
    getPracticePacketCompletions: vi.fn(),
    getPracticeSession: vi.fn(),
    getPracticeSessionByEvent: vi.fn(),
    getPracticeSessions: vi.fn(),
    getRsvpBreakdownByPlayer: vi.fn(),
    getRsvpSummaries: vi.fn(),
    getRsvps: vi.fn(),
    getTeam: vi.fn(),
    getTeams: vi.fn(),
    postChatMessage: vi.fn(),
    postSharedGameCancellationNotification: vi.fn(),
    releaseAssignmentClaim: vi.fn(),
    requestRideSpot: vi.fn(),
    respondToOfficiatingAssignment: vi.fn(),
    submitRsvp: vi.fn(),
    submitRsvpForPlayer: vi.fn(),
    updateEvent: vi.fn(),
    updateGame: vi.fn(),
    updateOccurrence: vi.fn(),
    updatePracticeAttendance: vi.fn(),
    updatePracticeSession: vi.fn(),
    updateRideRequestStatus: vi.fn(),
    updateSeries: vi.fn(),
    updateTeam: vi.fn(),
    upsertPracticeSessionForEvent: vi.fn(),
    upsertPracticePacketCompletion: vi.fn(),
    listRideOffersForEvent: vi.fn()
}));

vi.mock('@legacy/firebase.js', () => ({
    collection: vi.fn(),
    collectionGroup: vi.fn(),
    db: {},
    doc: vi.fn(),
    deleteField: vi.fn(),
    getDoc: vi.fn(),
    getDocs: vi.fn(),
    functions: { name: 'functions' },
    httpsCallable: vi.fn(),
    increment: vi.fn(),
    limit: vi.fn((value: number) => ({ type: 'limit', value })),
    orderBy: vi.fn((field: string, direction: string) => ({ type: 'orderBy', field, direction })),
    query: vi.fn(),
    runTransaction: vi.fn(),
    serverTimestamp: vi.fn(),
    Timestamp: { fromDate: vi.fn((value: Date) => value) },
    where: vi.fn()
}));

import { addGame as legacyAddGame, deleteEvent as legacyDeleteEvent, deleteGame as legacyDeleteGame, deleteSeries as legacyDeleteSeries, getConfigs as legacyGetConfigs, getGame as legacyGetGame, getLiveEvents as legacyGetLiveEvents, getTeam as legacyGetTeam, getTeams as legacyGetTeams } from '@legacy/db.js';
import { collection, db, doc, getDoc, getDocs, httpsCallable, limit, orderBy, query, where } from '@legacy/firebase.js';
import { countTrackerRows, readTrackerDocument, readTrackerRows, waitForTrackerWrites, addGame, deleteEvent, deleteGame, deleteSeries, buildLegacyTournamentGameDocument, buildLegacyTournamentGameDocuments, buildSingleLegacyTournamentGameDocument, getConfigs, getCurrentPracticeSessions, getDelegatedTeamContext, getLiveEvents, getOfficialLinkedTeamIds, getStaffTeams, LegacyTournamentGameAdapterValidationError } from './legacyScheduleDb';

const buildValidLegacyGamePayload = (overrides: Record<string, unknown> = {}) => ({
    type: 'game',
    opponent: 'Tigers',
    date: new Date('2026-06-24T18:30:00.000Z'),
    end: new Date('2026-06-24T20:00:00.000Z'),
    location: 'Main Gym',
    arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
    isHome: true,
    notes: 'Bring dark jerseys',
    assignments: [],
    status: 'scheduled',
    homeScore: 0,
    awayScore: 0,
    countsTowardSeasonRecord: true,
    statTrackerConfigId: null,
    createdBy: 'coach-1',
    ...overrides
});

const validTournamentMetadata = {
    divisionName: '10U Gold',
    bracketName: 'Gold Bracket',
    roundName: 'Semifinal',
    poolName: 'Pool A'
};

beforeEach(() => {
    vi.clearAllMocks();
});

it.each([{ fromCache: true }, { hasPendingWrites: true }])('refuses to confirm a practice inventory with %o', async (metadata) => {
    vi.mocked(getDocs).mockResolvedValueOnce({ docs: [], metadata } as never);
    await expect(getCurrentPracticeSessions('team-1')).rejects.toThrow(/could not be verified/);
    vi.mocked(getDocs).mockResolvedValueOnce({ docs: [], metadata: {} } as never);
    await expect(getCurrentPracticeSessions('team-1')).resolves.toEqual([]);
});

describe('legacyScheduleDb tournament mapping', () => {
    it('deterministically maps one validated completed row to the exact legacy document without save side effects', () => {
        const basePayload = buildValidLegacyGamePayload({
            title: null,
            opponentTeamId: null,
            opponentTeamName: null,
            opponentTeamPhoto: null
        });
        const tournament = { ...validTournamentMetadata };
        const expectedDocument = {
            ...basePayload,
            competitionType: 'tournament',
            tournament: { ...tournament }
        };

        const firstDocument = buildSingleLegacyTournamentGameDocument([basePayload], tournament);
        const secondDocument = buildSingleLegacyTournamentGameDocument([basePayload], tournament);

        expect(firstDocument).toStrictEqual(expectedDocument);
        expect(secondDocument).toStrictEqual(expectedDocument);
        expect(secondDocument).not.toBe(firstDocument);
        expect(secondDocument.tournament).not.toBe(firstDocument.tournament);
        expect(basePayload).toStrictEqual(buildValidLegacyGamePayload({
            title: null,
            opponentTeamId: null,
            opponentTeamName: null,
            opponentTeamPhoto: null
        }));
        expect(tournament).toStrictEqual(validTournamentMetadata);
        expect(legacyAddGame).not.toHaveBeenCalled();
    });

    it('rejects unsupported tournament row counts at the adapter entry point', () => {
        const basePayload = buildValidLegacyGamePayload();

        expect(() => buildSingleLegacyTournamentGameDocument([], validTournamentMetadata))
            .toThrow('Tournament adapter only supports a single completed tournament game.');
        expect(() => buildSingleLegacyTournamentGameDocument([basePayload, buildValidLegacyGamePayload({ opponent: 'Lions' })], validTournamentMetadata))
            .toThrow('Tournament adapter only supports a single completed tournament game.');
    });

    it('wraps legacy tournament metadata without mutating the base payload', () => {
        const basePayload = buildValidLegacyGamePayload({
            opponent: 'Lions',
            competitionType: 'league'
        });
        const tournament = {
            divisionName: '12U',
            bracketName: 'Silver',
            roundName: 'Final'
        };

        const document = buildLegacyTournamentGameDocument(basePayload, tournament);

        expect(document).toEqual(expect.objectContaining({
            type: 'game',
            opponent: 'Lions',
            competitionType: 'tournament',
            tournament
        }));
        expect(basePayload).toEqual(expect.objectContaining({
            type: 'game',
            opponent: 'Lions',
            competitionType: 'league'
        }));
    });

    it('returns an explicit error when required tournament metadata is missing', () => {
        expect(() => buildLegacyTournamentGameDocument(buildValidLegacyGamePayload(), {
            divisionName: '10U Gold',
            bracketName: '',
            roundName: 'Semifinal'
        })).toThrow(LegacyTournamentGameAdapterValidationError);
        expect(() => buildLegacyTournamentGameDocument(buildValidLegacyGamePayload(), {
            divisionName: '10U Gold',
            bracketName: '',
            roundName: 'Semifinal'
        })).toThrow('Tournament adapter requires tournament.bracketName.');
    });

    it('returns an explicit error when legacy game values are invalid', () => {
        expect(() => buildLegacyTournamentGameDocument(buildValidLegacyGamePayload({
            end: new Date('2026-06-24T18:00:00.000Z')
        }), validTournamentMetadata)).toThrow('Tournament adapter requires end to be after date.');
    });

    it('does not produce legacy tournament documents when validation fails', () => {
        expect(() => buildLegacyTournamentGameDocuments([
            buildValidLegacyGamePayload({ opponent: 'Tigers' }),
            buildValidLegacyGamePayload({ opponent: '' })
        ], validTournamentMetadata)).toThrow('Tournament adapter requires opponent.');
    });

    it('does not silently drop unsupported tournament rows from document batches', () => {
        expect(() => buildLegacyTournamentGameDocuments([
            buildValidLegacyGamePayload({ opponent: 'Tigers' }),
            null
        ], validTournamentMetadata)).toThrow('Tournament adapter requires complete tournament game payloads.');
    });
});

describe('legacyScheduleDb game persistence', () => {
    it('delegates one valid tournament document to the legacy save adapter exactly once', async () => {
        const tournamentDocument = buildSingleLegacyTournamentGameDocument([
            buildValidLegacyGamePayload()
        ], validTournamentMetadata);
        const documentBeforeCall = structuredClone(tournamentDocument);
        vi.mocked(legacyAddGame).mockResolvedValueOnce('tournament-game-1');

        await expect(addGame('team-1', tournamentDocument)).resolves.toBe('tournament-game-1');

        expect(legacyAddGame).toHaveBeenCalledTimes(1);
        expect(legacyAddGame).toHaveBeenCalledWith('team-1', documentBeforeCall);
        expect(tournamentDocument).toStrictEqual(documentBeforeCall);
    });

    it('keeps non-tournament game persistence on the same single legacy delegation', async () => {
        const leagueDocument = buildValidLegacyGamePayload({
            competitionType: 'league'
        });
        vi.mocked(legacyAddGame).mockResolvedValueOnce('league-game-1');

        await expect(addGame('team-1', leagueDocument)).resolves.toBe('league-game-1');

        expect(legacyAddGame).toHaveBeenCalledTimes(1);
        expect(legacyAddGame).toHaveBeenCalledWith('team-1', leagueDocument);
    });
});

describe('legacyScheduleDb tracker config reads', () => {
    it('forwards the schedule option limit to the legacy query boundary', async () => {
        vi.mocked(legacyGetConfigs).mockResolvedValueOnce([{ id: 'config-1', name: 'Basketball Standard' }]);

        await expect(getConfigs('team-1', { limit: 100 })).resolves.toEqual([
            { id: 'config-1', name: 'Basketball Standard' }
        ]);

        expect(legacyGetConfigs).toHaveBeenCalledWith('team-1', { limit: 100 });
    });
});

describe('legacyScheduleDb live-event reads', () => {
    it('returns the newest 20 active-game events in chronological order', async () => {
        vi.mocked(legacyGetGame).mockResolvedValueOnce({ status: 'live', liveStatus: 'live' });
        vi.mocked(collection).mockReturnValueOnce({ path: 'teams/team-1/games/game-1/liveEvents' } as never);
        vi.mocked(query).mockReturnValueOnce({} as never);
        const events = Array.from({ length: 25 }, (_, index) => ({
            id: `event-${index + 1}`,
            createdAt: index + 1
        }));
        vi.mocked(getDocs).mockResolvedValueOnce({
            docs: events
                .slice()
                .reverse()
                .slice(0, 20)
                .map((event: { id: string; createdAt: number }) => ({
                    id: event.id,
                    data: () => ({ createdAt: event.createdAt })
                }))
        } as never);

        await expect(getLiveEvents('team-1', 'game-1')).resolves.toEqual(events.slice(5));

        expect(legacyGetGame).toHaveBeenCalledWith('team-1', 'game-1');
        expect(orderBy).toHaveBeenCalledWith('createdAt', 'desc');
        expect(limit).toHaveBeenCalledWith(20);
        expect(query).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything());
        expect(getDocs).toHaveBeenCalledTimes(1);
        expect(legacyGetLiveEvents).not.toHaveBeenCalled();
    });

    it('uses the explicit active-game event maximum', async () => {
        vi.mocked(legacyGetGame).mockResolvedValueOnce({ status: 'live', liveStatus: 'live' });
        vi.mocked(collection).mockReturnValueOnce({ path: 'teams/team-1/games/game-1/liveEvents' } as never);
        vi.mocked(query).mockReturnValueOnce({} as never);
        vi.mocked(getDocs).mockResolvedValueOnce({ docs: [] } as never);

        await expect(getLiveEvents('team-1', 'game-1', { maxEvents: 20 })).resolves.toEqual([]);

        expect(limit).toHaveBeenCalledWith(20);
    });

    it('preserves earlier current-period fouls when complete history is requested', async () => {
        const events = Array.from({ length: 27 }, (_, index) => ({
            id: `event-${index + 1}`, createdAt: index + 1, period: 'Q1',
            type: 'stat', isOpponent: false, statKey: index < 7 ? 'fouls' : 'pts', value: 1
        }));
        vi.mocked(legacyGetGame).mockResolvedValue({ status: 'live' });
        vi.mocked(legacyGetLiveEvents).mockResolvedValue(events);
        vi.mocked(getDocs).mockResolvedValue({
            docs: events.slice(-20).reverse().map(({ id, ...data }) => ({ id, data: () => data }))
        } as never);

        const loaded = await getLiveEvents('team-1', 'game-1', { fullHistory: true });
        expect(loaded.filter((event: any) => event.statKey === 'fouls')).toHaveLength(7);
        expect(loaded).toEqual(events);
        expect(legacyGetLiveEvents).toHaveBeenCalledWith('team-1', 'game-1');
        expect(getDocs).not.toHaveBeenCalled();
        vi.mocked(getDocs).mockReset();
    });

    it('keeps completed-game replay reads unbounded', async () => {
        vi.mocked(legacyGetGame).mockResolvedValueOnce({ status: 'completed', liveStatus: 'completed' });
        vi.mocked(legacyGetLiveEvents).mockResolvedValueOnce(
            Array.from({ length: 27 }, (_, index) => ({ id: `event-${index + 1}` }))
        );

        await expect(getLiveEvents('team-1', 'game-1')).resolves.toHaveLength(27);

        expect(legacyGetLiveEvents).toHaveBeenCalledWith('team-1', 'game-1');
        expect(limit).not.toHaveBeenCalled();
        expect(getDocs).not.toHaveBeenCalled();
    });
});

describe('legacyScheduleDb delegated team context reads', () => {
    it('tags malformed strict envelopes without changing existing callers or SDK failures', async () => {
        const error = new Error('Delegated team context response is invalid.');
        const call = vi.fn().mockResolvedValue({ data: { item: {}, partial: true } });
        vi.mocked(httpsCallable).mockReturnValue(call as never);
        await expect(getDelegatedTeamContext('t', 'g')).resolves.toEqual({});
        await expect(getDelegatedTeamContext('t', 'g', true)).rejects.toMatchObject({ code: 'invalid-context' });
        call.mockResolvedValueOnce({ data: { item: [] } }).mockRejectedValueOnce(error);
        await expect(getDelegatedTeamContext('t', 'g')).rejects.toMatchObject({ code: 'invalid-context' });
        await expect(getDelegatedTeamContext('t', 'g', true)).rejects.toBe(error);
    });

    it('loads the bounded callable projection without invoking the canonical legacy team reader', async () => {
        const callable = vi.fn().mockResolvedValue({
            data: {
                item: {
                    id: 'team-1',
                    name: 'Falcons',
                    delegatedAccess: { scorekeeping: true }
                }
            }
        });
        vi.mocked(httpsCallable).mockReturnValue(callable as never);

        await expect(getDelegatedTeamContext('team-1', 'game-1')).resolves.toEqual({
            id: 'team-1',
            name: 'Falcons',
            delegatedAccess: { scorekeeping: true }
        });

        expect(httpsCallable).toHaveBeenCalledWith({ name: 'functions' }, 'getDelegatedTeamContext');
        expect(callable).toHaveBeenCalledWith({ teamId: 'team-1', gameId: 'game-1' });
        expect(legacyGetTeam).not.toHaveBeenCalled();
        expect(getDoc).not.toHaveBeenCalled();
    });

    it('fails closed on a malformed delegated projection without falling back to a canonical read', async () => {
        vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockResolvedValue({ data: {} }) as never);

        await expect(getDelegatedTeamContext('team-1', 'game-1'))
            .rejects.toThrow('Delegated team context response is invalid.');
        expect(legacyGetTeam).not.toHaveBeenCalled();
        expect(getDoc).not.toHaveBeenCalled();
    });
});

describe('legacyScheduleDb staff team reads', () => {
    it('uses the authenticated managed-team callable without browser Firestore queries', async () => {
        const callable = vi.fn().mockResolvedValue({
            data: { items: [{ id: 'team-owner', name: 'Owner', ownerId: 'user-1', active: true }] }
        });
        vi.mocked(httpsCallable).mockReturnValue(callable as never);

        await expect(getStaffTeams({ userId: 'user-1', email: 'staff@example.com', coachTeamIds: [] })).resolves.toEqual({
            teams: [{ id: 'team-owner', name: 'Owner', ownerId: 'user-1', active: true }],
            isPartial: false
        });

        expect(httpsCallable).toHaveBeenCalledWith({ name: 'functions' }, 'listManagedTeams');
        expect(callable).toHaveBeenCalledWith({});
        expect(getDocs).not.toHaveBeenCalled();
        expect(getDoc).not.toHaveBeenCalled();
    });

    it('rejects malformed managed-team responses instead of treating them as complete', async () => {
        vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockResolvedValue({ data: {} }) as never);

        await expect(getStaffTeams({ userId: 'user-1' })).rejects.toThrow('Managed teams response is invalid.');
    });

    it('preserves successful callable results while reporting partial managed-team discovery', async () => {
        vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockResolvedValue({
            data: {
                items: [{ id: 'team-owner', name: 'Owner', ownerId: 'user-1', active: true }],
                isPartial: true
            }
        }) as never);

        await expect(getStaffTeams({ userId: 'user-1' })).resolves.toEqual({
            teams: [{ id: 'team-owner', name: 'Owner', ownerId: 'user-1', active: true }],
            isPartial: true
        });
    });

    it('propagates callable failures so native callers can use the REST fallback', async () => {
        vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockRejectedValue(new Error('callable unavailable')) as never);

        await expect(getStaffTeams({ userId: 'user-1' })).rejects.toThrow('callable unavailable');
    });
});

describe('legacyScheduleDb official team reads', () => {
    it('returns a complete, validated, deduplicated team-id projection', async () => {
        const callable = vi.fn().mockResolvedValue({
            data: { teamIds: ['team-b', 'team-a', 'team-a'], isPartial: false }
        });
        vi.mocked(httpsCallable).mockReturnValue(callable as never);

        await expect(getOfficialLinkedTeamIds()).resolves.toEqual({
            teamIds: ['team-a', 'team-b'],
            isPartial: false
        });
        expect(httpsCallable).toHaveBeenCalledWith({ name: 'functions' }, 'listOfficialLinkedTeamIds');
        expect(callable).toHaveBeenCalledWith({});
    });

    it.each([
        { teamIds: [], isPartial: true },
        { teamIds: ['bad/team'], isPartial: false },
        { teamIds: null, isPartial: false }
    ])('rejects incomplete or malformed official projections: %j', async (data) => {
        vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockResolvedValue({ data }) as never);
        await expect(getOfficialLinkedTeamIds()).rejects.toThrow('Official team discovery response is invalid.');
    });
});


it.each([
    ['game', deleteGame, legacyDeleteGame],
    ['practice', deleteEvent, legacyDeleteEvent],
    ['series', deleteSeries, legacyDeleteSeries]
] as const)('uses the corresponding legacy %s delete and propagates source errors', async (_label, remove, legacyRemove) => {
    vi.mocked(legacyRemove).mockRejectedValueOnce(new Error('Permission denied'));
    await expect(remove('team-1', 'event-1')).rejects.toThrow('Permission denied');
    expect(legacyRemove).toHaveBeenCalledExactlyOnceWith('team-1', 'event-1');
});

vi.mock('@legacy/parent-packet-completion.js', () => ({
    validPacketId: vi.fn(), getConfirmedPacketProfile: vi.fn(), getParentPracticePacketCompletion: vi.fn()
}));

it('keeps exact packet helpers separate from staff listing', async () => {
    const adapter = await import('./legacyScheduleDb');
    const packet = await import('@legacy/parent-packet-completion.js');
    const db = await import('@legacy/db.js');
    expect(adapter.validPacketId).toBe(packet.validPacketId);
    expect(adapter.getConfirmedPacketProfile).toBe(packet.getConfirmedPacketProfile);
    expect(adapter.getParentPracticePacketCompletion).toBe(packet.getParentPracticePacketCompletion);
    await adapter.getParentPracticePacketCompletion('t', 's', 'u', 'c');
    expect(db.getPracticePacketCompletions).not.toHaveBeenCalled();
    await adapter.getPracticePacketCompletions('t', 's');
    expect(db.getPracticePacketCompletions).toHaveBeenCalledWith('t', 's');
});


describe('shipped schedule inventory adapter', () => {
    const path = 'teams/fixture-team', collectionPath = path + '/statTrackerConfigs';
    const clean = { fromCache: false, hasPendingWrites: false };
    const snapshot = (path: string) => ({
        metadata: clean, ref: { firestore: db, path, id: path.slice(path.lastIndexOf('/') + 1) },
        id: path.slice(path.lastIndexOf('/') + 1), exists: () => true, data: () => ({ name: 'Fixture' })
    });
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(doc).mockReturnValue('exact reference');
        vi.mocked(query).mockReturnValue('exact query');
        vi.mocked(collection).mockReturnValue('exact collection');
        vi.mocked(orderBy).mockImplementation((field: string, direction: string) => ({ field, direction }));
        vi.mocked(limit).mockImplementation((limit: number) => ({ limit }));
    });

    it('selects the exact server doc, ID query and capped prefix count', async () => {
        const item = snapshot(collectionPath + '/0');
        server.getDoc.mockResolvedValue(snapshot(path));
        server.getDocs.mockResolvedValue({ metadata: clean, docs: [item], size: 1, empty: false });
        server.count.mockResolvedValue({ data: () => ({ count: 99 }) });
        await waitForTrackerWrites();
        await expect(readTrackerDocument(path)).resolves.toMatchObject({ path, id: 'fixture-team' });
        await expect(readTrackerRows(collectionPath, 100)).resolves.toEqual([
            { path: item.ref.path, id: '0', data: { name: 'Fixture' } }
        ]);
        await expect(countTrackerRows(collectionPath, 100, '0')).resolves.toBe(99);
        expect(server.flush).toHaveBeenCalledExactlyOnceWith(db);
        expect(doc).toHaveBeenCalledExactlyOnceWith(db, path);
        expect(server.getDoc).toHaveBeenCalledExactlyOnceWith('exact reference');
        expect(collection).toHaveBeenNthCalledWith(1, db, collectionPath);
        expect(query).toHaveBeenNthCalledWith(1, 'exact collection', { field: '__id__', direction: 'asc' }, { limit: 100 });
        expect(query).toHaveBeenNthCalledWith(2, 'exact collection', { field: '__id__', direction: 'asc' }, { before: '0' }, { limit: 100 });
        expect(server.count).toHaveBeenCalledExactlyOnceWith('exact query');
    });

    it.each([
        {}, { fromCache: true, hasPendingWrites: false }, { fromCache: false, hasPendingWrites: true },
        { fromCache: 0, hasPendingWrites: false }
    ])('rejects unverified metadata at each SDK snapshot layer (%j)', async metadata => {
        const item = snapshot(collectionPath + '/0');
        server.getDoc.mockResolvedValue({ ...snapshot(path), metadata });
        await expect(readTrackerDocument(path)).rejects.toThrow('Unverified tracker document');
        server.getDocs.mockResolvedValueOnce({ docs: [item], size: 1, empty: false, metadata });
        await expect(readTrackerRows(collectionPath, 100)).rejects.toThrow('Unverified tracker query');
        server.getDocs.mockResolvedValueOnce({ docs: [{ ...item, metadata }], size: 1, empty: false, metadata: clean });
        await expect(readTrackerRows(collectionPath, 100)).rejects.toThrow('Unverified tracker document');
    });

    it('rejects missing, mismatched and incoherent server snapshots', async () => {
        server.getDoc.mockResolvedValueOnce({ ...snapshot(path), exists: () => false });
        server.getDoc.mockResolvedValueOnce(snapshot('teams/different'));
        await expect(readTrackerDocument(path)).rejects.toThrow('Unverified tracker document');
        await expect(readTrackerDocument(path)).rejects.toThrow('Unverified tracker document');
        server.getDocs.mockResolvedValueOnce({ metadata: clean, docs: [], size: 1, empty: true });
        await expect(readTrackerRows(collectionPath, 100)).rejects.toThrow('Unverified tracker query');
        server.getDocs.mockResolvedValueOnce({ metadata: clean, docs: [snapshot('teams/different/statTrackerConfigs/0')], size: 1, empty: false });
        await expect(readTrackerRows(collectionPath, 100)).rejects.toThrow('Unverified tracker document');
    });
});
