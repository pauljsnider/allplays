import { createRequire } from 'node:module';
import { getTeamScorePair } from '../../js/season-record.js';
import { createOverlayState } from '../../js/live-game-overlay-model.js';
const { serializePublicGame } = createRequire(import.meta.url)('../../functions/public-team-api-core.cjs');
import { beforeEach, describe, expect, it, vi } from 'vitest';

const firebaseMocks = vi.hoisted(() => ({
  auth: { currentUser: null },
  collection: vi.fn((_database, path) => ({ path })),
  doc: vi.fn((_database, path, id) => ({ path: `${path}/${id}` })),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  listManagedTeams: vi.fn(),
  listPublicTeams: vi.fn(),
  getPublicTeamProfile: vi.fn(),
  getDelegatedTeamContext: vi.fn(),
  getPublicTeamGamesProjection: vi.fn(),
  getPublicTeamCalendarProjection: vi.fn(),
  getPublicGameProjection: vi.fn(),
  query: vi.fn((collectionRef, ...constraints) => ({ collectionRef, constraints })),
  where: vi.fn((field, op, value) => ({ field, op, value })),
  onSnapshot: vi.fn()
}));

vi.mock('../../js/firebase.js?v=4433197', () => ({
  db: {},
  auth: firebaseMocks.auth,
  storage: {},
  collection: firebaseMocks.collection,
  getDocs: firebaseMocks.getDocs,
  getDoc: firebaseMocks.getDoc,
  doc: firebaseMocks.doc,
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  setDoc: vi.fn(),
  query: firebaseMocks.query,
  where: firebaseMocks.where,
  orderBy: vi.fn((field, direction) => ({ orderBy: field, direction })),
  Timestamp: { now: vi.fn(), fromDate: vi.fn((date) => ({ date })) },
  increment: vi.fn(),
  arrayUnion: vi.fn(),
  arrayRemove: vi.fn(),
  deleteField: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
  getCountFromServer: vi.fn(),
  onSnapshot: firebaseMocks.onSnapshot,
  serverTimestamp: vi.fn(),
  collectionGroup: vi.fn(),
  documentId: vi.fn(),
  writeBatch: vi.fn(),
  runTransaction: vi.fn(),
  functions: {},
  httpsCallable: vi.fn((_functions, name) => {
    if (name === 'listPublicTeams') return firebaseMocks.listPublicTeams;
    if (name === 'listManagedTeams') return firebaseMocks.listManagedTeams;
    if (name === 'getPublicTeamProfile') return firebaseMocks.getPublicTeamProfile;
    if (name === 'getDelegatedTeamContext') return firebaseMocks.getDelegatedTeamContext;
    if (name === 'getPublicTeamGamesProjection') return firebaseMocks.getPublicTeamGamesProjection;
    if (name === 'getPublicTeamCalendarProjection') return firebaseMocks.getPublicTeamCalendarProjection;
    if (name === 'getPublicGameProjection') return firebaseMocks.getPublicGameProjection;
    throw new Error(`Unexpected callable: ${name}`);
  }),
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
  deleteObject: vi.fn()
}));


vi.mock('../../js/firebase-images.js?v=18', () => ({
  imageStorage: {},
  ensureImageAuth: vi.fn(),
  requireImageAuth: vi.fn()
}));

function createTeamDoc(id, data) {
  return {
    id,
    data: () => data
  };
}

function createSharedGameDoc(id, data) {
  return {
    ...createTeamDoc(id, data),
    ref: { path: `leagues/league-1/sharedGames/${id}` }
  };
}

function getWhereConstraint(queryValue) {
  return queryValue.constraints.find((constraint) => constraint?.field);
}

const {
  getPublicTeamCalendarEvents,
  getGame,
  getGames,
  getOfficiatingGames,
  subscribeGame,
  getTeam,
  getGameDayTeamContext,
  getTeams,
  getUserTeamsWithAccess
} = await import('../../js/db.js?v=4433221');

