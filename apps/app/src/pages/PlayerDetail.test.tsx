import highlightDestinations from '../../../../tests/fixtures/athlete-highlight-destinations.json';
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatShortDate, formatTimeOfDay } from '../lib/datetime';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const playerServiceMocks = vi.hoisted(() => ({
  loadParentPlayerAthleteProfile: vi.fn(),
  loadParentPlayerDetail: vi.fn(),
  loadParentPlayerStatsDetail: vi.fn(),
  loadParentPlayerVideoClips: vi.fn(),
  markParentPlayerIncentivePaid: vi.fn(),
  retireParentPlayerIncentiveRule: vi.fn(),
  saveParentAthleteProfileDraft: vi.fn(),
  savePlayerCustomRosterFieldValues: vi.fn(),
  saveStaffPlayerRosterDetails: vi.fn(),
  saveParentPlayerIncentiveCap: vi.fn(),
  saveParentPlayerIncentiveRule: vi.fn(),
  sendParentCoParentInvite: vi.fn(),
  toggleParentPlayerIncentiveRule: vi.fn(),
  updateParentPlayerEditableProfile: vi.fn(),
  normalizeAthleteProfileHighlightClipUrl: vi.fn((url: string) => String(url || '').trim())
}));

const publicActionMocks = vi.hoisted(() => ({
  sharePublicUrl: vi.fn()
}));

const profilePhotoServiceMocks = vi.hoisted(() => ({
  acquireProfilePhoto: vi.fn(),
  normalizeProfilePhoto: vi.fn(async (file: File) => file)
}));

vi.mock('../lib/playerService', () => playerServiceMocks);
vi.mock('../lib/publicActions', () => publicActionMocks);
vi.mock('../lib/profilePhotoService', () => profilePhotoServiceMocks);
vi.mock('../lib/usePremiumFeatureAccess', () => ({
  usePremiumFeatureAccess: () => ({ state: 'unlocked', reason: 'global-open' })
}));
vi.mock('../lib/parentWorkflowTiming', () => ({
  completeParentCoreWorkflowTimer: vi.fn()
}));

import { PlayerDetail } from './PlayerDetail';
import type { AuthState } from '../lib/types';

const auth: AuthState = {
  user: {
    uid: 'parent-1',
    email: 'parent@example.com',
    displayName: 'Pat Parent',
    parentOf: [
      { teamId: 'team-current', teamName: 'Current Team', playerId: 'player-current', playerName: 'Sam Player' },
      { teamId: 'team-prior', teamName: 'Prior Team', playerId: 'player-prior', playerName: 'Sam Player' }
    ]
  } as any,
  profile: null,
  loading: false,
  error: null,
  roles: ['parent'],
  isParent: true,
  isCoach: false,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn(),
  signOut: vi.fn()
};

function buildDetailData(overrides: Record<string, any> = {}) {
  return {
    child: {
      teamId: 'team-current',
      teamName: 'Current Team',
      playerId: 'player-current',
      playerName: 'Sam Player'
    },
    player: {
      id: 'player-current',
      teamId: 'team-current',
      teamName: 'Current Team',
      name: 'Sam Player',
      number: '12',
      photoUrl: ''
    },
    team: { id: 'team-current', name: 'Current Team' },
    access: {
      isLinkedParent: true,
      isTeamParent: true,
      isTeamStaff: false,
      canEditRosterDetails: false,
      canEditCustomRosterFields: false
    },
    customRosterFields: [],
    events: [],
    nextEvent: null,
    actionCounts: {
      rsvpNeeded: 0,
      packetsReady: 0,
      openAssignments: 0
    },
    statRows: [],
    statsDetail: null,
    clips: [],
    certificates: [],
    trackingSummary: [],
    privateProfile: null,
    familyContacts: [],
    incentives: {
      rules: [],
      currentRules: [],
      statOptions: [],
      maxPerGameCents: null,
      seasonGameEarnings: [],
      totalEarnedCents: 0,
      totalPaidCents: 0,
      unpaidCents: 0
    },
    athleteProfile: {
      profile: null,
      shareUrl: '',
      builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current',
      seasonOptions: [
        {
          seasonKey: 'team-current::player-current',
          teamId: 'team-current',
          teamName: 'Current Team',
          playerId: 'player-current',
          playerName: 'Sam Player'
        },
        {
          seasonKey: 'team-prior::player-prior',
          teamId: 'team-prior',
          teamName: 'Prior Team',
          playerId: 'player-prior',
          playerName: 'Sam Player'
        }
      ]
    },
    ...overrides
  };
}

function renderPlayerDetail(nextAuth = auth) {
  return render(
    <MemoryRouter initialEntries={['/players/team-current/player-current']}>
      <Routes>
        <Route path="/players/:teamId/:playerId" element={<PlayerDetail auth={nextAuth} />} />
        <Route path="/home" element={<div>Home</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function PlayerDetailWithRouteSwitcher() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate('/players/team-next/player-next')}>
        Next player route
      </button>
      <PlayerDetail auth={auth} />
    </>
  );
}

