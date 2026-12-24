// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  discoverPublicTeams: vi.fn(),
  getPublicTeamGamesProjection: vi.fn(),
  getPublicTeamProfile: vi.fn(),
  getPublicTeamRosterCount: vi.fn()
}));

vi.mock('../lib/adapters/legacyPublicTeamsDb', () => dbMocks);
vi.mock('lucide-react', () => {
  const Icon = () => null;
  return { Loader2: Icon, MapPin: Icon, Shield: Icon, ShieldCheck: Icon, Users: Icon };
});

import { PublicTeamDetail } from './PublicTeamDetail';

afterEach(() => cleanup());

describe('PublicTeamDetail request deduplication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches the public team profile once and shares one games projection when standings are enabled', async () => {
    dbMocks.getPublicTeamProfile.mockResolvedValue({
      id: 'team-1',
      name: 'Austin Bats',
      isPublic: true,
      active: true,
      sport: 'Baseball',
      description: 'Community baseball team.',
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      standingsConfig: {
        enabled: true,
        rankingMode: 'points',
        points: { win: 3, tie: 1, loss: 0 }
      }
    });
    dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
      team: { id: 'team-1', name: 'Austin Bats' },
      games: [
        {
          id: 'game-1',
          startsAt: '2026-08-06T18:00:00.000Z',
          opponent: 'Northside Owls',
          isHome: true,
          status: 'completed',
          teamScore: 4,
          opponentScore: 1
        }
      ]
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1/public']}>
        <Routes>
          <Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    expect(await screen.findByRole('columnheader', { name: 'PTS' })).toBeTruthy();
    expect(await screen.findByTestId('public-recent-result')).toBeTruthy();
    expect(screen.getByText('Win')).toBeTruthy();

    expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledTimes(1);
    expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledWith('team-1');
    expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(1);
    expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledWith('team-1');
  });

  it('fetches the public team profile once and skips standings work when standings are disabled', async () => {
    dbMocks.getPublicTeamProfile.mockResolvedValue({
      id: 'team-2',
      name: 'Metro Foxes',
      isPublic: true,
      active: true,
      sport: 'Soccer',
      description: null,
      city: 'Dallas',
      state: 'TX',
      zip: '75201',
      standingsConfig: { enabled: false, rankingMode: 'points' }
    });
    dbMocks.getPublicTeamGamesProjection.mockResolvedValue({
      team: { id: 'team-2', name: 'Metro Foxes' },
      games: [
        {
          id: 'game-2',
          startsAt: '2026-08-05T18:00:00.000Z',
          opponent: 'River Hawks',
          isHome: true,
          status: 'completed',
          teamScore: 2,
          opponentScore: 0
        }
      ]
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-2/public']}>
        <Routes>
          <Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Metro Foxes' })).toBeTruthy();
    expect(screen.getByText('Standings are currently unavailable')).toBeTruthy();
    expect(await screen.findByText('River Hawks')).toBeTruthy();

    expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledTimes(1);
    expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(1);
  });

  it('fails closed for unavailable or private public teams without fetching games or standings', async () => {
    dbMocks.getPublicTeamProfile.mockResolvedValue({
      id: 'team-private',
      name: 'Private Club',
      isPublic: false,
      active: true,
      standingsConfig: { enabled: true, rankingMode: 'points' }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-private/public']}>
        <Routes>
          <Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Public team not found.')).toBeTruthy();
    expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledTimes(1);
    expect(dbMocks.getPublicTeamGamesProjection).not.toHaveBeenCalled();
  });

  it('discards stale responses during fast team switching and preserves graceful errors when games fail', async () => {
    let resolveTeamAProfile!: (value: unknown) => void;
    dbMocks.getPublicTeamProfile.mockImplementation((id: string) => {
      if (id === 'team-a') {
        return new Promise((resolve) => {
          resolveTeamAProfile = resolve;
        });
      }
      return Promise.resolve({
        id: 'team-b',
        name: 'Boston Sox',
        isPublic: true,
        active: true,
        sport: 'Baseball',
        standingsConfig: { enabled: true, rankingMode: 'points' }
      });
    });
    dbMocks.getPublicTeamGamesProjection.mockRejectedValue(new Error('projection offline'));

    render(
      <MemoryRouter initialEntries={['/teams/team-a/public']}>
        <Link to="/teams/team-b/public">Go to Team B</Link>
        <Routes>
          <Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('link', { name: 'Go to Team B' }));

    expect(await screen.findByRole('heading', { name: 'Boston Sox' })).toBeTruthy();
    expect(await screen.findByText('Standings are temporarily unavailable.')).toBeTruthy();
    expect(await screen.findByText('Recent results are temporarily unavailable.')).toBeTruthy();

    resolveTeamAProfile({
      id: 'team-a',
      name: 'Stale Team A',
      isPublic: true,
      active: true,
      standingsConfig: { enabled: true, rankingMode: 'points' }
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Boston Sox' })).toBeTruthy());
    expect(screen.queryByRole('heading', { name: 'Stale Team A' })).toBeNull();
    expect(dbMocks.getPublicTeamProfile).toHaveBeenCalledTimes(2);
    expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledTimes(1);
    expect(dbMocks.getPublicTeamGamesProjection).toHaveBeenCalledWith('team-b');
  });
});
