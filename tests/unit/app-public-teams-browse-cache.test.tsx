// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  discoverPublicTeams: vi.fn(),
  getPublicTeamGamesProjection: vi.fn(),
  getPublicTeamProfile: vi.fn(),
  getPublicTeamRosterCount: vi.fn()
}));

vi.mock('../../apps/app/src/lib/adapters/legacyPublicTeamsDb', () => dbMocks);

import { clearAppDataCache } from '../../apps/app/src/lib/appDataCache';
import {
  invalidatePublicTeamsListingCache,
  PUBLIC_TEAMS_LISTING_FRESH_TTL_MS
} from '../../apps/app/src/lib/publicTeamsService';
import { PublicTeamDetail } from '../../apps/app/src/pages/PublicTeamDetail';
import { PublicTeamsBrowse } from '../../apps/app/src/pages/PublicTeamsBrowse';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderFindTeamsApp(initialEntry = '/discover', authUser: { uid: string } | null = { uid: 'parent-1' }) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <nav>
        <Link to="/discover">Discover</Link>
        <Link to="/teams/browse">Find Teams</Link>
      </nav>
      <Routes>
        <Route path="/discover" element={<div>Discover view</div>} />
        <Route path="/teams/browse" element={<PublicTeamsBrowse auth={{ user: authUser as any }} />} />
        <Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={authUser as any} />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Find Teams repeat navigation caching (end-to-end)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAppDataCache();
    dbMocks.getPublicTeamRosterCount.mockResolvedValue({ count: 14, isCapped: false });
    dbMocks.getPublicTeamGamesProjection.mockResolvedValue({ team: { id: 'team-1', name: 'Austin Bats' }, games: [] });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders cached cards immediately on warm Discover -> Find Teams repeat visits with zero extra backend requests', async () => {
    const delayedColdRequest = createDeferred<{ teams: any[]; nextCursor: string | null }>();
    dbMocks.discoverPublicTeams.mockReturnValueOnce(delayedColdRequest.promise);

    renderFindTeamsApp('/discover');

    // Cold visit: Discover -> Find Teams blocks on delayed backend.
    fireEvent.click(screen.getByRole('link', { name: 'Find Teams' }));
    expect(screen.getByText('Loading public teams')).toBeTruthy();
    expect(screen.queryByText('Austin Bats')).toBeNull();
    expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(1);

    await act(async () => {
      delayedColdRequest.resolve({
        teams: [{ id: 'team-1', name: 'Austin Bats', sport: 'Baseball', city: 'Austin', state: 'TX', zip: '78701' }],
        nextCursor: null
      });
    });

    expect(await screen.findByText('Austin Bats')).toBeTruthy();

    // Navigate away to Discover (unmounts PublicTeamSearch), then return to Find Teams.
    fireEvent.click(screen.getByRole('link', { name: 'Discover' }));
    expect(screen.getByText('Discover view')).toBeTruthy();
    expect(screen.queryByText('Austin Bats')).toBeNull();

    // Warm repeat visit: cards are usable immediately on render without loading state or a second backend call.
    const warmStart = performance.now();
    fireEvent.click(screen.getByRole('link', { name: 'Find Teams' }));
    expect(screen.getByText('Austin Bats')).toBeTruthy();
    const warmElapsedMs = performance.now() - warmStart;
    expect(screen.queryByText('Loading public teams')).toBeNull();
    expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(1);
    expect(warmElapsedMs).toBeLessThan(100);
  });

  it('renders stale cached cards immediately while revalidating in the background against a delayed backend', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-01T12:00:00Z'));

    dbMocks.discoverPublicTeams.mockResolvedValueOnce({
      teams: [{ id: 'team-1', name: 'Austin Bats', sport: 'Baseball', city: 'Austin', state: 'TX' }],
      nextCursor: null
    });

    renderFindTeamsApp('/teams/browse');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('Austin Bats')).toBeTruthy();
    expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(1);

    // Leave Find Teams and advance into the stale-while-revalidate window.
    fireEvent.click(screen.getByRole('link', { name: 'Discover' }));
    vi.advanceTimersByTime(PUBLIC_TEAMS_LISTING_FRESH_TTL_MS + 1000);

    const delayedRevalidation = createDeferred<{ teams: any[]; nextCursor: string | null }>();
    dbMocks.discoverPublicTeams.mockReturnValueOnce(delayedRevalidation.promise);

    // Return to Find Teams: cached card renders immediately while revalidation stays in flight.
    fireEvent.click(screen.getByRole('link', { name: 'Find Teams' }));
    expect(screen.getByText('Austin Bats')).toBeTruthy();
    expect(screen.queryByText('Loading public teams')).toBeNull();
    expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(2);

    // Resolve delayed background refresh -> cards update seamlessly.
    await act(async () => {
      delayedRevalidation.resolve({
        teams: [
          { id: 'team-1', name: 'Austin Bats', sport: 'Baseball', city: 'Austin', state: 'TX' },
          { id: 'team-2', name: 'Dallas Hawks', sport: 'Soccer', city: 'Dallas', state: 'TX' }
        ],
        nextCursor: null
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Dallas Hawks')).toBeTruthy();
  });

  it('still runs authoritative detail check on team open and renders cached list on back navigation', async () => {
    dbMocks.discoverPublicTeams.mockResolvedValueOnce({
      teams: [{ id: 'team-1', name: 'Austin Bats', sport: 'Baseball', city: 'Austin', state: 'TX' }],
      nextCursor: null
    });
    dbMocks.getPublicTeamProfile.mockResolvedValueOnce({
      id: 'team-1',
      name: 'Austin Bats',
      isPublic: false,
      active: true
    });

    renderFindTeamsApp('/teams/browse');
    const detailLink = await screen.findByRole('link', { name: 'View Austin Bats public team' });

    // Opening team detail must still verify authoritative public visibility and fail closed if private.
    fireEvent.click(detailLink);
    await waitFor(() => expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledWith('team-1'));
    expect(await screen.findByText('Public team not found.')).toBeTruthy();

    // Navigating back to Find Teams renders cached cards immediately without a blocking wait.
    fireEvent.click(screen.getByRole('link', { name: 'Back to team search' }));
    expect(screen.getByText('Austin Bats')).toBeTruthy();
    expect(screen.queryByText('Loading public teams')).toBeNull();
    expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(1);
  });

  it('refetches fresh listings after sign-out cache clear or team visibility invalidation', async () => {
    dbMocks.discoverPublicTeams
      .mockResolvedValueOnce({
        teams: [{ id: 'team-1', name: 'Austin Bats', city: 'Austin', state: 'TX' }],
        nextCursor: null
      })
      .mockResolvedValueOnce({
        teams: [{ id: 'team-2', name: 'KC Current', city: 'Kansas City', state: 'MO' }],
        nextCursor: null
      });

    renderFindTeamsApp('/teams/browse');
    expect(await screen.findByText('Austin Bats')).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Discover' }));
    invalidatePublicTeamsListingCache();

    fireEvent.click(screen.getByRole('link', { name: 'Find Teams' }));
    expect(await screen.findByText('KC Current')).toBeTruthy();
    expect(screen.queryByText('Austin Bats')).toBeNull();
    expect(dbMocks.discoverPublicTeams).toHaveBeenCalledTimes(2);
  });
});