function renderPlayerDetailWithRouteSwitcher() {
  return render(
    <MemoryRouter initialEntries={['/players/team-current/player-current']}>
      <Routes>
        <Route path="/players/:teamId/:playerId" element={<PlayerDetailWithRouteSwitcher />} />
        <Route path="/home" element={<div>Home</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('PlayerDetail athlete profile season selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(buildDetailData());
    playerServiceMocks.loadParentPlayerAthleteProfile.mockResolvedValue(buildDetailData().athleteProfile);
    playerServiceMocks.loadParentPlayerStatsDetail.mockResolvedValue({
      summary: {
        gamesPlayed: 0,
        gamesWithTime: 0,
        totalTimeMs: 0,
        totals: {},
        averages: {},
        topStats: [],
        trends: [],
        gameLimit: 20,
        hasMoreGames: false
      },
      statRows: [],
      gameEventRows: []
    });
    playerServiceMocks.loadParentPlayerVideoClips.mockResolvedValue([]);
    playerServiceMocks.saveParentAthleteProfileDraft.mockResolvedValue({
      shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1'
    });
    publicActionMocks.sharePublicUrl.mockResolvedValue('shared');
    window.scrollTo = vi.fn();
    window.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('does not credit a brand-new player with team events or untracked games (#5421, #5387)', async () => {
    const joinedAt = new Date();
    const pastEvent = { id: 'past', eventKey: 'past', teamId: 'team-current', type: 'game', date: new Date(joinedAt.getTime() - 10 * 86400000), title: '', opponent: 'Owls', location: '', isDbGame: true, isCancelled: false, assignments: [], openAssignmentCount: 0 };
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(buildDetailData({
      player: { id: 'player-current', teamId: 'team-current', teamName: 'Current Team', name: 'Sam Player', number: '12', photoUrl: '', createdAt: joinedAt },
      events: Array.from({ length: 12 }, (_, index) => ({ ...pastEvent, id: `past-${index}`, eventKey: `past-${index}` })),
      statRows: [{ event: pastEvent, stats: { pts: 0, shots: 0 } }, { event: pastEvent, stats: {} }]
    }));

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    expect(await screen.findByText('0 since joining')).toBeTruthy();
    expect(screen.queryByText('12 total')).toBeNull();
    expect(screen.getByText('No tracked games yet')).toBeTruthy();
    expect(screen.queryByText('2 recent games')).toBeNull();
  });

  it('hides stat rankings until the player has a tracked game (#5387)', async () => {
    playerServiceMocks.loadParentPlayerStatsDetail.mockResolvedValue({
      summary: {
        gamesPlayed: 0,
        gamesWithTime: 0,
        totalTimeMs: 0,
        totals: {},
        averages: {},
        topStats: [{ id: 'shots', label: 'Shots', rank: 3, totalPlayers: 5, value: 0, formattedValue: '0.0' }],
        trends: [],
        gameLimit: 20,
        hasMoreGames: false
      },
      statRows: [],
      gameEventRows: []
    });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
    await waitFor(() => expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
    expect(screen.queryByText('#3')).toBeNull();
    expect(screen.queryByText('of 5')).toBeNull();
  });

  it('passes parent links from the hydrated profile into player detail loading', async () => {
    const profileOnlyAuth: AuthState = {
      ...auth,
      user: auth.user
        ? ({
            ...auth.user,
            parentOf: [],
            parentPlayerKeys: []
          } as any)
        : null,
      profile: {
        parentOf: [{ teamId: 'team-current', teamName: 'Current Team', playerId: 'player-current', playerName: 'Sam Player' }],
        parentPlayerKeys: ['team-current::player-current']
      }
    };

    renderPlayerDetail(profileOnlyAuth);

    await screen.findByText('Sam Player');
    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerDetail).toHaveBeenCalledWith(
        expect.objectContaining({
          uid: 'parent-1',
          parentOf: expect.arrayContaining([expect.objectContaining({ teamId: 'team-current', playerId: 'player-current' })]),
          parentPlayerKeys: expect.arrayContaining(['team-current::player-current'])
        }),
        'team-current',
        'player-current'
      );
    });
  });

  it('defers athlete profile loading until the Profile section opens', async () => {
    playerServiceMocks.loadParentPlayerAthleteProfile.mockResolvedValue({
      ...buildDetailData().athleteProfile,
      profile: {
        id: 'profile-1',
        privacy: 'public',
        athlete: { name: 'Sam Player' },
        bio: {},
        clips: [],
        seasons: [{ seasonKey: 'team-current::player-current' }]
      },
      shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
      builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1'
    });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    expect(playerServiceMocks.loadParentPlayerDetail).toHaveBeenCalledTimes(1);
    expect(playerServiceMocks.loadParentPlayerAthleteProfile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerAthleteProfile).toHaveBeenCalledTimes(1);
      expect(playerServiceMocks.loadParentPlayerAthleteProfile).toHaveBeenCalledWith(auth.user, 'team-current', 'player-current');
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    expect(await screen.findByRole('button', { name: 'Share Public Profile' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerAthleteProfile).toHaveBeenCalledTimes(1);
    });
  });

  it('shows already linked family contacts to non-linked team viewers on the Family profile tab', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: false,
          isTeamParent: true,
          isTeamStaff: false,
          canEditRosterDetails: false,
          canEditCustomRosterFields: false
        },
        familyContacts: [
          { id: 'mom-1', name: 'Mom Snider', email: 'mom@allplays.ai', phone: '', relation: 'Mom', status: 'linked' },
          { id: 'dad-1', name: 'Dad Snider', email: 'dad@allplays.ai', phone: '', relation: 'Dad', status: 'linked' }
        ]
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Family' }));

    expect(await screen.findByText('Linked Family')).toBeTruthy();
    expect(screen.getByText('mom@allplays.ai')).toBeTruthy();
    expect(screen.getByText('dad@allplays.ai')).toBeTruthy();
    expect(screen.getAllByText('Linked')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Copy mom@allplays.ai' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('mom@allplays.ai');
    });
    expect(screen.queryByText('Invite Co-Parent')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create invite' })).toBeNull();
  });

  it('keeps linked family contacts visible beside invite controls for linked parents', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        familyContacts: [
          { id: 'guardian-1', name: 'Guardian One', email: 'guardian@example.com', phone: '', relation: 'Guardian', status: 'linked' }
        ]
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Family' }));

    expect(await screen.findByText('Linked Family')).toBeTruthy();
    expect(screen.getByText('guardian@example.com')).toBeTruthy();
    expect(screen.getByLabelText('Recipient email')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create invite' })).toBeTruthy();
  });

  it('reports a newly created co-parent invitation as sent and queued', async () => {
    playerServiceMocks.sendParentCoParentInvite.mockResolvedValue({
      id: 'invite-1',
      code: 'COPE1234',
      teamName: 'Current Team',
      playerName: 'Sam Player',
      email: 'coparent@example.com',
      created: true,
      reused: false
    });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Family' }));
    fireEvent.change(screen.getByLabelText('Recipient email'), { target: { value: ' CoParent@Example.COM ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    await waitFor(() =>
      expect(playerServiceMocks.sendParentCoParentInvite).toHaveBeenCalledWith({
        user: auth.user,
        teamId: 'team-current',
        playerId: 'player-current',
        playerName: 'Sam Player',
        email: 'CoParent@Example.COM'
      })
    );
    expect(await screen.findByText('Invite sent to coparent@example.com.')).toBeTruthy();
    expect(screen.getByText('Email queued for coparent@example.com.')).toBeTruthy();
    expect(screen.getByText('COPE1234')).toBeTruthy();
  });

  it('reports a reused co-parent invitation without claiming another email', async () => {
    playerServiceMocks.sendParentCoParentInvite.mockResolvedValue({
      id: 'invite-1',
      code: 'COPE1234',
      teamName: 'Current Team',
      playerName: 'Sam Player',
      email: 'coparent@example.com',
      created: false,
      reused: true
    });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Family' }));
    fireEvent.change(screen.getByLabelText('Recipient email'), { target: { value: 'coparent@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByText('Existing invite reused for coparent@example.com. No new email was sent.')).toBeTruthy();
    expect(screen.getByText('Copy and share this invite with coparent@example.com.')).toBeTruthy();
    expect(screen.queryByText('Email queued for coparent@example.com.')).toBeNull();
    expect(screen.getByText('COPE1234')).toBeTruthy();
  });

  it('clears a successful invite when the next request is throttled', async () => {
    playerServiceMocks.sendParentCoParentInvite
      .mockResolvedValueOnce({
        id: 'invite-1',
        code: 'COPE1234',
        teamName: 'Current Team',
        playerName: 'Sam Player',
        email: 'first@example.com',
        created: true,
        reused: false
      })
      .mockRejectedValueOnce({
        code: 'functions/resource-exhausted',
        details: { retryAfterSeconds: 3600 }
      });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Family' }));
    fireEvent.change(screen.getByLabelText('Recipient email'), { target: { value: 'first@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByText('Invite sent to first@example.com.')).toBeTruthy();
    expect(screen.getByText('COPE1234')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Recipient email'), { target: { value: 'second@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByText('Too many co-parent invites. Please wait and try again. No email was sent.')).toBeTruthy();
    expect(screen.queryByText('Email queued for first@example.com.')).toBeNull();
    expect(screen.queryByText('COPE1234')).toBeNull();
  });

  it('hides empty schedule and report tabs for non-linked team parent viewers', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: false,
          isTeamParent: true,
          isTeamStaff: false,
          canEditRosterDetails: false,
          canEditCustomRosterFields: false
        },
        events: [],
        statRows: []
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');

    expect(screen.queryByRole('button', { name: 'Schedule' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reports' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Overview' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Profile' })).toBeTruthy();
  });

  it('loads highlights on overview and lazy-loads saved clips once', async () => {
    playerServiceMocks.loadParentPlayerVideoClips.mockResolvedValue([
      {
        id: 'clip-1',
        title: 'Fast break finish',
        gameDate: '2026-01-15',
        playLabel: 'Score',
        url: 'https://video.example/clip-1.mp4',
        thumbnailUrl: '',
        gameLabel: 'Comets vs Storm'
      }
    ]);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    expect(screen.queryByRole('button', { name: 'Video Clips' })).toBeNull();
    expect(playerServiceMocks.loadParentPlayerVideoClips).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledTimes(1);
      expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledWith(auth.user, 'team-current', 'player-current');
    });
    expect(playerServiceMocks.loadParentPlayerVideoClips).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: 'Saved Clips' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(1);
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledWith(auth.user, 'team-current', 'player-current');
    });
    expect(await screen.findByText('Fast break finish')).toBeTruthy();
    expect(await screen.findByText('Clip coverage')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Saved Clips' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved Clips' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(1);
    });
  });

  it('navigates from overview stat cards to the matching player sections', async () => {
    playerServiceMocks.loadParentPlayerVideoClips.mockResolvedValue([
      {
        id: 'clip-1',
        title: 'Fast break finish',
        gameDate: '2026-01-15',
        playLabel: 'Score',
        url: 'https://video.example/clip-1.mp4',
        thumbnailUrl: '',
        gameLabel: 'Comets vs Storm'
      }
    ]);

    renderPlayerDetail();

    await screen.findByText('Sam Player');

    fireEvent.click(screen.getByRole('link', { name: /Events/i }));
    expect(await screen.findByRole('heading', { name: 'Upcoming' })).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Overview' })[0]);
    fireEvent.click(screen.getByRole('link', { name: /Reports/i }));
    expect(await screen.findByRole('heading', { name: 'Game history and performance' })).toBeTruthy();
    const overviewButtons = screen.getAllByRole('button', { name: 'Overview' });
    expect(overviewButtons[overviewButtons.length - 1].getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getAllByRole('button', { name: 'Overview' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Saved Clips' }));

    expect((await screen.findByRole('button', { name: 'Saved Clips' })).getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledWith(auth.user, 'team-current', 'player-current');
    });
    expect(await screen.findByText('Fast break finish')).toBeTruthy();
  });

  it('shows the next few upcoming events and labels a live game in the reports count (#5319)', async () => {
    const now = Date.now();
    const practiceEvent = {
      eventKey: 'team-current-practice-1-player-current',
      id: 'practice-1',
      teamId: 'team-current',
      teamName: 'Current Team',
      type: 'practice',
      date: new Date(now + 30 * 60 * 1000),
      location: 'Main Gym',
      opponent: 'TBD',
      childId: 'player-current',
      childName: 'Sam Player',
      isDbGame: true,
      isCancelled: false,
      assignments: [],
      openAssignmentCount: 0
    };
    const liveGameEvent = {
      eventKey: 'team-current-game-1-player-current',
      id: 'game-1',
      teamId: 'team-current',
      teamName: 'Current Team',
      type: 'game',
      date: new Date(now + 60 * 60 * 1000),
      location: 'Main Gym',
      opponent: 'Tigers',
      childId: 'player-current',
      childName: 'Sam Player',
      isDbGame: true,
      isCancelled: false,
      liveStatus: 'live',
      status: 'live',
      homeScore: 3,
      awayScore: 0,
      assignments: [],
      openAssignmentCount: 0
    };
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        events: [practiceEvent, liveGameEvent],
        nextEvent: practiceEvent,
        statRows: [{ event: liveGameEvent, stats: { pts: 2 }, isLive: true }]
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');

    // Both upcoming events render: the earlier practice no longer hides the game.
    const practiceTitle = `Practice · ${formatShortDate(practiceEvent.date)}, ${formatTimeOfDay(practiceEvent.date)}`;
    expect(screen.getByRole('heading', { name: practiceTitle })).toBeTruthy();
    expect(screen.getByText('vs. Tigers')).toBeTruthy();
    expect(screen.getByText('Live')).toBeTruthy();
    expect(screen.getByText('1 recent game · 1 live')).toBeTruthy();
  });

  it('renders lazy-loaded season summary ranks totals and player event rows', async () => {
    const gameEvent = {
      eventKey: 'team-current-game-1-player-current',
      id: 'game-1',
      teamId: 'team-current',
      teamName: 'Current Team',
      type: 'game',
      date: new Date('2026-03-01T18:00:00Z'),
      location: '',
      opponent: 'Owls',
      childId: 'player-current',
      childName: 'Sam Player',
      isDbGame: true,
      isCancelled: false,
      assignments: [],
      openAssignmentCount: 0
    };
    playerServiceMocks.loadParentPlayerStatsDetail.mockResolvedValue({
      summary: {
        gamesPlayed: 2,
        gamesWithTime: 1,
        totalTimeMs: 900000,
        totals: { pts: 30, reb: 8 },
        averages: { pts: 15, reb: 4 },
        topStats: [{ id: 'pts', label: 'Points', rank: 2, totalPlayers: 10, value: 30, formattedValue: '30' }],
        trends: [{ key: 'pts', label: 'PTS', recentAverage: 18, earlierAverage: 12, direction: 'up', percentChange: 50 }],
        gameLimit: 20,
        hasMoreGames: false
      },
      statRows: [{ event: gameEvent, stats: { pts: 18, reb: 5 }, timeMs: 900000 }],
      gameEventRows: [
        {
          gameId: 'game-1',
          gameLabel: 'vs. Owls',
          gameDate: 'Mar 1, 2026',
          events: [
            {
              id: 'event-1',
              statKey: 'pts',
              value: 2,
              period: 'Q4',
              clock: '1:22',
              description: 'Sam made layup',
              highlightRole: 'Scorer',
              replay: Promise.resolve({ play: '/overlay?actionMode=play', share: '/overlay?actionMode=clip' }),
              timestampMs: 1772388000000
            }
          ]
        }
      ]
    });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));

    expect(await screen.findByText('Points')).toBeTruthy();
    expect(await screen.findByText('#2')).toBeTruthy();
    expect(await screen.findByText('PTS/G')).toBeTruthy();
    expect(await screen.findByText('Recent PTS')).toBeTruthy();
    expect(await screen.findByText('Stat mix')).toBeTruthy();
    expect(await screen.findAllByText('Playing time')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Game Stats' }));
    expect(await screen.findByText('Game-by-game trend')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Season Averages' }));
    expect(await screen.findByText('Season profile')).toBeTruthy();
    expect(await screen.findByText('Totals')).toBeTruthy();
    expect(await screen.findByText('REB/G')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Game Events' }));
    expect(await screen.findByText('Event volume')).toBeTruthy();
    expect(await screen.findByText('Sam made layup')).toBeTruthy();
    expect(screen.getByText('Scoring Highlights')).toBeTruthy();
    expect(await screen.findAllByRole('button', { name: 'Share clip' })).toHaveLength(2);
    for (const link of screen.getAllByRole('link', { name: 'Jump to replay' })) {
      expect(link.getAttribute('href')).toBe('/overlay?actionMode=play');
    }
    expect(await screen.findByText('PTS · 2')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Overview' })[0]);
    expect((await screen.findByRole('link', { name: /Play Basket vs. Owls/ })).getAttribute('href')).toBe('/overlay?actionMode=play');
    expect(screen.getByRole('button', { name: 'Saved Clips' })).toBeTruthy();
    expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledTimes(1);
  });

  it('shows retry evidence instead of a no-events claim when Diamond replay stays incomplete', async () => {
    playerServiceMocks.loadParentPlayerStatsDetail.mockResolvedValue({
      summary: {
        gamesPlayed: 1,
        gamesWithTime: 0,
        totalTimeMs: 0,
        totals: { h: 1 },
        averages: { h: 1 },
        topStats: [],
        trends: [],
        gameLimit: 20,
        hasMoreGames: false
      },
      statRows: [],
      gameEventRows: [],
      gameEventsLoadStatus: 'unavailable'
    });

    renderPlayerDetail();
    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Game Events' }));

    expect(await screen.findByText(/Diamond player events could not be loaded completely/)).toBeTruthy();
    expect(screen.queryByText('No game events recorded yet.')).toBeNull();
  });

  it('renders Diamond partial observations and not-collected season stats without zero filling', async () => {
    const gameEvent = {
      eventKey: 'team-current-game-1-player-current',
      id: 'game-1',
      teamId: 'team-current',
      teamName: 'Current Team',
      type: 'game',
      date: new Date('2026-03-01T18:00:00Z'),
      location: '',
      opponent: 'Owls',
      childId: 'player-current',
      childName: 'Sam Player',
      isDbGame: true,
      isCancelled: false,
      assignments: []
    };
    const statPresentation = {
      isDiamond: true,
      statCoverage: { h: 'complete', sb: 'partial', era: 'not_collected' },
      observedStatKeys: ['sb'],
      unavailableStatKeys: ['era'],
      sourceRevision: 14,
      projection: { isDiamond: true, status: 'pending', pending: true, authoritativeRevision: 15, sourceRevisions: [14] }
    };
    playerServiceMocks.loadParentPlayerStatsDetail.mockResolvedValue({
      summary: {
        gamesPlayed: 1,
        gamesWithTime: 0,
        totalTimeMs: 0,
        totals: { h: 0, sb: 2 },
        averages: { h: 0 },
        topStats: [],
        trends: [],
        gameLimit: 20,
        hasMoreGames: false,
        statDefinitions: [
          { id: 'h', label: 'H', precision: 0 },
          { id: 'sb', label: 'SB', precision: 0 },
          { id: 'era', label: 'ERA', precision: 2 }
        ],
        statPresentation,
        diamond: {
          hasDiamond: true,
          pending: true,
          sourceRevisions: [14],
          requestedStatVisibility: 'manager-internal',
          statVisibility: 'public',
          privateStatsStatus: 'unavailable',
          publicStatsStatus: 'partial'
        }
      },
      statRows: [{ event: gameEvent, stats: { h: 0, sb: 2 }, completeStats: { h: 0 }, statPresentation, participated: true }],
      gameEventRows: []
    });

    renderPlayerDetail();
    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));

    expect(await screen.findByText('Diamond scorebook stats · Public · Read only')).toBeTruthy();
    expect(screen.getByText('Internal stats are unavailable. Public projection status: Partial. Refresh to retry.')).toBeTruthy();
    expect(screen.queryByText(/showing the complete public projection/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Season Averages' }));
    expect((await screen.findAllByText('Observed')).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Not collected')).toHaveTextContent('—');
    expect(screen.getByText('Source revisions: 14')).toBeTruthy();
  });

  it('does not auto-retry failed stats loads until the user retries', async () => {
    playerServiceMocks.loadParentPlayerStatsDetail.mockRejectedValueOnce(new Error('Stats network failed.')).mockResolvedValueOnce({
      summary: {
        gamesPlayed: 1,
        gamesWithTime: 0,
        totalTimeMs: 0,
        totals: { pts: 8 },
        averages: { pts: 8 },
        topStats: [],
        trends: [],
        gameLimit: 20,
        hasMoreGames: false
      },
      statRows: [],
      gameEventRows: []
    });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));

    expect(await screen.findByText('Stats network failed.')).toBeTruthy();
    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Game Stats' }));
    const overviewButtons = screen.getAllByRole('button', { name: 'Overview' });
    fireEvent.click(overviewButtons[overviewButtons.length - 1]);

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry stats' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText('PTS/G')).toBeTruthy();
  });

  it('reloads lazy stats after refreshing the player while reports are open', async () => {
    playerServiceMocks.loadParentPlayerStatsDetail
      .mockResolvedValueOnce({
        summary: {
          gamesPlayed: 1,
          gamesWithTime: 0,
          totalTimeMs: 0,
          totals: { pts: 8 },
          averages: { pts: 8 },
          topStats: [],
          trends: [],
          gameLimit: 20,
          hasMoreGames: false
        },
        statRows: [],
        gameEventRows: []
      })
      .mockResolvedValueOnce({
        summary: {
          gamesPlayed: 1,
          gamesWithTime: 0,
          totalTimeMs: 0,
          totals: { pts: 11 },
          averages: { pts: 11 },
          topStats: [],
          trends: [],
          gameLimit: 20,
          hasMoreGames: false
        },
        statRows: [],
        gameEventRows: []
      });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh player' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenCalledTimes(2);
    });
  });

  it('preserves prior complete stats while showing a retryable refresh error', async () => {
    playerServiceMocks.loadParentPlayerStatsDetail
      .mockResolvedValueOnce({
        summary: {
          gamesPlayed: 1,
          gamesWithTime: 0,
          totalTimeMs: 0,
          totals: { pts: 8 },
          averages: { pts: 8 },
          topStats: [],
          trends: [],
          gameLimit: 20,
          hasMoreGames: false
        },
        statRows: [],
        gameEventRows: []
      })
      .mockRejectedValueOnce(new Error('Diamond statistics are temporarily unavailable. Refresh to retry.'));

    renderPlayerDetail();
    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
    expect(await screen.findByText('PTS/G')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh player' }));

    expect(await screen.findByText('Diamond statistics are temporarily unavailable. Refresh to retry.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry stats' })).toBeTruthy();
    expect(screen.getByText('PTS/G')).toBeTruthy();
    expect(playerServiceMocks.loadParentPlayerStatsDetail).toHaveBeenLastCalledWith(auth.user, 'team-current', 'player-current', {
      force: true
    });
  });

  it('does not preload clips when navigating to another player after clips were opened', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValueOnce(buildDetailData()).mockResolvedValueOnce(
      buildDetailData({
        child: {
          teamId: 'team-next',
          teamName: 'Next Team',
          playerId: 'player-next',
          playerName: 'Jordan Player'
        },
        player: {
          id: 'player-next',
          teamId: 'team-next',
          teamName: 'Next Team',
          name: 'Jordan Player',
          number: '24',
          photoUrl: ''
        },
        team: { id: 'team-next', name: 'Next Team' }
      })
    );
    playerServiceMocks.loadParentPlayerVideoClips.mockResolvedValue([
      {
        id: 'clip-1',
        title: 'Fast break finish',
        gameDate: '2026-01-15',
        playLabel: 'Score',
        url: 'https://video.example/clip-1.mp4',
        thumbnailUrl: '',
        gameLabel: 'Comets vs Storm'
      },
      { title: 'Invalid saved clip', url: 'https://user@video.example/clip' }
    ]);

    renderPlayerDetailWithRouteSwitcher();

    await screen.findByText('Sam Player');
    fireEvent.click(await screen.findByRole('button', { name: 'Saved Clips' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(1);
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledWith(auth.user, 'team-current', 'player-current');
    });

    expect(await screen.findByRole('link', { name: /Fast break finish/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Invalid saved clip/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Next player route' }));

    await screen.findByText('Jordan Player');
    expect(playerServiceMocks.loadParentPlayerDetail).toHaveBeenLastCalledWith(auth.user, 'team-next', 'player-next');
    expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(1);

    fireEvent.click(await screen.findByRole('button', { name: 'Saved Clips' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(2);
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenLastCalledWith(auth.user, 'team-next', 'player-next');
    });
  });

  it('ignores a player refresh that completes after navigating to another player', async () => {
    const staleRefreshDeferred = createDeferred<any>();
    const currentAthleteProfile = {
      ...buildDetailData().athleteProfile,
      profile: {
        id: 'profile-current',
        athlete: { name: 'Sam Player', headline: 'Current athlete headline' },
        bio: {},
        privacy: 'private',
        clips: [],
        seasons: [{ seasonKey: 'team-current::player-current' }]
      },
      builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-current'
    };
    const nextAthleteProfileShell = {
      profile: null,
      shareUrl: '',
      builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-next&playerId=player-next',
      seasonOptions: [
        {
          seasonKey: 'team-next::player-next',
          teamId: 'team-next',
          teamName: 'Next Team',
          playerId: 'player-next',
          playerName: 'Jordan Player'
        }
      ]
    };

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(buildDetailData({ athleteProfile: currentAthleteProfile }))
      .mockImplementationOnce(() => staleRefreshDeferred.promise)
      .mockResolvedValueOnce(
        buildDetailData({
          child: {
            teamId: 'team-next',
            teamName: 'Next Team',
            playerId: 'player-next',
            playerName: 'Jordan Player'
          },
          player: {
            id: 'player-next',
            teamId: 'team-next',
            teamName: 'Next Team',
            name: 'Jordan Player',
            number: '24',
            photoUrl: ''
          },
          team: { id: 'team-next', name: 'Next Team' },
          athleteProfile: nextAthleteProfileShell
        })
      );
    renderPlayerDetailWithRouteSwitcher();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    expect(await screen.findByDisplayValue('Current athlete headline')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh player' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next player route' }));

    await screen.findByText('Jordan Player');
    await act(async () => {
      staleRefreshDeferred.resolve(buildDetailData({ athleteProfile: currentAthleteProfile }));
      await staleRefreshDeferred.promise;
    });

    expect(screen.getByText('Jordan Player')).toBeTruthy();
    expect(screen.queryByDisplayValue('Current athlete headline')).toBeNull();
    expect(playerServiceMocks.loadParentPlayerDetail).toHaveBeenLastCalledWith(auth.user, 'team-next', 'player-next');
  });

  it('does not auto-retry failed video clip loads until the user retries', async () => {
    playerServiceMocks.loadParentPlayerVideoClips.mockRejectedValueOnce(new Error('Clip network failed.')).mockResolvedValueOnce([
      {
        id: 'clip-1',
        title: 'Putback score',
        gameDate: '2026-01-15',
        playLabel: 'Score',
        url: 'https://video.example/clip-1.mp4',
        thumbnailUrl: '',
        gameLabel: 'Comets vs Storm'
      }
    ]);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(await screen.findByRole('button', { name: 'Saved Clips' }));

    expect(await screen.findByText('Clip network failed.')).toBeTruthy();
    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Saved Clips' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved Clips' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry clips' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerVideoClips).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText('Putback score')).toBeTruthy();
  });

  it('shows a retryable player detail error state and reloads on retry', async () => {
    playerServiceMocks.loadParentPlayerDetail
      .mockRejectedValueOnce(new Error('Player detail unavailable.'))
      .mockResolvedValueOnce(buildDetailData());

    renderPlayerDetail();

    expect(await screen.findByText('Player detail unavailable.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Sam Player')).toBeTruthy();
    expect(playerServiceMocks.loadParentPlayerDetail).toHaveBeenCalledTimes(2);
  });

  it('preselects existing saved seasons and passes updated selections on save', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'public',
            clips: [],
            seasons: [
              { seasonKey: 'team-current::player-current', teamName: 'Current Team', playerName: 'Sam Player' },
              { seasonKey: 'team-prior::player-prior', teamName: 'Prior Team', playerName: 'Sam Player' }
            ]
          },
          shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    const currentSeason = await screen.findByLabelText('Sam Player Current Team');
    const priorSeason = screen.getByLabelText('Sam Player Prior Team');
    expect((currentSeason as HTMLInputElement).checked).toBe(true);
    expect((priorSeason as HTMLInputElement).checked).toBe(true);

    fireEvent.click(currentSeason);
    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: expect.objectContaining({
            selectedSeasonKeys: ['team-prior::player-prior']
          })
        })
      );
    });
  });

  it('auto-includes the only linked season and saves without season selection input', async () => {
    const singleSeasonAthleteProfile = {
      ...buildDetailData().athleteProfile,
      seasonOptions: [buildDetailData().athleteProfile.seasonOptions[0]]
    };
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: singleSeasonAthleteProfile
      })
    );
    playerServiceMocks.loadParentPlayerAthleteProfile.mockResolvedValue(singleSeasonAthleteProfile);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    expect(screen.getByText('Included linked season')).toBeTruthy();
    expect(screen.getByText('Current Team')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: expect.objectContaining({
            selectedSeasonKeys: ['team-current::player-current']
          })
        })
      );
    });
  });

  it('clamps hidden single-season saves to the lone available linked season', async () => {
    const singleSeasonAthleteProfile = {
      profile: {
        id: 'profile-1',
        athlete: { name: 'Sam Player' },
        bio: {},
        privacy: 'public',
        clips: [],
        seasons: [
          { seasonKey: 'team-current::player-current', teamName: 'Current Team', playerName: 'Sam Player' },
          { seasonKey: 'team-prior::player-prior', teamName: 'Prior Team', playerName: 'Sam Player' }
        ]
      },
      shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
      builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
      seasonOptions: [buildDetailData().athleteProfile.seasonOptions[0]]
    };
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: singleSeasonAthleteProfile
      })
    );
    playerServiceMocks.loadParentPlayerAthleteProfile.mockResolvedValue(singleSeasonAthleteProfile);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    expect(screen.getByText('Included linked season')).toBeTruthy();
    expect(screen.getByText('Current Team')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: expect.objectContaining({
            selectedSeasonKeys: ['team-current::player-current']
          })
        })
      );
    });
  });

  it('defaults first save to the current season and blocks zero-season saves when multiple seasons are available', async () => {
    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    const currentSeason = await screen.findByLabelText('Sam Player Current Team');
    const priorSeason = screen.getByLabelText('Sam Player Prior Team');
    expect((currentSeason as HTMLInputElement).checked).toBe(true);
    expect((priorSeason as HTMLInputElement).checked).toBe(false);

    fireEvent.click(currentSeason);
    fireEvent.click(screen.getByRole('button', { name: 'Save Athlete Profile' }));

    const status = await screen.findByText('Select at least one linked season to build an athlete profile.');
    expect(status.closest('[role="alert"]')?.getAttribute('aria-live')).toBe('assertive');
    expect(playerServiceMocks.saveParentAthleteProfileDraft).not.toHaveBeenCalled();
  });

  it('uses descriptive alt text for the player photo', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        player: {
          ...buildDetailData().player,
          photoUrl: 'https://cdn.example.test/player.jpg'
        }
      })
    );

    renderPlayerDetail();

    expect(await screen.findByAltText('Sam Player profile photo')).toBeTruthy();
  });

  it('preselects saved seasons from older profile shapes without seasonKey', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-legacy',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'public',
            clips: [],
            seasons: [
              { teamId: 'team-current', playerId: 'player-current', teamName: 'Current Team', playerName: 'Sam Player' },
              { teamId: 'team-prior', playerId: 'player-prior', teamName: 'Prior Team', playerName: 'Sam Player' }
            ]
          },
          shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-legacy',
          builderUrl:
            'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-legacy',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    const currentSeason = await screen.findByLabelText('Sam Player Current Team');
    const priorSeason = screen.getByLabelText('Sam Player Prior Team');
    expect((currentSeason as HTMLInputElement).checked).toBe(true);
    expect((priorSeason as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: expect.objectContaining({
            selectedSeasonKeys: ['team-current::player-current', 'team-prior::player-prior']
          })
        })
      );
    });
  });

  it('retains saved highlight destinations when only the profile bio changes', async () => {
    const links = highlightDestinations.map(({ stored }) => stored);
    const existing = buildDetailData().athleteProfile;
    const athleteProfile = {
      ...existing,
      profile: {
        id: 'profile-1',
        athlete: { name: 'Sam Player' },
        bio: {},
        privacy: 'public',
        seasons: [{ seasonKey: 'team-current::player-current' }],
        clips: links.map((url, index) => ({ id: 'clip-' + index, source: 'external', mediaType: 'link', url }))
      }
    };
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(buildDetailData({ athleteProfile }));
    playerServiceMocks.loadParentPlayerAthleteProfile.mockResolvedValue(athleteProfile);
    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    fireEvent.change(await screen.findByLabelText('Hometown'), { target: { value: 'Kansas City' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalledTimes(1));
    const { draft } = playerServiceMocks.saveParentAthleteProfileDraft.mock.calls[0][0];
    expect(draft.bio.hometown).toBe('Kansas City');
    expect(draft.privacy).toBe('public');
    expect(draft.clips.map((clip: { url: string }) => clip.url)).toEqual(highlightDestinations.map(({ destination }) => destination));
  });

  it('falls back to the current linked season when season options are missing', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'public',
            clips: [],
            seasons: [{ teamId: 'team-current', playerId: 'player-current' }]
          },
          shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1'
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    expect(screen.getByText('Included linked season')).toBeTruthy();
    expect(screen.getByText('Current Team')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: expect.objectContaining({
            selectedSeasonKeys: ['team-current::player-current']
          })
        })
      );
    });
  });

  it('shares the published athlete profile through the native share helper', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'public',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.click(screen.getByRole('button', { name: 'Share Public Profile' }));

    await waitFor(() => {
      expect(publicActionMocks.sharePublicUrl).toHaveBeenCalledWith({
        title: 'Sam Player profile',
        text: 'Take a look at this athlete profile on ALL PLAYS.',
        url: 'https://allplays.ai/athlete-profile.html?profileId=profile-1'
      });
    });
  });

  it('shows the publish disclosure before confirming a public profile', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player', headline: '2028 Guard' },
            bio: { position: 'Guard', hometown: 'Kansas City' },
            privacy: 'private',
            clips: [{ id: 'clip-1', title: 'Step back', url: 'https://example.test/step-back.mp4' }],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));

    expect(await screen.findByText('What others see')).toBeTruthy();
    expect(screen.getByText('Publishing makes this read-only athlete profile public at the share link.')).toBeTruthy();
    expect(screen.getByText('• 1 season of stats and game clips')).toBeTruthy();
    expect(screen.getByText('• 1 highlight clip')).toBeTruthy();
  });

  it('shows saved athlete clip titles in the profile builder', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'public',
            clips: [
              { id: 'clip-old', source: 'upload', title: 'Old clip', url: 'https://example.test/old.mp4' },
              { id: 'clip-invalid', source: 'upload', title: 'Invalid clip', url: 'https://user@example.test/old.mp4' }
            ],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));

    expect(await screen.findByText('Old clip')).toBeTruthy();
    expect(screen.getByText('https://example.test/old.mp4')).toBeTruthy();
    expect(screen.queryByText('https://user@example.test/old.mp4')).toBeNull();
    expect(screen.getByText('Remove this unavailable upload before saving.')).toBeTruthy();
  });

  it('prevents saving while an athlete headshot is still preparing', async () => {
    // Object URL creation belongs to the browser. Vitest's jsdom Blob shim
    // relies on private jsdom fields that changed in jsdom 30.1.
    const previewUrl = 'blob:test-athlete-headshot';
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue(previewUrl);
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const normalizeDeferred = createDeferred<File>();
    const headshotFile = new File(['headshot-bytes'], 'new-headshot.png', { type: 'image/png' });
    profilePhotoServiceMocks.normalizeProfilePhoto.mockImplementationOnce(() => normalizeDeferred.promise);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    fireEvent.change(screen.getByLabelText('Browse file'), { target: { files: [headshotFile] } });

    const preparingButton = await screen.findByRole('button', { name: 'Preparing' });
    expect((preparingButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.submit(preparingButton.closest('form') as HTMLFormElement);

    expect(await screen.findByText('Finish preparing the athlete headshot before saving.')).toBeTruthy();
    expect(playerServiceMocks.saveParentAthleteProfileDraft).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();

    normalizeDeferred.resolve(headshotFile);
    expect(await screen.findByText('New headshot selected. Save to publish it.')).toBeTruthy();
    expect(createObjectURL).toHaveBeenCalledWith(headshotFile);
    expect(screen.getByAltText('Athlete profile headshot preview')).toHaveAttribute('src', previewUrl);
    expect((screen.getByRole('button', { name: 'Save Athlete Profile' }) as HTMLButtonElement).disabled).toBe(false);
    expect(playerServiceMocks.saveParentAthleteProfileDraft).not.toHaveBeenCalled();

    cleanup();
    expect(revokeObjectURL).toHaveBeenCalledWith(previewUrl);
  });

  it('switches the athlete profile save CTA with the selected privacy option', async () => {
    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('Athlete Profile Builder');

    expect(screen.getByRole('button', { name: 'Save Athlete Profile' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'public' }));
    expect(screen.getByRole('button', { name: 'Publish Athlete Profile' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'private' }));
    expect(screen.getByRole('button', { name: 'Save Athlete Profile' })).toBeTruthy();
  });

  it('keeps an existing private profile share URL gated until the public privacy change is saved', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';
    const builderUrl = 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'private',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl,
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    const getPublicProfileCard = () => screen.getByRole('link', { name: /Public athlete profile/i });
    expect(getPublicProfileCard().getAttribute('href')).toBe('#');
    expect(getPublicProfileCard().getAttribute('aria-disabled')).toBe('true');
    expect(getPublicProfileCard().getAttribute('tabindex')).toBe('-1');
    expect(getPublicProfileCard().className).toContain('pointer-events-none');
    expect(screen.getByText('Publish and save this profile to enable sharing.')).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open Full Builder' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('This saved share link stays private until you publish and save the profile.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'public' }));

    expect(getPublicProfileCard().getAttribute('href')).toBe('#');
    const saveFirstButton = screen.getByRole('button', { name: 'Publish changes before sharing' });
    expect(screen.getByRole('button', { name: 'Publish Athlete Profile' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect((saveFirstButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Publish and save this profile before the public share link becomes available.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open Full Builder' })).toBeNull();
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Profile' }));
    expect(getPublicProfileCard().getAttribute('href')).toBe('#');
    expect(getPublicProfileCard().getAttribute('aria-disabled')).toBe('true');
    expect(getPublicProfileCard().getAttribute('tabindex')).toBe('-1');
    expect(getPublicProfileCard().className).toContain('pointer-events-none');
    expect(screen.getByText('Publish and save this profile to enable sharing.')).toBeTruthy();
  });

  it('keeps sharing gated on the persisted public profile when public is only toggled locally', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'private',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.click(screen.getByRole('button', { name: 'public' }));

    const publicProfileCard = screen.getByRole('link', { name: /Public athlete profile/i });
    const publishBeforeSharingButton = screen.getByRole('button', { name: 'Publish changes before sharing' });

    fireEvent.click(publicProfileCard);

    expect(publicProfileCard.getAttribute('href')).toBe('#');
    expect(publicProfileCard.getAttribute('aria-disabled')).toBe('true');
    expect(publicProfileCard.getAttribute('tabindex')).toBe('-1');
    expect(publicProfileCard.getAttribute('target')).toBeNull();
    expect(publicProfileCard.getAttribute('rel')).toBeNull();
    expect(publicProfileCard.className).toContain('pointer-events-none');
    expect(screen.getByText('Publish and save this profile to enable sharing.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish Athlete Profile' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open Full Builder' })).toBeNull();
    expect((publishBeforeSharingButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Publish and save this profile before the public share link becomes available.')).toBeTruthy();
    expect(playerServiceMocks.saveParentAthleteProfileDraft).not.toHaveBeenCalled();
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'private' }));
    fireEvent.click(screen.getByRole('button', { name: 'public' }));

    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('href')).toBe('#');
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('target')).toBeNull();
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('rel')).toBeNull();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Publish and save this profile before the public share link becomes available.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Profile' }));
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('href')).toBe('#');
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('aria-disabled')).toBe('true');
  });

  it('does not expose the public share action when only the local privacy toggle changes', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'private',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.click(screen.getByRole('button', { name: 'public' }));

    const publicProfileCard = screen.getByRole('link', { name: /Public athlete profile/i });
    fireEvent.click(publicProfileCard);

    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Publish Athlete Profile' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(publicProfileCard.getAttribute('href')).toBe('#');
    expect(publicProfileCard.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Publish and save this profile before the public share link becomes available.')).toBeTruthy();
    expect(playerServiceMocks.saveParentAthleteProfileDraft).not.toHaveBeenCalled();
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();
  });

  it('requires saving updated public profile content before sharing the public link', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player', headline: '2028 Guard' },
            bio: {},
            privacy: 'public',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    const publicProfileCard = screen.getByRole('link', { name: /Public athlete profile/i });
    expect(publicProfileCard.getAttribute('href')).toBe(shareUrl);
    expect(publicProfileCard.getAttribute('aria-disabled')).toBe('false');
    const shareButton = screen.getByRole('button', { name: 'Share Public Profile' });
    expect(shareButton).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: '2028 Playmaker' } });
    fireEvent.click(shareButton);

    await waitFor(() => {
      const saveFirstButton = screen.getByRole('button', { name: 'Publish changes before sharing' });
      expect((saveFirstButton as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
      expect(publicProfileCard.getAttribute('href')).toBe('#');
      expect(publicProfileCard.getAttribute('aria-disabled')).toBe('true');
      expect(publicProfileCard.className).toContain('pointer-events-none');
    });
    expect(screen.getByText('Publish and save this profile to enable sharing.')).toBeTruthy();
    expect(screen.queryByText('Public athlete profile shared.')).toBeNull();
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();
  });

  it('keeps the persisted share card disabled when a private profile is only toggled public locally', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'private',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.click(screen.getByRole('button', { name: 'public' }));

    const publicProfileCard = screen.getByRole('link', { name: /Public athlete profile/i });
    expect(publicProfileCard.getAttribute('href')).toBe('#');
    expect(publicProfileCard.getAttribute('aria-disabled')).toBe('true');
    expect(publicProfileCard.className).toContain('pointer-events-none');
    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();
  });

  it('does not re-enable the share button for an unsaved public toggle on a profile with an existing private share url', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'private',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'public' }));

    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Publish and save this profile before the public share link becomes available.')).toBeTruthy();
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();
  });

  it('does not show a waiting-for-publish state when saving changes to an already public profile', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';
    const saveDeferred = createDeferred<{ shareUrl: string }>();

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player', headline: '2028 Guard' },
              bio: {},
              privacy: 'public',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl,
            builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      )
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player', headline: '2028 Playmaker' },
              bio: {},
              privacy: 'public',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl,
            builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      );
    playerServiceMocks.saveParentAthleteProfileDraft.mockImplementationOnce(() => saveDeferred.promise);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: '2028 Playmaker' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalled();
    });

    expect(screen.queryByRole('button', { name: 'Waiting for published profile...' })).toBeNull();
    expect(screen.queryByText('Waiting for refresh to confirm the public share link.')).toBeNull();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);

    saveDeferred.resolve({ shareUrl });
    expect(await screen.findByRole('button', { name: 'Share Public Profile' })).toBeTruthy();
  });

  it('keeps the public athlete profile card disabled until refresh confirms the saved public publish state', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';
    const refreshDeferred = createDeferred<ReturnType<typeof buildDetailData>>();

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'private',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl,
            builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      )
      .mockImplementationOnce(() => refreshDeferred.promise);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    const getPublicProfileCard = () => screen.getByRole('link', { name: /Public athlete profile/i });
    expect(getPublicProfileCard().getAttribute('href')).toBe('#');
    expect(getPublicProfileCard().getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.click(screen.getByRole('button', { name: 'public' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveParentAthleteProfileDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: expect.objectContaining({ privacy: 'public' })
        })
      );
    });

    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Waiting for published profile...' })).toBeTruthy();
    expect(screen.getByText('Waiting for refresh to confirm the public share link.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Refresh player' }) as HTMLButtonElement).disabled).toBe(true);
    expect(getPublicProfileCard().getAttribute('href')).toBe('#');
    expect(getPublicProfileCard().getAttribute('aria-disabled')).toBe('true');
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();

    refreshDeferred.resolve(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'public',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    expect(await screen.findByRole('button', { name: 'Share Public Profile' })).toBeTruthy();
    await waitFor(() => {
      expect(getPublicProfileCard().getAttribute('href')).toBe(shareUrl);
      expect(getPublicProfileCard().getAttribute('aria-disabled')).toBe('false');
      expect(getPublicProfileCard().getAttribute('tabindex')).toBeNull();
      expect(getPublicProfileCard().className).not.toContain('pointer-events-none');
    });
    expect(screen.getByText('Open the shareable athlete profile.')).toBeTruthy();
  });

  it('keeps sharing disabled when a publish refresh still returns a private profile', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';
    const refreshDeferred = createDeferred<ReturnType<typeof buildDetailData>>();

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'private',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl,
            builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      )
      .mockImplementationOnce(() => refreshDeferred.promise);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.click(screen.getByRole('button', { name: 'public' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    refreshDeferred.resolve(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'private',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    });
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
  });

  it('keeps a public profile card disabled when the saved share URL is missing', async () => {
    const builderUrl = 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'public',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl: '',
          builderUrl,
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    const publicProfileCard = screen.getByRole('link', { name: /Public athlete profile/i });
    expect(publicProfileCard.getAttribute('href')).toBe('#');
    expect(publicProfileCard.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Publish and save this profile to enable sharing.')).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Full Builder' }).getAttribute('href')).toBe(builderUrl);
  });

  it('disables the full builder card until athlete profile hydration finishes', async () => {
    const pendingBuilderUrl = 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current';
    const hydratedBuilderUrl =
      'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1';
    const deferredProfile = createDeferred<any>();

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: null,
          shareUrl: '',
          builderUrl: pendingBuilderUrl,
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );
    playerServiceMocks.loadParentPlayerAthleteProfile.mockReturnValueOnce(deferredProfile.promise);

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    expect(await screen.findByText('Loading athlete profile tools...')).toBeTruthy();
    const fullBuilderCard = screen.getByRole('link', { name: /Full builder/i });
    expect(fullBuilderCard.getAttribute('href')).toBe('#');
    expect(fullBuilderCard.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Loading athlete profile builder...')).toBeTruthy();

    deferredProfile.resolve({
      profile: { id: 'profile-1', athlete: { name: 'Sam Player' }, bio: {}, privacy: 'private', clips: [] },
      shareUrl: '',
      builderUrl: hydratedBuilderUrl,
      seasonOptions: buildDetailData().athleteProfile.seasonOptions
    });

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /Full builder/i }).getAttribute('href')).toBe(hydratedBuilderUrl);
    });
    expect(screen.getByRole('link', { name: /Full builder/i }).getAttribute('aria-disabled')).toBe('false');
  });

  it('refreshes the athlete profile editor when persisted public sharing becomes available', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';
    const builderUrl = 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'private',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl: '',
            builderUrl,
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      )
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'public',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl,
            builderUrl,
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    expect(screen.getByRole('link', { name: 'Open Full Builder' }).getAttribute('href')).toBe(builderUrl);
    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh player' }));

    expect(await screen.findByRole('button', { name: 'Share Public Profile' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('href')).toBe(shareUrl);
    expect(screen.queryByRole('button', { name: 'Publish changes before sharing' })).toBeNull();
  });

  it('removes stale public share actions after a refresh clears the persisted share URL', async () => {
    const builderUrl = 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'public',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
            builderUrl,
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      )
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'public',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl: '',
            builderUrl,
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    expect(screen.getByRole('button', { name: 'Share Public Profile' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh player' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    });
    expect(screen.getByRole('link', { name: 'Open Full Builder' }).getAttribute('href')).toBe(builderUrl);
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
  });

  it('removes stale public share actions after a refresh returns a private persisted profile with an old share URL', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';
    const builderUrl = 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'public',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl,
            builderUrl,
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      )
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'private',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl,
            builderUrl,
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    expect(screen.getByRole('button', { name: 'Share Public Profile' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('href')).toBe(shareUrl);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh player' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    });
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open Full Builder' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('This saved share link stays private until you publish and save the profile.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('href')).toBe('#');
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('aria-disabled')).toBe('true');
  });

  it('does not re-enable sharing when a private saved profile already has a share url and only local privacy is toggled to public', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';

    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        athleteProfile: {
          profile: {
            id: 'profile-1',
            athlete: { name: 'Sam Player' },
            bio: {},
            privacy: 'private',
            clips: [],
            seasons: [{ seasonKey: 'team-current::player-current' }]
          },
          shareUrl,
          builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
          seasonOptions: buildDetailData().athleteProfile.seasonOptions
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.click(screen.getByRole('button', { name: 'public' }));

    expect(screen.queryByRole('button', { name: 'Share Public Profile' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Preview Public Page' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open Full Builder' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Publish changes before sharing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Publish and save this profile before the public share link becomes available.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('href')).toBe('#');
    expect(screen.getByRole('link', { name: /Public athlete profile/i }).getAttribute('aria-disabled')).toBe('true');
    expect(publicActionMocks.sharePublicUrl).not.toHaveBeenCalled();
  });
});

