import { matchRoutes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppTrackerLaunchVerifier, type TrackerDocumentMode } from './legacyTrackerLaunch';
import { getSafeAuthNextRoute } from '../authNextRoute';

const fixture = vi.hoisted(() => ({
  sport: 'Soccer',
  uid: 'scorer',
  generation: 0,
  readGrant: vi.fn(async (teamId: string, _gameId: string) => ({
    id: teamId,
    isDelegatedTeamContext: true,
    active: true,
    archived: false,
    status: null,
    sport: fixture.sport,
    delegatedAccess: {
      scorekeeping: true,
      full: true,
      classicStatsManager: true,
      modes: { scorekeeping: 'full' }
    },
    teamPermissions: { scorekeeping: { mode: 'selected', memberIds: [fixture.uid] } }
  }))
}));

vi.mock('./legacyScheduleDb', () => ({ getDelegatedTeamContext: fixture.readGrant }));
vi.mock('@legacy/firebase.js', () => ({
  auth: {
    get currentUser() {
      return { uid: fixture.uid };
    }
  },
  db: {}
}));
vi.mock('@legacy/vendor/firebase-firestore.js', () => {
  const metadata = { fromCache: false, hasPendingWrites: false };
  return {
    Timestamp: class {},
    doc: (_db: unknown, path: string) => path,
    collection: (_db: unknown, path: string) => path,
    query: (path: string) => path,
    orderBy: (name: string) => name,
    limit: (size: number) => size,
    getDocFromServer: async (path: string) => ({
      metadata,
      ref: { path },
      id: path.split('/').pop(),
      exists: () => true,
      data: () => ({ date: Date.now(), status: 'scheduled', homeScore: 0, awayScore: 0 })
    }),
    getDocsFromServer: async () => ({ metadata, docs: [], size: 0, empty: true }),
    getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
    waitForPendingWrites: async () => {}
  };
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('app tracker launch binding', () => {
  it.each<[TrackerDocumentMode, string, string]>([
    ['basketball', 'Basketball', '/live-tracker.html'],
    ['sideline', 'Basketball', '/track-basketball.html'],
    ['simple', 'Soccer', '/track-live.html?v=2'],
    ['full', 'Soccer', '/track-live.html?v=2']
  ])('preserves the %s destination IDs through app routing and the auth next route', async (mode, sport, path) => {
    // Fix Date.now for the fixture so independently read evidence remains equal.
    const now = vi.spyOn(Date, 'now').mockReturnValue(1770000000000);
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('localStorage', { getItem: () => null });
    fixture.sport = sport;
    const teamId = 't+ &é',
      gameId = 'g &+界';
    try {
      const verify = createAppTrackerLaunchVerifier(() => fixture.generation);
      expect(fixture.readGrant).not.toHaveBeenCalled();
      const result = await verify({ teamId, gameId, mode });
      expect(result.status).toBe('verified');
      if (result.status !== 'verified') return;
      const destination = new URL(result.destination!, 'https://app.invalid');
      expect(destination.pathname + destination.search).toBe(path);
      expect(Object.fromEntries(new URLSearchParams(destination.hash.slice(1)))).toEqual({
        teamId,
        gameId,
        fromHub: '1',
        ...(mode === 'simple' ? { trackerMode: 'simple' } : {})
      });
      expect(fixture.readGrant).toHaveBeenCalledTimes(3);
      expect(fixture.readGrant).toHaveBeenLastCalledWith(teamId, gameId);
      const next = `/schedule/${encodeURIComponent(teamId)}/${encodeURIComponent(gameId)}?section=game&tracker=${mode}`;
      expect(getSafeAuthNextRoute(next)).toBe(next);
      const match = matchRoutes([{ path: '/schedule/:teamId/:eventId' }], next)?.[0];
      expect(decodeURIComponent(match?.params.teamId ?? '')).toBe(teamId);
      expect(decodeURIComponent(match?.params.eventId ?? '')).toBe(gameId);
    } finally {
      now.mockRestore();
    }
  });

  it('does not read a game whose encoded route would be dropped by auth', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    const verify = createAppTrackerLaunchVerifier(() => fixture.generation);
    expect(await verify({ teamId: '界'.repeat(110), gameId: 'game', mode: 'full' })).toEqual({
      status: 'refused',
      reason: 'ineligible'
    });
    expect(fixture.readGrant).not.toHaveBeenCalled();
  });
});