describe('team access query resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    firebaseMocks.auth.currentUser = {
      uid: 'owner-1',
      email: 'coach@example.com',
      getIdToken: vi.fn().mockResolvedValue('fake-id-token')
    };
    firebaseMocks.auth.app = { options: { projectId: 'game-flow-c6311' } };
    firebaseMocks.listPublicTeams.mockResolvedValue({
      data: { items: [], nextCursor: null }
    });
    firebaseMocks.listManagedTeams.mockResolvedValue({ data: { items: [], isPartial: false } });
  });

  it('keeps public and owned teams when the optional admin-email query is denied', async () => {
    const ownedTeam = createTeamDoc('owned-1', { name: 'Vipers', ownerId: 'owner-1' });
    const permissionError = Object.assign(new Error('Missing or insufficient permissions.'), {
      code: 'permission-denied'
    });
    firebaseMocks.listPublicTeams.mockResolvedValue({
      data: {
        items: [{ id: 'public-1', name: 'Falcons', isPublic: true }],
        nextCursor: null
      }
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint.field === 'ownerId') return { docs: [ownedTeam] };
      if (constraint.field === 'adminEmails') throw permissionError;
      throw new Error(`Unexpected query: ${constraint.field}`);
    });

    await expect(getTeams()).resolves.toEqual([
      { id: 'public-1', name: 'Falcons', isPublic: true },
      { id: 'owned-1', name: 'Vipers', ownerId: 'owner-1' }
    ]);
    expect(warnSpy).toHaveBeenCalledWith(
      'Unable to load teams granted through admin email; continuing with public and owned teams.',
      permissionError
    );
    expect(firebaseMocks.listPublicTeams).toHaveBeenCalled();
  });

  it('loads legacy and canonical managed teams through the server-filtered callable', async () => {
    firebaseMocks.listManagedTeams.mockResolvedValue({
      data: {
        items: [
          { id: 'email-1', name: 'Vipers', ownerEmail: 'coach@example.com' },
          { id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }
        ],
        isPartial: false
      }
    });

    await expect(getUserTeamsWithAccess('owner-1', 'coach@example.com')).resolves.toEqual([
      { id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' },
      { id: 'email-1', name: 'Vipers', ownerEmail: 'coach@example.com' }
    ]);
    expect(firebaseMocks.listManagedTeams).toHaveBeenCalledWith({});
    expect(firebaseMocks.getDocs).not.toHaveBeenCalled();
  });

  it('lets a slow managed-team discovery run to completion when no timeout is requested', async () => {
    let resolveCallable;
    firebaseMocks.listManagedTeams.mockReturnValue(new Promise((resolve) => {
      resolveCallable = resolve;
    }));

    const resultPromise = getUserTeamsWithAccess('owner-1', 'coach@example.com');
    resolveCallable({ data: { items: [{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }], isPartial: false } });

    await expect(resultPromise).resolves.toEqual([{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }]);
  });

  it('bounds managed-team discovery to an explicit timeoutMs instead of hanging indefinitely', async () => {
    vi.useFakeTimers();
    try {
      firebaseMocks.listManagedTeams.mockReturnValue(new Promise(() => {})); // never resolves
      const resultPromise = getUserTeamsWithAccess('owner-1', 'coach@example.com', { timeoutMs: 10000 });
      const assertion = expect(resultPromise).rejects.toThrow('Managed team discovery timed out.');
      await vi.advanceTimersByTimeAsync(10000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves from the authenticated REST hedge when the SDK callable is still cold at the 2s mark', async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    try {
      firebaseMocks.listManagedTeams.mockReturnValue(new Promise(() => {})); // never resolves in this test
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          result: {
            items: [{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }],
            isPartial: false
          }
        })
      });

      const resultPromise = getUserTeamsWithAccess('owner-1', 'coach@example.com');
      await vi.advanceTimersByTimeAsync(2000);
      await expect(resultPromise).resolves.toEqual([{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }]);

      expect(globalThis.fetch).toHaveBeenCalledWith(
        'https://us-central1-game-flow-c6311.cloudfunctions.net/listManagedTeams',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ Authorization: 'Bearer fake-id-token' })
        })
      );
    } finally {
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });

  it('keeps racing when the REST hedge is partial and the SDK callable later returns a complete result', async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    try {
      let resolveCallable;
      firebaseMocks.listManagedTeams.mockReturnValue(new Promise((resolve) => {
        resolveCallable = resolve;
      }));
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          result: {
            items: [{ id: 'partial-1', name: 'Incomplete team' }],
            isPartial: true
          }
        })
      });

      const resultPromise = getUserTeamsWithAccess('owner-1', 'coach@example.com');
      await vi.advanceTimersByTimeAsync(2000);
      resolveCallable({
        data: {
          items: [{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }],
          isPartial: false
        }
      });

      await expect(resultPromise).resolves.toEqual([
        { id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });

  it('never fires the REST hedge when the SDK callable answers before the delay elapses', async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn();
      firebaseMocks.listManagedTeams.mockResolvedValue({
        data: { items: [{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }], isPartial: false }
      });

      const resultPromise = getUserTeamsWithAccess('owner-1', 'coach@example.com');
      await vi.advanceTimersByTimeAsync(0);
      await expect(resultPromise).resolves.toEqual([{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }]);

      await vi.advanceTimersByTimeAsync(5000);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });

  it('rejects partial managed-team discovery instead of returning an authoritative incomplete array', async () => {
    firebaseMocks.listManagedTeams.mockResolvedValue({
      data: {
        items: [{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }],
        isPartial: true
      }
    });

    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    try {
      // Both discovery paths must be deterministic. Otherwise this test calls
      // the real REST endpoint after the hedge delay and can time out in CI.
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ result: {
          items: [{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }],
          isPartial: true
        } })
      });
      const result = expect(getUserTeamsWithAccess('owner-1', 'coach@example.com')).rejects.toMatchObject({
        code: 'managed-team-discovery-partial',
        partialTeams: [{ id: 'owned-1', name: 'Falcons', ownerId: 'owner-1' }]
      });
      await vi.advanceTimersByTimeAsync(2000);
      await result;
    } finally {
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });

  it('recognizes namespaced permission errors when loading a public team projection', async () => {
    firebaseMocks.getDoc.mockRejectedValue(Object.assign(new Error('denied'), {
      code: 'firestore/permission-denied'
    }));
    firebaseMocks.getPublicTeamProfile.mockResolvedValue({
      data: {
        item: {
          id: 'public-1',
          name: 'Falcons',
          isPublic: true,
          active: true
        }
      }
    });

    await expect(getTeam('public-1')).resolves.toEqual({
      id: 'public-1',
      name: 'Falcons',
      isPublic: true,
      active: true
    });
    expect(firebaseMocks.getPublicTeamProfile).toHaveBeenCalledWith({ teamId: 'public-1' });
  });

  it('loads delegated Game Day context without attempting a canonical team document read', async () => {
    firebaseMocks.getDelegatedTeamContext.mockResolvedValue({
      data: {
        item: {
          id: 'private-1',
          name: 'Falcons',
          active: true,
          delegatedAccess: { scorekeeping: true }
        }
      }
    });

    await expect(getGameDayTeamContext('private-1', 'game-1')).resolves.toEqual({
      id: 'private-1',
      name: 'Falcons',
      active: true,
      delegatedAccess: { scorekeeping: true }
    });
    expect(firebaseMocks.getDelegatedTeamContext).toHaveBeenCalledWith({
      teamId: 'private-1',
      gameId: 'game-1'
    });
    expect(firebaseMocks.getDoc).not.toHaveBeenCalled();
    expect(firebaseMocks.getPublicTeamProfile).not.toHaveBeenCalled();
  });

  it('propagates delegated projection failures without falling back to a canonical read', async () => {
    firebaseMocks.getDelegatedTeamContext.mockRejectedValue(Object.assign(new Error('offline'), {
      code: 'functions/unavailable'
    }));

    await expect(getGameDayTeamContext('private-1', 'game-1')).rejects.toMatchObject({
      code: 'functions/unavailable'
    });
    expect(firebaseMocks.getDoc).not.toHaveBeenCalled();
    expect(firebaseMocks.getPublicTeamProfile).not.toHaveBeenCalled();
  });
});