describe('PlayerDetail staff roster editing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: false,
          isTeamStaff: true,
          canEditRosterDetails: true,
          canEditCustomRosterFields: false
        }
      })
    );
    playerServiceMocks.saveStaffPlayerRosterDetails.mockResolvedValue({ updatedFields: ['number'] });
    playerServiceMocks.updateParentPlayerEditableProfile.mockResolvedValue({});
    window.scrollTo = vi.fn();
    window.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders native staff roster editing and saves name and number changes', async () => {
    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    expect(await screen.findByText('Roster Details')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Player name'), { target: { value: 'Samuel Player' } });
    fireEvent.change(screen.getByLabelText('Jersey number'), { target: { value: '44' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Roster Details' }));

    await waitFor(() => {
      expect(playerServiceMocks.saveStaffPlayerRosterDetails).toHaveBeenCalledWith({
        user: auth.user,
        teamId: 'team-current',
        playerId: 'player-current',
        currentPlayer: expect.objectContaining({
          name: 'Sam Player',
          number: '12'
        }),
        name: 'Samuel Player',
        number: '44',
        photoFile: null,
        removePhoto: false
      });
    });
  });

  it('can restore the original jersey number while the previous post-save refresh is pending (#5311)', async () => {
    const staffDetail = buildDetailData({
      access: {
        isLinkedParent: false,
        isTeamStaff: true,
        canEditRosterDetails: true,
        canEditCustomRosterFields: false
      }
    });
    const firstRefresh = createDeferred<ReturnType<typeof buildDetailData>>();
    playerServiceMocks.loadParentPlayerStatsDetail.mockResolvedValue({ statRows: [], gameEventRows: [] });
    const secondRefresh = createDeferred<ReturnType<typeof buildDetailData>>();
    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(staffDetail)
      .mockReturnValueOnce(firstRefresh.promise)
      .mockReturnValueOnce(secondRefresh.promise);
    playerServiceMocks.saveStaffPlayerRosterDetails.mockImplementation(async ({ currentPlayer, number }) =>
      currentPlayer.number === number ? { updatedFields: [] } : { updatedFields: ['number'], payload: { number } }
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    const jerseyNumber = await screen.findByLabelText('Jersey number');
    fireEvent.change(jerseyNumber, { target: { value: '44' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Roster Details' }));

    await waitFor(() => expect(playerServiceMocks.loadParentPlayerDetail).toHaveBeenCalledTimes(2));
    expect(screen.getByText('#44 · Current Team')).toBeTruthy();
    expect(screen.getByText('Roster details saved.')).toBeTruthy();
    fireEvent.change(jerseyNumber, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Roster Details' }));

    await waitFor(() =>
      expect(playerServiceMocks.saveStaffPlayerRosterDetails).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ currentPlayer: expect.objectContaining({ number: '44' }), number: '12' })
      )
    );
    expect(await screen.findByText('Roster details saved.')).toBeTruthy();
    expect(screen.getByText('#12 · Current Team')).toBeTruthy();

    await act(async () => {
      firstRefresh.resolve({ ...staffDetail, player: { ...staffDetail.player, number: '44' } });
    });
    expect(screen.getByText('#12 · Current Team')).toBeTruthy();

    await act(async () => {
      secondRefresh.resolve(staffDetail);
    });
  });

  it('preserves an unsaved jersey edit when the post-rename refresh catches up', async () => {
    const staffDetail = buildDetailData({
      access: {
        isLinkedParent: false,
        isTeamStaff: true,
        canEditRosterDetails: true,
        canEditCustomRosterFields: false
      }
    });
    const refresh = createDeferred<ReturnType<typeof buildDetailData>>();
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValueOnce(staffDetail).mockReturnValueOnce(refresh.promise);
    playerServiceMocks.loadParentPlayerStatsDetail.mockResolvedValue({ statRows: [], gameEventRows: [] });
    playerServiceMocks.saveStaffPlayerRosterDetails.mockResolvedValueOnce({
      updatedFields: ['name'],
      payload: { name: 'Samuel Player' }
    });

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.change(await screen.findByLabelText('Player name'), { target: { value: 'Samuel Player' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Roster Details' }));

    await screen.findByText('Roster details saved.');
    expect(screen.getByRole('heading', { name: 'Samuel Player' })).toBeInTheDocument();
    expect(playerServiceMocks.loadParentPlayerDetail).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('Jersey number'), { target: { value: '44' } });

    await act(async () => {
      refresh.resolve({
        ...staffDetail,
        child: { ...staffDetail.child, playerName: 'Samuel Player' },
        player: { ...staffDetail.player, name: 'Samuel Player' }
      });
    });

    expect(screen.getByLabelText('Jersey number')).toHaveValue('44');
  });

  it('keeps coachOf-only staff out of the roster editor', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: false,
          isTeamStaff: true,
          canEditRosterDetails: false,
          canEditCustomRosterFields: false
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    await screen.findByText('Player profile');
    expect(screen.queryByText('Roster Details')).toBeNull();
  });

  it('renders one photo upload path for linked parents who can edit roster details', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: true,
          isTeamStaff: true,
          canEditRosterDetails: true,
          canEditCustomRosterFields: false
        }
      })
    );

    const view = renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    expect(await screen.findByText('Roster Details')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit Profile' })).toBeTruthy();
    expect(screen.getByLabelText('Roster photo')).toBeTruthy();
    expect(screen.queryByLabelText('Player photo')).toBeNull();
    expect(view.container.querySelectorAll('input[type="file"]')).toHaveLength(1);
  });

  it('saves private profile details without a photo input when roster editing is available', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: true,
          isTeamStaff: true,
          canEditRosterDetails: true,
          canEditCustomRosterFields: false
        },
        privateProfile: {
          emergencyContact: { name: 'Old Contact', phone: '555-0100' },
          medicalInfo: 'Old notes'
        }
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    await screen.findByText('Roster Details');

    expect(screen.queryByLabelText('Player photo')).toBeNull();
    fireEvent.change(screen.getByLabelText('Emergency contact'), { target: { value: 'New Contact' } });
    fireEvent.change(screen.getByLabelText('Emergency phone'), { target: { value: '555-0199' } });
    fireEvent.change(screen.getByLabelText('Medical info / notes'), { target: { value: 'Carries inhaler' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.updateParentPlayerEditableProfile).toHaveBeenCalledWith({
        user: auth.user,
        teamId: 'team-current',
        playerId: 'player-current',
        emergencyContactName: 'New Contact',
        emergencyContactPhone: '555-0199',
        medicalInfo: 'Carries inhaler',
        photoFile: null
      });
    });
  });

  it('keeps the parent-only player photo input when roster editing is unavailable', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: true,
          isTeamStaff: false,
          canEditRosterDetails: false,
          canEditCustomRosterFields: false
        }
      })
    );

    const view = renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    expect(await screen.findByLabelText('Player photo')).toBeTruthy();
    expect(screen.queryByLabelText('Roster photo')).toBeNull();
    expect(view.container.querySelectorAll('input[type="file"]')).toHaveLength(1);
  });
});

