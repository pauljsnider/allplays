// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicTeamDetail } from './PublicTeamDetail';

const publicTeamMocks = vi.hoisted(() => ({
  getPublicTeamDetail: vi.fn(),
  getPublicTeamRecentResults: vi.fn(),
  getPublicTeamStandings: vi.fn()
}));
vi.mock('../lib/publicTeamsService', () => publicTeamMocks);
vi.mock('lucide-react', () => {
  const Icon = () => null;
  return { Loader2: Icon, MapPin: Icon, Shield: Icon, ShieldCheck: Icon, Users: Icon };
});

afterEach(() => cleanup());

describe('PublicTeamDetail', () => {
  beforeEach(() => {
    publicTeamMocks.getPublicTeamDetail.mockReset();
    publicTeamMocks.getPublicTeamRecentResults.mockReset();
    publicTeamMocks.getPublicTeamStandings.mockReset();
    publicTeamMocks.getPublicTeamRecentResults.mockResolvedValue([]);
    publicTeamMocks.getPublicTeamStandings.mockResolvedValue(null);
  });

  it('keeps the team logo and title when the separate banner fails to load', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1', name: 'Austin Bats', photoUrl: 'https://example.test/logo.png', bannerUrl: 'https://example.test/group.jpg'
    });
    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    const banner = await screen.findByRole('img', { name: 'Austin Bats team banner' });
    expect(banner).toHaveAttribute('src', 'https://example.test/group.jpg');
    fireEvent.error(banner);
    expect(document.querySelectorAll('img')).toHaveLength(1);
    expect(document.querySelector('img')).toHaveAttribute('src', 'https://example.test/logo.png');
    expect(screen.getByRole('heading', { name: 'Austin Bats' })).toBeVisible();
  });

  it('keeps the public profile usable while standings are loading', async () => {
    const profile = {
      id: 'team-1', name: 'Austin Bats', sport: 'Baseball', description: null, photoUrl: null,
      city: 'Austin', state: 'TX', zip: '78701', location: 'Austin, TX'
    };
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue(profile);
    publicTeamMocks.getPublicTeamStandings.mockImplementation(() => new Promise(() => {}));

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    expect(screen.getByText('Loading standings')).toBeTruthy();
    expect(screen.queryByAltText('Austin Bats team banner')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Recent results' })).toBeTruthy();
    expect(publicTeamMocks.getPublicTeamStandings).toHaveBeenCalledWith('team-1', { team: profile });
  });

  it('renders an allow-listed public team profile without private collections', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1',
      name: 'Austin Bats',
      sport: 'Baseball',
      description: 'Community baseball team.',
      photoUrl: null,
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      location: 'Austin, TX'
    });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    expect(screen.getByText('Public-safe profile')).toBeTruthy();
    expect(screen.getByText('Community baseball team.')).toBeTruthy();
    expect(publicTeamMocks.getPublicTeamDetail).toHaveBeenCalledWith('team-1');
    expect(screen.getByRole('link', { name: 'Back to team search' }).getAttribute('href')).toBe('/teams/browse');
    expect(screen.getByRole('link', { name: 'Enter a join code' }).getAttribute('href')).toBe('/accept-invite');
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/auth');
  });

  it('renders recent public results with opponent, date, score, and team-perspective result', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1',
      name: 'Austin Bats',
      sport: 'Baseball',
      description: null,
      photoUrl: null,
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      location: 'Austin, TX'
    });
    publicTeamMocks.getPublicTeamRecentResults.mockResolvedValue([
      { id: 'game-1', date: new Date('2026-08-06T18:00:00.000Z'), opponent: 'Northside Owls', teamScore: 4, opponentScore: 1, result: 'win' },
      { id: 'game-2', date: new Date('2026-08-02T18:00:00.000Z'), opponent: 'Metro Foxes', teamScore: 2, opponentScore: 2, result: 'draw' }
    ]);

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Recent results' })).toBeTruthy();
    expect(await screen.findByText('Northside Owls')).toBeTruthy();
    expect(screen.getByText('Thu, Aug 6')).toBeTruthy();
    expect(screen.getByLabelText('Final score: Austin Bats 4, Northside Owls 1')).toBeTruthy();
    expect(screen.getByText('Win')).toBeTruthy();
    expect(screen.getByText('Draw')).toBeTruthy();
    expect(publicTeamMocks.getPublicTeamRecentResults).toHaveBeenCalledWith('team-1');
  });

  it('renders populated standings rows and highlights the current team', async () => {
    const standingsRows = [
      { rank: 1, team: 'Austin Bats', w: 8, l: 1, t: 0, points: 16 },
      { rank: 2, team: 'Northside Owls', w: 7, l: 2, t: 0, points: 14 }
    ];
    const profile = {
      id: 'team-1', name: 'Austin Bats', sport: 'Baseball', description: null, photoUrl: null,
      city: 'Austin', state: 'TX', zip: '78701', location: 'Austin, TX',
      standingsConfig: { enabled: true, rankingMode: 'points', points: null, maxGoalDiff: null, tiebreakers: [], twoTeamTiebreakers: [], multiTeamTiebreakers: [] }
    };
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue(profile);
    publicTeamMocks.getPublicTeamStandings.mockResolvedValue({ label: 'Points table', rows: standingsRows, currentRow: standingsRows[0] });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Standings' })).toBeTruthy();
    expect(screen.queryByText('Loading standings')).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Rank' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Team' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Record' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'PTS' })).toBeTruthy();
    expect(screen.getByText('Northside Owls')).toBeTruthy();
    expect(screen.getByText('8-1')).toBeTruthy();
    expect(screen.getByText('16')).toBeTruthy();
    expect(screen.getAllByText('Austin Bats').find((element) => element.closest('tr')?.getAttribute('aria-current') === 'true')).toBeTruthy();
    expect(publicTeamMocks.getPublicTeamStandings).toHaveBeenCalledWith('team-1', { team: profile });
  });

  it('renders the configured win-percentage metric', async () => {
    const standingsRows = [
      { rank: 1, team: 'Austin Bats', record: '4-1', winPct: 0.8 },
      { rank: 2, team: 'Northside Owls', record: '3-2', winPct: 0.6 }
    ];
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1', name: 'Austin Bats', sport: 'Baseball', description: null, photoUrl: null,
      city: 'Austin', state: 'TX', zip: '78701', location: 'Austin, TX'
    });
    publicTeamMocks.getPublicTeamStandings.mockResolvedValue({ label: 'Win percentage', rows: standingsRows, currentRow: standingsRows[0] });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('columnheader', { name: 'PCT' })).toBeTruthy();
    expect(screen.getByText('0.800')).toBeTruthy();
    expect(screen.getByText('4-1')).toBeTruthy();
  });

  it('explains unavailable standings and links to the league when configured', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1', name: 'Austin Bats', sport: 'Baseball', description: null, photoUrl: null,
      city: 'Austin', state: 'TX', zip: '78701', location: 'Austin, TX', leagueUrl: 'https://league.example.test/standings',
      standingsConfig: { enabled: false, rankingMode: 'points', points: null, maxGoalDiff: null, tiebreakers: [], twoTeamTiebreakers: [], multiTeamTiebreakers: [] }
    });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByText('Standings are currently unavailable')).toBeTruthy();
    const leagueLink = screen.getByRole('link', { name: 'View league standings' });
    expect(leagueLink.getAttribute('href')).toBe('https://league.example.test/standings');
    expect(leagueLink.getAttribute('target')).toBe('_blank');
    expect(publicTeamMocks.getPublicTeamStandings).not.toHaveBeenCalled();
    expect(publicTeamMocks.getPublicTeamRecentResults).toHaveBeenCalledTimes(1);
    expect(publicTeamMocks.getPublicTeamRecentResults).toHaveBeenCalledWith('team-1');
  });

  it('skips standings reads when standingsConfig is null while still loading recent results', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1', name: 'Austin Bats', sport: 'Baseball', description: null, photoUrl: null,
      city: 'Austin', state: 'TX', zip: '78701', location: 'Austin, TX', leagueUrl: null,
      standingsConfig: null, standings: null
    });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByText('Standings are currently unavailable')).toBeTruthy();
    expect(await screen.findByText('No recent results')).toBeTruthy();
    expect(publicTeamMocks.getPublicTeamStandings).not.toHaveBeenCalled();
    expect(publicTeamMocks.getPublicTeamRecentResults).toHaveBeenCalledTimes(1);
  });

  it('omits the league link when standings are unavailable and no league is configured', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1', name: 'Austin Bats', sport: 'Baseball', description: null, photoUrl: null,
      city: 'Austin', state: 'TX', zip: '78701', location: 'Austin, TX', leagueUrl: null, standings: null
    });
    publicTeamMocks.getPublicTeamStandings.mockResolvedValue({ label: 'Points table', rows: [], currentRow: null });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByText('Standings are currently unavailable')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'View league standings' })).toBeNull();
  });

  it('keeps the public profile and recent results available when standings cannot load', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1', name: 'Austin Bats', sport: 'Baseball', description: 'Community baseball team.', photoUrl: null,
      city: 'Austin', state: 'TX', zip: '78701', location: 'Austin, TX'
    });
    publicTeamMocks.getPublicTeamStandings.mockRejectedValue(new Error('standings unavailable'));
    publicTeamMocks.getPublicTeamRecentResults.mockResolvedValue([
      { id: 'game-1', date: new Date('2026-08-06T18:00:00.000Z'), opponent: 'Northside Owls', teamScore: 4, opponentScore: 1, result: 'win' }
    ]);

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    expect(await screen.findByText('Northside Owls')).toBeTruthy();
    expect(screen.getByText('Standings are temporarily unavailable.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows an explicit empty state when there are no completed public results', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({ id: 'team-1', name: 'Austin Bats', sport: null, description: null, photoUrl: null, city: null, state: null, zip: null, location: null });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByText('No recent results')).toBeTruthy();
    expect(screen.getByText('Completed public games will appear here.')).toBeTruthy();
  });

  it('keeps the public profile available when recent results cannot load', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({ id: 'team-1', name: 'Austin Bats', sport: null, description: null, photoUrl: null, city: null, state: null, zip: null, location: null });
    publicTeamMocks.getPublicTeamRecentResults.mockRejectedValue(new Error('projection unavailable'));

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    expect(await screen.findByText('Recent results are temporarily unavailable.')).toBeTruthy();
  });

  it('hides the sign-in action from authenticated visitors', async () => {
    publicTeamMocks.getPublicTeamDetail.mockResolvedValue({
      id: 'team-1',
      name: 'Austin Bats',
      sport: 'Baseball',
      description: 'Community baseball team.',
      photoUrl: null,
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      location: 'Austin, TX'
    });

    const authUser = { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: ['parent' as const] };
    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={authUser} />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
  });

  it('provides recovery actions and retries the same public team', async () => {
    publicTeamMocks.getPublicTeamDetail
      .mockRejectedValueOnce(new Error('Public team could not load.'))
      .mockResolvedValueOnce({
        id: 'team-1',
        name: 'Austin Bats',
        sport: 'Baseball',
        description: 'Community baseball team.',
        photoUrl: null,
        city: 'Austin',
        state: 'TX',
        zip: '78701',
        location: 'Austin, TX'
      });

    render(<MemoryRouter initialEntries={['/teams/team-1/public']}><Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes></MemoryRouter>);

    expect(await screen.findByText('Public team could not load.')).toBeTruthy();
    const backLink = screen.getByRole('link', { name: 'Back to team search' });
    expect(backLink.getAttribute('href')).toBe('/teams/browse');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.getByRole('status').textContent).toContain('Loading public team');
    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    await waitFor(() => expect(publicTeamMocks.getPublicTeamDetail).toHaveBeenCalledTimes(2));
    expect(publicTeamMocks.getPublicTeamDetail).toHaveBeenNthCalledWith(2, 'team-1');
    expect(screen.queryByText('Public team could not load.')).toBeNull();
  });

  it('clears the prior public team when a new route fails to load', async () => {
    publicTeamMocks.getPublicTeamDetail.mockImplementation((teamId: string) => teamId === 'team-1'
      ? Promise.resolve({
        id: 'team-1',
        name: 'Austin Bats',
        sport: 'Baseball',
        description: 'Community baseball team.',
        photoUrl: null,
        city: 'Austin',
        state: 'TX',
        zip: '78701',
        location: 'Austin, TX'
      })
      : Promise.reject(new Error('Public team not found.')));

    render(
      <MemoryRouter initialEntries={['/teams/team-1/public']}>
        <Link to="/teams/missing/public">Next team</Link>
        <Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Next team' }));
    expect(await screen.findByText('Public team not found.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Austin Bats' })).toBeNull();
    expect(publicTeamMocks.getPublicTeamStandings).not.toHaveBeenCalledWith('missing', expect.anything());
    expect(publicTeamMocks.getPublicTeamRecentResults).not.toHaveBeenCalledWith('missing');
  });

  it('discards stale standings and recent results responses when switching teams quickly', async () => {
    let resolveTeamAStandings!: (value: any) => void;
    let resolveTeamAResults!: (value: any) => void;
    const teamAProfile = {
      id: 'team-a',
      name: 'Austin Bats',
      sport: 'Baseball',
      description: 'Team A',
      photoUrl: null,
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      location: 'Austin, TX',
      leagueUrl: null,
      standingsConfig: { enabled: true, rankingMode: 'points', points: null, maxGoalDiff: null, tiebreakers: [], twoTeamTiebreakers: [], multiTeamTiebreakers: [] },
      standings: null
    };
    const teamBProfile = {
      id: 'team-b',
      name: 'Boston Sox',
      sport: 'Baseball',
      description: 'Team B',
      photoUrl: null,
      city: 'Boston',
      state: 'MA',
      zip: '02108',
      location: 'Boston, MA',
      leagueUrl: null,
      standingsConfig: { enabled: true, rankingMode: 'points', points: null, maxGoalDiff: null, tiebreakers: [], twoTeamTiebreakers: [], multiTeamTiebreakers: [] },
      standings: null
    };
    publicTeamMocks.getPublicTeamDetail.mockImplementation((id: string) =>
      Promise.resolve(id === 'team-a' ? teamAProfile : teamBProfile)
    );
    publicTeamMocks.getPublicTeamStandings.mockImplementation((id: string) => {
      if (id === 'team-a') {
        return new Promise((resolve) => {
          resolveTeamAStandings = resolve;
        });
      }
      return Promise.resolve({
        label: 'Points table',
        rows: [{ rank: 1, team: 'Boston Sox', record: '5-0', points: 15 }],
        currentRow: { rank: 1, team: 'Boston Sox', record: '5-0', points: 15 }
      });
    });
    publicTeamMocks.getPublicTeamRecentResults.mockImplementation((id: string) => {
      if (id === 'team-a') {
        return new Promise((resolve) => {
          resolveTeamAResults = resolve;
        });
      }
      return Promise.resolve([
        { id: 'game-b', date: new Date('2026-08-06T18:00:00.000Z'), opponent: 'Harbor Hawks', teamScore: 6, opponentScore: 2, result: 'win' }
      ]);
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-a/public']}>
        <Link to="/teams/team-b/public">Switch to Team B</Link>
        <Routes><Route path="/teams/:teamId/public" element={<PublicTeamDetail authUser={null} />} /></Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Austin Bats' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Switch to Team B' }));

    expect(await screen.findByRole('heading', { name: 'Boston Sox' })).toBeTruthy();
    expect(await screen.findByText('Harbor Hawks')).toBeTruthy();
    expect(screen.getByText('5-0')).toBeTruthy();

    resolveTeamAStandings({
      label: 'Points table',
      rows: [{ rank: 1, team: 'Stale Austin Row', record: '9-0', points: 27 }],
      currentRow: { rank: 1, team: 'Stale Austin Row', record: '9-0', points: 27 }
    });
    resolveTeamAResults([
      { id: 'game-a', date: new Date('2026-08-01T18:00:00.000Z'), opponent: 'Stale Owls', teamScore: 1, opponentScore: 0, result: 'win' }
    ]);

    await waitFor(() => expect(screen.getByText('Harbor Hawks')).toBeTruthy());
    expect(screen.queryByText('Stale Austin Row')).toBeNull();
    expect(screen.queryByText('Stale Owls')).toBeNull();
    expect(screen.getByText('5-0')).toBeTruthy();
  });
});