describe('game access query resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    firebaseMocks.auth.currentUser = {
      uid: 'official-1',
      email: 'official@example.com'
    };
  });

  it('preserves ordinary local game reads when one shared-game query is incomplete', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint?.field === 'homeTeamId') throw new Error('Shared home query unavailable.');
      if (constraint?.field === 'awayTeamId') return { docs: [], metadata: { fromCache: true } };
      return {
        docs: [createTeamDoc('local-game', { opponent: 'Falcons', date: new Date('2026-08-01T18:00:00Z') })],
        metadata: { fromCache: true }
      };
    });

    await expect(getGames('team-1')).resolves.toEqual([
      expect.objectContaining({ id: 'local-game', opponent: 'Falcons' })
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('rejects a completeness-required read when the local game snapshot is cached and empty', async () => {
    firebaseMocks.getDocs.mockResolvedValue({ docs: [], metadata: { fromCache: true } });

    await expect(getGames('team-1', { requireCompleteSharedGames: true })).rejects.toMatchObject({
      code: 'allplays/game-inventory-cache-only',
      message: 'Game inventory was loaded only from the local cache.'
    });
    expect(firebaseMocks.getDocs).toHaveBeenCalledTimes(1);
  });

  it('rejects cached nonempty local games before a later server read expands the inventory', async () => {
    let localReadCount = 0;
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint?.field === 'homeTeamId' || constraint?.field === 'awayTeamId') {
        return { docs: [], metadata: { fromCache: false } };
      }
      localReadCount += 1;
      if (localReadCount === 1) {
        return {
          docs: [createTeamDoc('cached-game', { opponent: 'Falcons', date: new Date('2026-08-01T18:00:00Z') })],
          metadata: { fromCache: true }
        };
      }
      return {
        docs: [
          createTeamDoc('cached-game', { opponent: 'Falcons', date: new Date('2026-08-01T18:00:00Z') }),
          createTeamDoc('server-game', { opponent: 'Owls', date: new Date('2026-08-02T18:00:00Z') })
        ],
        metadata: { fromCache: false }
      };
    });

    await expect(getGames('team-1', { requireCompleteSharedGames: true })).rejects.toMatchObject({
      code: 'allplays/game-inventory-cache-only'
    });
    await expect(getGames('team-1', { requireCompleteSharedGames: true })).resolves.toEqual([
      expect.objectContaining({ id: 'cached-game' }),
      expect.objectContaining({ id: 'server-game' })
    ]);
  });

  it('rejects a completeness-required read when an empty shared-game snapshot is cached', async () => {
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint?.field === 'homeTeamId') return { docs: [], metadata: { fromCache: true } };
      return { docs: [], metadata: { fromCache: false } };
    });

    await expect(getGames('team-1', { requireCompleteSharedGames: true })).rejects.toMatchObject({
      code: 'allplays/game-inventory-cache-only'
    });
  });

  it('rejects cached nonempty shared games before a later server read expands the inventory', async () => {
    let homeSharedReadCount = 0;
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint?.field === 'homeTeamId') {
        homeSharedReadCount += 1;
        const sharedGames = [
          createSharedGameDoc('shared-1', {
            homeTeamId: 'team-1',
            awayTeamId: 'team-2',
            awayTeamName: 'Falcons',
            date: new Date('2026-08-02T18:00:00Z')
          })
        ];
        if (homeSharedReadCount > 1) {
          sharedGames.push(createSharedGameDoc('shared-2', {
            homeTeamId: 'team-1',
            awayTeamId: 'team-3',
            awayTeamName: 'Owls',
            date: new Date('2026-08-03T18:00:00Z')
          }));
        }
        return {
          docs: sharedGames,
          metadata: { fromCache: homeSharedReadCount === 1 }
        };
      }
      if (constraint?.field === 'awayTeamId') return { docs: [], metadata: { fromCache: false } };
      return { docs: [], metadata: { fromCache: false } };
    });

    await expect(getGames('team-1', { requireCompleteSharedGames: true })).rejects.toMatchObject({
      code: 'allplays/game-inventory-cache-only'
    });
    await expect(getGames('team-1', { requireCompleteSharedGames: true })).resolves.toEqual([
      expect.objectContaining({ sharedGameId: 'shared-1', opponent: 'Falcons' }),
      expect.objectContaining({ sharedGameId: 'shared-2', opponent: 'Owls' })
    ]);
  });

  it('fails a completeness-required game read when any shared-game query is incomplete', async () => {
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint?.field === 'homeTeamId') throw new Error('Shared home query unavailable.');
      if (constraint?.field === 'awayTeamId') return { docs: [] };
      return { docs: [createTeamDoc('local-game', { opponent: 'Falcons', date: new Date('2026-08-01T18:00:00Z') })] };
    });

    await expect(getGames('team-1', { requireCompleteSharedGames: true })).rejects.toThrow(
      'Shared home query unavailable.'
    );
  });

  it('falls back to a sanitized public schedule projection when canonical reads are denied', async () => {
    firebaseMocks.getDocs.mockRejectedValue(Object.assign(new Error('denied'), {
      code: 'firestore/permission-denied'
    }));
    firebaseMocks.getPublicTeamGamesProjection.mockResolvedValue({
      data: {
        games: [{
          id: 'game-1',
          startsAt: '2026-08-01T18:00:00.000Z',
          opponent: 'Falcons',
          location: 'Public Field',
          isHome: true,
          teamScore: 3,
          opponentScore: 2,
          status: 'completed',
          sourceStatus: 'completed',
          liveStatus: 'scheduled',
          summary: 'Final',
          tournament: { divisionName: '10U Gold', poolName: 'Pool A' },
          opponentStats: { opponent1: { name: 'Opponent One', points: 2 } },
          statSheetPhotoUrl: 'https://images.example.test/stat-sheet.png'
        }]
      }
    });

    const result = await getGames('team-1', {
      startDate: new Date('2026-08-01T00:00:00.000Z'),
      endDate: new Date('2026-08-02T00:00:00.000Z')
    });

    expect(firebaseMocks.getPublicTeamGamesProjection).toHaveBeenCalledWith({
      teamId: 'team-1',
      from: '2026-08-01',
      to: '2026-08-02',
      limit: 500
    });
    expect(result).toEqual([
      expect.objectContaining({
        id: 'game-1',
        teamId: 'team-1',
        opponent: 'Falcons',
        homeScore: 3,
        awayScore: 2,
        tournament: { divisionName: '10U Gold', poolName: 'Pool A' },
        opponentStats: { opponent1: { name: 'Opponent One', points: 2 } },
        statSheetPhotoUrl: 'https://images.example.test/stat-sheet.png',
        status: 'completed',
        liveStatus: 'scheduled',
        isPublicProjection: true
      })
    ]);
    expect(result[0]).not.toHaveProperty('assignments');
    expect(result[0]).not.toHaveProperty('gamePlan');
    expect(result[0]).not.toHaveProperty('notes');
  });

  it('preserves ordered public lifecycle fields instead of reconstructing contradictions', async () => {
    firebaseMocks.getDocs.mockRejectedValue(Object.assign(new Error('denied'), {
      code: 'firestore/permission-denied'
    }));
    firebaseMocks.getPublicTeamGamesProjection.mockResolvedValue({
      data: {
        games: [
          { id: 'statsheet', startsAt: '2026-08-01T18:00:00.000Z', status: 'completed', sourceStatus: 'completed', liveStatus: 'scheduled' },
          { id: 'reverse', startsAt: '2026-08-01T19:00:00.000Z', status: 'completed', sourceStatus: 'scheduled', liveStatus: 'completed' },
          { id: 'active', startsAt: '2026-08-01T20:00:00.000Z', status: 'live', sourceStatus: 'scheduled', liveStatus: 'live' },
          { id: 'legacy', startsAt: '2026-08-01T21:00:00.000Z', status: 'completed' }
        ]
      }
    });

    const result = await getGames('team-1');
    expect(result.map(({ id, status, liveStatus }) => ({ id, status, liveStatus }))).toEqual([
      { id: 'statsheet', status: 'completed', liveStatus: 'scheduled' },
      { id: 'reverse', status: 'scheduled', liveStatus: 'completed' },
      { id: 'active', status: 'scheduled', liveStatus: 'live' },
      { id: 'legacy', status: 'completed', liveStatus: 'completed' }
    ]);
  });

  it('maps a public calendar projection without exposing its source URL', async () => {
    firebaseMocks.getPublicTeamCalendarProjection.mockResolvedValue({
      data: {
        events: [{
          id: 'opaque-event',
          type: 'practice',
          startsAt: '2026-08-01T18:00:00.000Z',
          endsAt: '2026-08-01T20:00:00.000Z',
          title: 'Workout',
          location: 'Public Field',
          status: 'scheduled'
        }]
      }
    });

    const result = await getPublicTeamCalendarEvents('team-1', {
      startDate: new Date('2026-08-01T00:00:00.000Z'),
      endDate: new Date('2026-08-02T00:00:00.000Z')
    });

    expect(firebaseMocks.getPublicTeamCalendarProjection).toHaveBeenCalledWith({
      teamId: 'team-1',
      from: '2026-08-01',
      to: '2026-08-02',
      limit: 500
    });
    expect(result).toEqual([expect.objectContaining({
      id: 'opaque-event',
      uid: 'opaque-event',
      type: 'practice',
      summary: 'Workout',
      location: 'Public Field',
      status: 'SCHEDULED',
      isPublicProjection: true
    })]);
    expect(result[0]).not.toHaveProperty('sourceUrl');
  });

  it('follows projection cursors so schedules and calendars retain entries beyond 500', async () => {
    const games = Array.from({ length: 500 }, (_, index) => ({
      id: `game-${index}`,
      startsAt: `2026-08-${String((index % 28) + 1).padStart(2, '0')}T18:00:00.000Z`,
      opponent: 'Falcons'
    }));
    const events = Array.from({ length: 500 }, (_, index) => ({
      id: `event-${index}`,
      type: 'practice',
      startsAt: `2026-08-${String((index % 28) + 1).padStart(2, '0')}T18:00:00.000Z`,
      title: 'Practice'
    }));
    firebaseMocks.getDocs.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    firebaseMocks.getPublicTeamGamesProjection
      .mockResolvedValueOnce({ data: { games, range: { truncated: true }, nextCursor: 'games-page-2' } })
      .mockResolvedValueOnce({ data: { games: [{ id: 'game-500', startsAt: '2026-09-01T18:00:00.000Z', opponent: 'Rockets' }], range: { truncated: false } } });
    firebaseMocks.getPublicTeamCalendarProjection
      .mockResolvedValueOnce({ data: { events, range: { truncated: true }, nextCursor: 'calendar-page-2' } })
      .mockResolvedValueOnce({ data: { events: [{ id: 'event-500', type: 'practice', startsAt: '2026-09-01T18:00:00.000Z', title: 'Practice' }], range: { truncated: false } } });

    const [projectedGames, projectedEvents] = await Promise.all([
      getGames('team-1'),
      getPublicTeamCalendarEvents('team-1')
    ]);

    expect(projectedGames).toHaveLength(501);
    expect(projectedGames.at(-1)).toEqual(expect.objectContaining({ id: 'game-500', opponent: 'Rockets' }));
    expect(projectedEvents).toHaveLength(501);
    expect(projectedEvents.at(-1)).toEqual(expect.objectContaining({ id: 'event-500', summary: 'Practice' }));
    expect(firebaseMocks.getPublicTeamGamesProjection.mock.calls[1][0]).toEqual(expect.objectContaining({ cursor: 'games-page-2' }));
    expect(firebaseMocks.getPublicTeamCalendarProjection.mock.calls[1][0]).toEqual(expect.objectContaining({ cursor: 'calendar-page-2' }));
  });

  it.each([true, false, undefined])('preserves the public replay marker %s without inventing a legacy marker', async (marker) => {
    firebaseMocks.getDoc.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item: {
      id: 'game-2', status: 'completed', videoUrl: null,
      ...(typeof marker === 'boolean' ? { hasRecordedReplay: marker } : {})
    } } });
    const projected = await getGame('team-1', 'game-2');
    if (typeof marker === 'boolean') expect(projected.hasRecordedReplay).toBe(marker);
    else expect(projected).not.toHaveProperty('hasRecordedReplay');
  });

  it('falls back to a sanitized public game detail when canonical get is denied', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const checkpointHash = `sha256:${'a'.repeat(64)}`;
    const configHash = `sha256:${'b'.repeat(64)}`;
    const projectionHash = `sha256:${'c'.repeat(64)}`;
    firebaseMocks.getDoc.mockRejectedValue(Object.assign(new Error('denied'), {
      code: 'permission-denied'
    }));
    firebaseMocks.getPublicGameProjection.mockResolvedValue({
      data: {
        item: {
          id: 'game-2',
          startsAt: '2026-08-02T18:00:00.000Z',
          opponent: 'Rockets',
          location: 'Diamond 1',
          isHome: false,
          teamScore: 4,
          opponentScore: 5,
          status: 'completed',
          trackingEngine: 'diamond-v2',
          statTrackerConfigId: 'baseball-public',
          diamondProjectionStatus: 'current',
          diamondProjectionComplete: true,
          diamondScorebookInstanceId: instanceId,
          diamondProjectionRevision: 12,
          diamondProjectionCheckpointHash: checkpointHash,
          diamondStatConfigSnapshotHash: configHash,
          diamondProjectionHash: projectionHash,
          opponentStats: {},
          diamondPublicTeamStats: {
            trackingEngine: 'diamond-v2',
            projectionSchemaVersion: 1,
            sourceRevision: 12,
            checkpointHash,
            coverage: { batting: 'complete' },
            publicStatIds: ['r'],
            side: 'home',
            complete: true,
            stats: { r: 4 },
            observedStats: {},
            statCoverage: { r: 'complete' },
            teamId: 'team-1',
            diamondGameId: 'game-2',
            instanceId,
            diamondScorebookInstanceId: instanceId,
            projectionGeneration: instanceId,
            statConfigSnapshotHash: configHash,
            projectionHash
          },
          liveResetAt: '2026-08-02T18:15:00.000Z',
          liveResetEventId: 'reset-public-2',
          isPublicProjection: false,
          privateNotes: 'must not survive the mapper'
        }
      }
    });

    const projected = await getGame('team-1', 'game-2');
    expect(projected).toEqual(expect.objectContaining({
      id: 'game-2',
      teamId: 'team-1',
      homeScore: 5,
      awayScore: 4,
      trackingEngine: 'diamond-v2',
      statTrackerConfigId: 'baseball-public',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondScorebookInstanceId: instanceId,
      diamondProjectionRevision: 12,
      diamondProjectionCheckpointHash: checkpointHash,
      diamondStatConfigSnapshotHash: configHash,
      diamondProjectionHash: projectionHash,
      diamondPublicTeamStats: expect.objectContaining({
        teamId: 'team-1',
        diamondGameId: 'game-2',
        stats: { r: 4 }
      }),
      liveResetAt: new Date('2026-08-02T18:15:00.000Z'),
      liveResetEventId: 'reset-public-2',
      isPublicProjection: true
    }));
    expect(projected).not.toHaveProperty('privateNotes');
    expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledWith({
      teamId: 'team-1',
      gameId: 'game-2'
    });
  });

  it('preserves only a complete public Diamond head and canonical shared-source binding', async () => {
    const gameId = `shared_${encodeURIComponent('organizations/org-1/sharedGames/shared-1')}`;
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const completeItem = {
      id: gameId,
      startsAt: '2026-08-02T18:00:00.000Z',
      opponent: 'Rockets',
      status: 'completed',
      trackingEngine: 'diamond-v2',
      isSharedGame: true,
      statTrackerConfigId: 'baseball-public',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondScorebookInstanceId: instanceId,
      diamondProjectionRevision: 12,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      diamondStatConfigSnapshotHash: `sha256:${'b'.repeat(64)}`,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      diamondSourceTeamId: 'team-1',
      diamondSourceGameId: 'source.game:1',
      opponentStats: {
        'opponent-1': {
          name: 'Opponent One',
          number: '9',
          playerId: 'opponent-1',
          h: 2,
          privateNotes: 'must not survive',
          diamondCoverage: { batting: 'complete', pitching: 'not_collected' },
          diamondSourceRevision: 12
        }
      },
      diamondPublicTeamStats: {
        trackingEngine: 'diamond-v2',
        projectionSchemaVersion: 1,
        sourceRevision: 12,
        checkpointHash: `sha256:${'a'.repeat(64)}`,
        coverage: { batting: 'complete' },
        publicStatIds: ['r'],
        side: 'home',
        complete: true,
        stats: { r: 4 },
        observedStats: {},
        statCoverage: { r: 'complete' },
        teamId: 'team-1',
        diamondGameId: 'source.game:1',
        instanceId,
        diamondScorebookInstanceId: instanceId,
        projectionGeneration: instanceId,
        statConfigSnapshotHash: `sha256:${'b'.repeat(64)}`,
        projectionHash: `sha256:${'c'.repeat(64)}`
      }
    };
    firebaseMocks.getDoc.mockRejectedValue(Object.assign(new Error('denied'), {
      code: 'permission-denied'
    }));
    firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item: completeItem } });

    await expect(getGame('team-1', gameId)).resolves.toEqual(expect.objectContaining({
      id: gameId,
      isPublicProjection: true,
      isSharedGame: true,
      diamondScorebookInstanceId: instanceId,
      diamondProjectionRevision: 12,
      diamondSourceTeamId: 'team-1',
      diamondSourceGameId: 'source.game:1',
      opponentStats: {
        'opponent-1': {
          name: 'Opponent One',
          number: '9',
          playerId: 'opponent-1',
          h: 2,
          diamondCoverage: { batting: 'complete', pitching: 'not_collected' },
          diamondSourceRevision: 12
        }
      },
      diamondPublicTeamStats: expect.objectContaining({
        teamId: 'team-1',
        diamondGameId: 'source.game:1',
        stats: { r: 4 }
      })
    }));

    const malformedItem = { ...completeItem };
    delete malformedItem.diamondProjectionHash;
    firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item: malformedItem } });
    const malformed = await getGame('team-1', gameId);
    expect(malformed.trackingEngine).toBe('diamond-v2');
    [
      'statTrackerConfigId',
      'diamondProjectionStatus',
      'diamondProjectionComplete',
      'diamondScorebookInstanceId',
      'diamondProjectionRevision',
      'diamondProjectionCheckpointHash',
      'diamondStatConfigSnapshotHash',
      'diamondProjectionHash',
      'diamondSourceTeamId',
      'diamondSourceGameId',
      'diamondPublicTeamStats'
    ].forEach((key) => expect(malformed).not.toHaveProperty(key));

    const malformedEnvelopes = [
      ['wrong nested team', {
        diamondPublicTeamStats: { ...completeItem.diamondPublicTeamStats, teamId: 'team-2' }
      }],
      ['wrong nested game', {
        diamondPublicTeamStats: { ...completeItem.diamondPublicTeamStats, diamondGameId: 'other-game' }
      }],
      ['wrong nested head', {
        diamondPublicTeamStats: {
          ...completeItem.diamondPublicTeamStats,
          projectionHash: `sha256:${'d'.repeat(64)}`
        }
      }],
      ['nested private field', {
        diamondPublicTeamStats: {
          ...completeItem.diamondPublicTeamStats,
          privateNotes: 'must not survive'
        }
      }],
      ['stale opponent evidence', {
        opponentStats: {
          ...completeItem.opponentStats,
          'opponent-1': {
            ...completeItem.opponentStats['opponent-1'],
            diamondSourceRevision: 11
          }
        }
      }],
      ['missing opponent evidence', { opponentStats: undefined }],
      ['null opponent evidence', { opponentStats: null }],
      ['string revision', { diamondProjectionRevision: '12' }],
      ['uppercase instance', {
        diamondScorebookInstanceId: '00000000-0000-4000-8000-00000000000A'
      }],
      ['padded status', { diamondProjectionStatus: ' current' }]
    ];
    for (const [label, mutation] of malformedEnvelopes) {
      firebaseMocks.getPublicGameProjection.mockResolvedValue({
        data: { item: { ...completeItem, ...mutation } }
      });
      const malformedEnvelope = await getGame('team-1', gameId);
      [
        'statTrackerConfigId',
        'diamondProjectionStatus',
        'diamondProjectionComplete',
        'diamondScorebookInstanceId',
        'diamondProjectionRevision',
        'diamondProjectionCheckpointHash',
        'diamondStatConfigSnapshotHash',
        'diamondProjectionHash',
        'diamondSourceTeamId',
        'diamondSourceGameId',
        'diamondPublicTeamStats'
      ].forEach((key) => expect(malformedEnvelope, label).not.toHaveProperty(key));
      expect(malformedEnvelope.opponentStats, label).toEqual({});
    }

    const longSharedPath = `organizations/${'o'.repeat(128)}/sharedGames/${'g'.repeat(128)}`;
    const longGameId = `shared_${encodeURIComponent(longSharedPath)}`;
    const longSourceGameId = 's'.repeat(128);
    firebaseMocks.getPublicGameProjection.mockResolvedValue({
      data: {
        item: {
          ...completeItem,
          id: longGameId,
          diamondSourceGameId: longSourceGameId,
          diamondPublicTeamStats: {
            ...completeItem.diamondPublicTeamStats,
            diamondGameId: longSourceGameId
          }
        }
      }
    });
    await expect(getGame('team-1', longGameId)).resolves.toEqual(expect.objectContaining({
      id: longGameId,
      diamondSourceGameId: longSourceGameId,
      diamondProjectionComplete: true
    }));

    firebaseMocks.getPublicGameProjection.mockResolvedValue({
      data: { item: { ...completeItem, id: 'shared_wrong' } }
    });
    await expect(getGame('team-1', gameId)).rejects.toMatchObject({
      code: 'public-game-projection-mismatch'
    });
  });

  it('hydrates direct public source-owned shared Diamond report reads without changing default private reads', async () => {
    const sharedPath = 'organizations/org-1/sharedGames/shared-1';
    const gameId = `shared_${encodeURIComponent(sharedPath)}`;
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const checkpointHash = `sha256:${'a'.repeat(64)}`;
    const configHash = `sha256:${'b'.repeat(64)}`;
    const projectionHash = `sha256:${'c'.repeat(64)}`;
    const directData = {
      type: 'game',
      date: '2026-08-02T18:00:00.000Z',
      visibility: 'public',
      homeTeamId: 'team-1',
      awayTeamId: 'team-2',
      trackingEngine: 'diamond-v2',
      diamondSourceTeamId: 'team-1',
      diamondSourceGameId: 'source.game:1'
    };
    const projectedItem = {
      id: gameId,
      startsAt: '2026-08-02T18:00:00.000Z',
      opponent: 'Rockets',
      status: 'completed',
      trackingEngine: 'diamond-v2',
      isSharedGame: true,
      statTrackerConfigId: 'baseball-public',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondScorebookInstanceId: instanceId,
      diamondProjectionRevision: 12,
      diamondProjectionCheckpointHash: checkpointHash,
      diamondStatConfigSnapshotHash: configHash,
      diamondProjectionHash: projectionHash,
      diamondSourceTeamId: 'team-1',
      diamondSourceGameId: 'source.game:1',
      opponentStats: {},
      diamondPublicTeamStats: {
        trackingEngine: 'diamond-v2',
        projectionSchemaVersion: 1,
        sourceRevision: 12,
        checkpointHash,
        coverage: { batting: 'complete' },
        publicStatIds: ['r'],
        side: 'home',
        complete: true,
        stats: { r: 4 },
        observedStats: {},
        statCoverage: { r: 'complete' },
        teamId: 'team-1',
        diamondGameId: 'source.game:1',
        instanceId,
        diamondScorebookInstanceId: instanceId,
        projectionGeneration: instanceId,
        statConfigSnapshotHash: configHash,
        projectionHash
      }
    };

    for (const accessRole of ['manager', 'parent']) {
      firebaseMocks.auth.currentUser = { uid: `${accessRole}-1`, email: `${accessRole}@example.com` };
      firebaseMocks.getDoc.mockResolvedValue({
        id: 'shared-1',
        exists: () => true,
        data: () => ({ ...directData, accessRole })
      });
      firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item: projectedItem } });

      const projected = await getGame('team-1', gameId, { exactPublicDiamondReport: true });
      expect(projected, accessRole).toEqual(expect.objectContaining({
        id: gameId,
        isPublicProjection: true,
        diamondProjectionComplete: true,
        diamondSourceTeamId: 'team-1',
        diamondSourceGameId: 'source.game:1'
      }));
    }
    expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledTimes(2);

    firebaseMocks.getPublicGameProjection.mockClear();
    firebaseMocks.getDoc.mockResolvedValue({
      id: 'shared-1',
      exists: () => true,
      data: () => {
        const unmarkedPublicTeamGame = { ...directData };
        delete unmarkedPublicTeamGame.visibility;
        return unmarkedPublicTeamGame;
      }
    });
    firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item: projectedItem } });
    await expect(getGame('team-1', gameId, { exactPublicDiamondReport: true })).resolves.toEqual(
      expect.objectContaining({ isPublicProjection: true, diamondProjectionComplete: true })
    );
    expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledTimes(1);

    firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item: null } });
    await expect(getGame('team-1', gameId, { exactPublicDiamondReport: true })).resolves.toEqual(
      expect.objectContaining({ isPublicProjection: false, trackingEngine: 'diamond-v2' })
    );

    firebaseMocks.getPublicGameProjection.mockClear();
    firebaseMocks.getDoc.mockResolvedValue({
      id: 'shared-1',
      exists: () => true,
      data: () => ({ ...directData, visibility: 'private' })
    });
    const privateGame = await getGame('team-1', gameId, { exactPublicDiamondReport: true });
    expect(privateGame).toEqual(expect.objectContaining({
      isPublicProjection: false,
      visibility: 'private'
    }));
    expect(firebaseMocks.getPublicGameProjection).not.toHaveBeenCalled();

    firebaseMocks.getDoc.mockResolvedValue({
      id: 'shared-1',
      exists: () => true,
      data: () => ({ ...directData, diamondSourceTeamId: 'team-2' })
    });
    const foreignGame = await getGame('team-1', gameId, { exactPublicDiamondReport: true });
    expect(foreignGame).toEqual(expect.objectContaining({
      isPublicProjection: false,
      diamondSourceTeamId: 'team-2'
    }));
    expect(firebaseMocks.getPublicGameProjection).not.toHaveBeenCalled();
  });

  it('does not trust a stored public-projection marker on a canonical game read', async () => {
    firebaseMocks.getDoc.mockResolvedValue({
      id: 'game-2',
      exists: () => true,
      data: () => ({
        opponent: 'Rockets',
        videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
        isPublicProjection: true
      })
    });

    await expect(getGame('team-1', 'game-2')).resolves.toEqual(expect.objectContaining({
      id: 'game-2',
      opponent: 'Rockets',
      videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
      isPublicProjection: false
    }));
    expect(firebaseMocks.getPublicGameProjection).not.toHaveBeenCalled();
  });

  it('does not trust a stored public-projection marker in the shared-game fallback', async () => {
    const gameId = `shared_${encodeURIComponent('leagues/league-1/sharedGames/shared-1')}`;
    firebaseMocks.getDoc.mockResolvedValue({
      id: 'shared-1',
      exists: () => true,
      data: () => ({
        homeTeamId: 'team-other-home',
        awayTeamId: 'team-other-away',
        sourceNote: 'preserved fallback field',
        isPublicProjection: true
      })
    });

    await expect(getGame('team-1', gameId)).resolves.toEqual(expect.objectContaining({
      id: gameId,
      sharedGameId: 'shared-1',
      isSharedGame: true,
      sourceNote: 'preserved fallback field',
      isPublicProjection: false
    }));
  });

  it('does not trust a stored public-projection marker on canonical subscription updates', () => {
    const callback = vi.fn();
    const onError = vi.fn();
    const detach = vi.fn();
    firebaseMocks.onSnapshot.mockImplementationOnce((_ref, onNext) => {
      onNext({
        id: 'game-2',
        exists: () => true,
        data: () => ({
          opponent: 'Rockets',
          liveStatus: 'live',
          isPublicProjection: true
        })
      });
      return detach;
    });

    const unsubscribe = subscribeGame('team-1', 'game-2', callback, onError);
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({
      id: 'game-2',
      opponent: 'Rockets',
      liveStatus: 'live',
      isPublicProjection: false
    }));
    expect(onError).not.toHaveBeenCalled();

    unsubscribe();
    expect(detach).toHaveBeenCalledOnce();
  });

  it('does not trust a stored public-projection marker on shared-game subscription updates', () => {
    const gameId = `shared_${encodeURIComponent('leagues/league-1/sharedGames/shared-1')}`;
    const callback = vi.fn();
    const detach = vi.fn();
    firebaseMocks.onSnapshot.mockImplementationOnce((_ref, onNext) => {
      onNext({
        id: 'shared-1',
        exists: () => true,
        data: () => ({
          homeTeamId: 'team-1',
          awayTeamId: 'team-2',
          awayTeamName: 'Falcons',
          sourceNote: 'preserved projection field',
          isPublicProjection: true
        })
      });
      return detach;
    });

    const unsubscribe = subscribeGame('team-1', gameId, callback, vi.fn());
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({
      sharedGameId: 'shared-1',
      opponent: 'Falcons',
      sourceNote: 'preserved projection field',
      isPublicProjection: false
    }));

    unsubscribe();
    expect(detach).toHaveBeenCalledOnce();
  });

  it('polls the public projection without opening a forbidden canonical listener', async () => {
    const callback = vi.fn();
    const onError = vi.fn();
    firebaseMocks.getPublicGameProjection.mockResolvedValue({
      data: {
        item: {
          id: 'game-2',
          startsAt: '2026-08-02T18:00:00.000Z',
          opponent: 'Rockets',
          status: 'live'
        }
      }
    });

    const unsubscribe = subscribeGame(
      'team-1',
      'game-2',
      callback,
      onError,
      { publicProjection: true }
    );
    try {
      await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(expect.objectContaining({
        id: 'game-2',
        teamId: 'team-1',
        isPublicProjection: true
      })));
      expect(firebaseMocks.onSnapshot).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it('does not publish a late projection after the viewer unsubscribes', async () => {
    let resolveProjection;
    const projectionResponse = new Promise((resolve) => {
      resolveProjection = resolve;
    });
    const callback = vi.fn();
    firebaseMocks.getPublicGameProjection.mockReturnValue(projectionResponse);

    const unsubscribe = subscribeGame(
      'team-1',
      'game-2',
      callback,
      vi.fn(),
      { publicProjection: true }
    );
    unsubscribe();
    resolveProjection({
      data: {
        item: {
          id: 'game-2',
          startsAt: '2026-08-02T18:00:00.000Z',
          opponent: 'Rockets',
          status: 'live'
        }
      }
    });
    await projectionResponse;
    await Promise.resolve();

    expect(callback).not.toHaveBeenCalled();
    expect(firebaseMocks.onSnapshot).not.toHaveBeenCalled();
  });

  it('ignores an older public projection that resolves after a newer poll', async () => {
    vi.useFakeTimers();
    let resolveFirstProjection;
    let resolveSecondProjection;
    const firstProjection = new Promise((resolve) => {
      resolveFirstProjection = resolve;
    });
    const secondProjection = new Promise((resolve) => {
      resolveSecondProjection = resolve;
    });
    const callback = vi.fn();
    const onError = vi.fn();
    firebaseMocks.getPublicGameProjection
      .mockReturnValueOnce(firstProjection)
      .mockReturnValueOnce(secondProjection);

    const unsubscribe = subscribeGame(
      'team-1',
      'game-2',
      callback,
      onError,
      { publicProjection: true }
    );
    try {
      expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledTimes(2);

      resolveSecondProjection({
        data: {
          item: {
            id: 'game-2',
            startsAt: '2026-08-02T18:00:00.000Z',
            opponent: 'Rockets',
            status: 'live',
            liveResetEventId: 'reset-newer'
          }
        }
      });
      await secondProjection;
      await vi.advanceTimersByTimeAsync(0);
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({
        liveResetEventId: 'reset-newer'
      }));

      resolveFirstProjection({
        data: {
          item: {
            id: 'game-2',
            startsAt: '2026-08-02T18:00:00.000Z',
            opponent: 'Rockets',
            status: 'live',
            liveResetEventId: 'reset-older'
          }
        }
      });
      await firstProjection;
      await vi.advanceTimersByTimeAsync(0);
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({
        liveResetEventId: 'reset-newer'
      }));
      expect(onError).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  it('ignores an older public projection error after a newer poll succeeds', async () => {
    vi.useFakeTimers();
    let rejectFirstProjection;
    let resolveSecondProjection;
    const firstProjection = new Promise((_resolve, reject) => {
      rejectFirstProjection = reject;
    });
    const secondProjection = new Promise((resolve) => {
      resolveSecondProjection = resolve;
    });
    const callback = vi.fn();
    const onError = vi.fn();
    firebaseMocks.getPublicGameProjection
      .mockReturnValueOnce(firstProjection)
      .mockReturnValueOnce(secondProjection);

    const unsubscribe = subscribeGame(
      'team-1',
      'game-2',
      callback,
      onError,
      { publicProjection: true }
    );
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledTimes(2);

      resolveSecondProjection({
        data: {
          item: {
            id: 'game-2',
            startsAt: '2026-08-02T18:00:00.000Z',
            opponent: 'Rockets',
            status: 'live',
            liveResetEventId: 'reset-newer'
          }
        }
      });
      await secondProjection;
      await vi.advanceTimersByTimeAsync(0);
      expect(callback).toHaveBeenCalledTimes(1);

      rejectFirstProjection(Object.assign(new Error('stale projection failed'), {
        code: 'unavailable'
      }));
      await expect(firstProjection).rejects.toThrow('stale projection failed');
      await vi.advanceTimersByTimeAsync(0);
      expect(callback).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  it('uses a bounded nine-year public fallback for legacy unbounded schedule reads', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-30T12:00:00.000Z'));
    try {
      firebaseMocks.getDocs.mockRejectedValue(Object.assign(new Error('denied'), {
        code: 'permission-denied'
      }));
      firebaseMocks.getPublicTeamGamesProjection.mockResolvedValue({
        data: { games: [] }
      });

      await expect(getGames('team-1')).resolves.toEqual([]);
      expect(firebaseMocks.getPublicTeamGamesProjection).toHaveBeenCalledWith({
        teamId: 'team-1',
        from: '2019-07-30',
        to: '2028-07-30',
        limit: 500
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains tournament group filtering when the public projection fallback is used', async () => {
    firebaseMocks.getDocs.mockRejectedValue(Object.assign(new Error('denied'), {
      code: 'permission-denied'
    }));
    firebaseMocks.getPublicTeamGamesProjection.mockResolvedValue({
      data: {
        games: [
          {
            id: 'pool-a',
            startsAt: '2026-08-02T18:00:00.000Z',
            opponent: 'Falcons',
            competitionType: 'tournament',
            tournament: { divisionName: '10U Gold', poolName: 'Pool A' }
          },
          {
            id: 'pool-b',
            startsAt: '2026-08-03T18:00:00.000Z',
            opponent: 'Rockets',
            competitionType: 'tournament',
            tournament: { divisionName: '10U Gold', poolName: 'Pool B' }
          }
        ]
      }
    });

    const result = await getGames('team-1', {
      tournamentGroup: { divisionName: '10U Gold', poolName: 'Pool A' }
    });

    expect(result.map((game) => game.id)).toEqual(['pool-a']);
  });

  it('loads only games explicitly assigned to the signed-in official', async () => {
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint.field === 'officiatingAuthorizedUserIds') {
        return {
          docs: [{
            id: 'uid-game',
            data: () => ({ opponent: 'Falcons', date: new Date('2026-08-03T18:00:00Z') })
          }]
        };
      }
      if (constraint.field === 'officiatingAuthorizedEmails') {
        return {
          docs: [{
            id: 'email-game',
            data: () => ({ opponent: 'Rockets', date: new Date('2026-08-04T18:00:00Z') })
          }]
        };
      }
      throw new Error(`Unexpected query: ${constraint.field}`);
    });

    const result = await getOfficiatingGames('team-1');

    expect(result.map((game) => game.id)).toEqual(['uid-game', 'email-game']);
    expect(firebaseMocks.where).toHaveBeenCalledWith(
      'officiatingAuthorizedUserIds',
      'array-contains',
      'official-1'
    );
    expect(firebaseMocks.where).toHaveBeenCalledWith(
      'officiatingAuthorizedEmails',
      'array-contains',
      'official@example.com'
    );
  });

  it.each([
    'officiatingAuthorizedUserIds',
    'officiatingAuthorizedEmails'
  ])('rejects the assignment load when the %s query fails', async (failedField) => {
    const queryError = new Error(`${failedField} query failed`);
    firebaseMocks.getDocs.mockImplementation(async (queryValue) => {
      const constraint = getWhereConstraint(queryValue);
      if (constraint.field === failedField) throw queryError;
      return {
        docs: [{
          id: 'partial-game',
          data: () => ({ opponent: 'Falcons', date: new Date('2026-08-03T18:00:00Z') })
        }]
      };
    });

    await expect(getOfficiatingGames('team-1')).rejects.toBe(queryError);
  });
});

it.each([
  { homeScore: 3, awayScore: 9, scoreOrientation: 'venue', liveHasData: true },
  { homeScore: 9, awayScore: 3, liveHasData: true },
  { homeScore: 9, awayScore: 3, scoreOrientation: 'team-opponent' },
  { homeScore: 9, awayScore: 3, sharedScheduleSourceTeamId: 'source' }
])('keeps away scores aligned through server projection, anonymous mapper and overlay: %j', async (scores) => {
  firebaseMocks.getDoc.mockRejectedValue(Object.assign(new Error('denied'), { code: 'firestore/permission-denied' }));
  const item = serializePublicGame({ id: 'badge-game', date: new Date('2026-10-31T12:00:00Z'), isHome: false, ...scores, opponent: 'Bears' });
  firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item } });
  const mapped = await getGame('team-1', 'badge-game');
  expect(mapped).toMatchObject({ homeScore: 3, awayScore: 9, scoreOrientation: 'venue', opponentStats: {} });
  expect(getTeamScorePair(mapped)).toEqual({ teamScore: 9, opponentScore: 3 });
  const overlay = createOverlayState({ team: { name: 'Tigers' }, game: mapped });
  expect(overlay).toMatchObject({ homeName: 'Bears', awayName: 'Tigers', homeScore: 3, awayScore: 9 });
});