describe('PlayerDetail custom roster fields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: false,
          isTeamStaff: true,
          canEditRosterDetails: true,
          canEditCustomRosterFields: true
        },
        customRosterFields: [
          {
            key: 'nickname',
            label: 'Nickname',
            type: 'text',
            visibility: 'team',
            required: false,
            options: [],
            value: 'Rocket'
          },
          {
            key: 'jerseySize',
            label: 'Jersey Size',
            type: 'menu',
            visibility: 'admins',
            required: false,
            options: [
              { value: 'YS', label: 'Youth Small' },
              { value: 'YM', label: 'Youth Medium' }
            ],
            value: 'YS'
          },
          {
            key: 'waiver',
            label: 'Waiver On File',
            type: 'checkbox',
            visibility: 'team',
            required: false,
            options: [],
            value: true
          }
        ]
      })
    );
    playerServiceMocks.savePlayerCustomRosterFieldValues.mockResolvedValue({});
    window.scrollTo = vi.fn();
    window.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders editable custom roster fields and saves their values', async () => {
    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    expect(await screen.findByText('Custom roster fields')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nickname'), { target: { value: 'Speedy' } });
    fireEvent.change(screen.getByLabelText('Jersey Size'), { target: { value: 'YM' } });
    fireEvent.click(screen.getByLabelText('Waiver On File'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Custom Fields' }));

    await waitFor(() => {
      expect(playerServiceMocks.savePlayerCustomRosterFieldValues).toHaveBeenCalledWith({
        user: auth.user,
        teamId: 'team-current',
        playerId: 'player-current',
        values: {
          nickname: 'Speedy',
          jerseySize: 'YM',
          waiver: false
        }
      });
    });
  });

  it('renders parent-visible custom roster values without edit controls', async () => {
    playerServiceMocks.loadParentPlayerDetail.mockResolvedValue(
      buildDetailData({
        access: {
          isLinkedParent: true,
          isTeamStaff: false,
          canEditRosterDetails: false,
          canEditCustomRosterFields: false
        },
        customRosterFields: [
          {
            key: 'nickname',
            label: 'Nickname',
            type: 'text',
            visibility: 'team',
            required: false,
            options: [],
            value: 'Rocket'
          }
        ]
      })
    );

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));

    expect(((await screen.findByDisplayValue('Rocket')) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save Custom Fields' })).toBeNull();
  });

  it('preserves the privacy toggle state across save and refresh cycles', async () => {
    const shareUrl = 'https://allplays.ai/athlete-profile.html?profileId=profile-1';
    const profileRefreshDeferred = createDeferred<any>();

    playerServiceMocks.loadParentPlayerDetail
      .mockResolvedValueOnce(
        buildDetailData({
          athleteProfile: {
            profile: {
              id: 'profile-1',
              athlete: { name: 'Sam Player' },
              bio: {},
              privacy: 'private',
              clips: [],
              seasons: [{ seasonKey: 'team-current::player-current' }]
            },
            shareUrl: '',
            builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
            seasonOptions: buildDetailData().athleteProfile.seasonOptions
          }
        })
      )
      .mockResolvedValueOnce(buildDetailData());

    playerServiceMocks.loadParentPlayerAthleteProfile.mockImplementationOnce(() => profileRefreshDeferred.promise);

    const refreshedAthleteProfile = {
      profile: {
        id: 'profile-1',
        athlete: { name: 'Sam Player' },
        bio: {},
        privacy: 'public',
        clips: [],
        seasons: [{ seasonKey: 'team-current::player-current' }]
      },
      shareUrl,
      builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-current&playerId=player-current&profileId=profile-1',
      seasonOptions: buildDetailData().athleteProfile.seasonOptions
    };

    playerServiceMocks.saveParentAthleteProfileDraft.mockImplementation(async (_args: any) => ({
      id: 'profile-1',
      profile: {
        id: 'profile-1',
        athlete: { name: 'Sam Player' },
        bio: {},
        privacy: 'public',
        clips: [],
        seasons: [{ seasonKey: 'team-current::player-current' }]
      }
    }));

    renderPlayerDetail();

    await screen.findByText('Sam Player');
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Athlete Profile' }));
    await screen.findByText('What others see');

    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Draft headline' } });
    fireEvent.click(screen.getByRole('button', { name: 'public' }));
    expect(screen.getByRole('button', { name: 'Publish Athlete Profile' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Publish Athlete Profile' }));

    await waitFor(() => {
      expect(playerServiceMocks.loadParentPlayerAthleteProfile).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByDisplayValue('Draft headline')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'public' }).className).toContain('border-primary-300');

    profileRefreshDeferred.resolve(refreshedAthleteProfile);

    await waitFor(() => {
      const publicBtn = screen.getByRole('button', { name: 'public' });
      const privateBtn = screen.getByRole('button', { name: 'private' });
      expect(publicBtn.className).toContain('border-primary-300');
      expect(privateBtn.className).toContain('border-gray-200');
    });
  });
});