describe('preferPublicProjection fast path for anonymous public pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls getPublicTeamProfile directly without a Firestore getDoc round-trip', async () => {
    firebaseMocks.getPublicTeamProfile.mockResolvedValue({
      data: { item: { id: 'public-1', name: 'Tigers', active: true } }
    });

    const team = await getTeam('public-1', { preferPublicProjection: true });

    expect(team).toEqual({ id: 'public-1', name: 'Tigers', active: true });
    expect(firebaseMocks.getDoc).not.toHaveBeenCalled();
    expect(firebaseMocks.getPublicTeamProfile).toHaveBeenCalledWith({ teamId: 'public-1' });
  });

  it('returns null from getTeam(preferPublicProjection) on functions/not-found', async () => {
    firebaseMocks.getPublicTeamProfile.mockRejectedValue(
      Object.assign(new Error('not found'), { code: 'functions/not-found' })
    );

    const team = await getTeam('missing-team', { preferPublicProjection: true });

    expect(team).toBeNull();
    expect(firebaseMocks.getDoc).not.toHaveBeenCalled();
  });

  it('calls getPublicTeamGamesProjection directly without a Firestore getDocs round-trip', async () => {
    firebaseMocks.getPublicTeamGamesProjection.mockResolvedValue({
      data: {
        games: [{ id: 'g1', opponent: 'Rams', startsAt: '2026-10-12T18:00:00.000Z', status: 'completed' }],
        nextCursor: null
      }
    });

    const games = await getGames('public-1', { preferPublicProjection: true });

    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({ id: 'g1', opponent: 'Rams', status: 'completed' });
    expect(firebaseMocks.getDocs).not.toHaveBeenCalled();
    expect(firebaseMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(1);
  });

  it('calls getPublicGameProjection directly without a Firestore getDoc round-trip', async () => {
    const item = serializePublicGame({
      id: 'badge-game',
      date: new Date('2026-10-31T12:00:00Z'),
      isHome: true,
      homeScore: 4,
      awayScore: 2,
      opponent: 'Bears'
    });
    firebaseMocks.getPublicGameProjection.mockResolvedValue({ data: { item } });

    const game = await getGame('team-1', 'badge-game', { preferPublicProjection: true });

    expect(game).toMatchObject({ id: 'badge-game', opponent: 'Bears', homeScore: 4, awayScore: 2 });
    expect(firebaseMocks.getDoc).not.toHaveBeenCalled();
    expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledWith({
      teamId: 'team-1',
      gameId: 'badge-game'
    });
  });

  it('falls back to Firestore on callable transport errors without double-invoking the callable on permission-denied', async () => {
    const transportError = Object.assign(new Error('internal'), { code: 'functions/internal' });
    firebaseMocks.getPublicTeamProfile.mockRejectedValue(transportError);
    firebaseMocks.getDoc.mockResolvedValue({
      exists: () => true,
      id: 'public-1',
      data: () => ({ name: 'Fallback Tigers', active: true })
    });

    const team = await getTeam('public-1', { preferPublicProjection: true });
    expect(team).toEqual({ id: 'public-1', name: 'Fallback Tigers', active: true });
    expect(firebaseMocks.getPublicTeamProfile).toHaveBeenCalledTimes(1);
    expect(firebaseMocks.getDoc).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    firebaseMocks.getPublicGameProjection.mockRejectedValue(transportError);
    firebaseMocks.getDoc.mockRejectedValue(Object.assign(new Error('denied'), { code: 'firestore/permission-denied' }));

    await expect(getGame('team-1', 'g1', { preferPublicProjection: true })).rejects.toBe(transportError);
    expect(firebaseMocks.getPublicGameProjection).toHaveBeenCalledTimes(1);
    expect(firebaseMocks.getDoc).toHaveBeenCalledTimes(1);
  });

  it('does not fall back to Firestore when the preferred callable rejects with a non-transport error', async () => {
    const rateLimitError = Object.assign(new Error('rate limited'), { code: 'functions/resource-exhausted' });
    firebaseMocks.getPublicTeamGamesProjection.mockRejectedValue(rateLimitError);

    await expect(getGames('public-1', { preferPublicProjection: true })).rejects.toBe(rateLimitError);
    expect(firebaseMocks.getDocs).not.toHaveBeenCalled();
  });
});


