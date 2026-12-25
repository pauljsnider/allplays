// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTeamSettingsDraftDirty, TeamSettings } from './TeamSettings';
import type { AuthState } from '../lib/types';

const shellLayoutMocks = vi.hoisted(() => ({
  isDesktopWeb: false
}));

const teamDetailServiceMocks = vi.hoisted(() => ({
  deleteTeamForApp: vi.fn(),
  loadParentTeamDetail: vi.fn(),
  loadParentTeamDetailBootstrap: vi.fn(),
  updateTeamSettingsForApp: vi.fn()
}));

vi.mock('../lib/teamDetailService', () => teamDetailServiceMocks);
vi.mock('../lib/useShellLayout', () => ({
  useShellLayout: () => ({ isDesktopWeb: shellLayoutMocks.isDesktopWeb })
}));

const auth: AuthState = {
  user: {
    uid: 'coach-1',
    email: 'coach@example.com',
    displayName: 'Coach'
  } as any,
  profile: null,
  loading: false,
  error: null,
  roles: ['coach'],
  isParent: false,
  isCoach: true,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn(),
  signOut: vi.fn()
};

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const managedModel = {
  team: {
    id: 'team-1',
    ownerId: 'owner-1',
    name: 'Bears',
    sport: 'Basketball',
    photoUrl: 'https://img.example.test/team.png',
    description: '',
    zip: '66210',
    isPublic: true,
    active: true,
    leagueUrl: 'https://league.example.test/standings',
    bracketUrl: null,
    streamUrl: 'https://www.youtube.com/watch?v=LJNfHqRRhBI',
    websiteUrl: '',
    editTeamUrl: '',
    mediaUrl: '',
    registrationProvider: [],
    scheduleNotifications: { enabled: true, reminderHours: 24, delivery: 'team_chat', hasExplicitReminderHours: true, summary: '24 hours' }
  },
  players: [],
  inactivePlayers: [],
  linkedPlayers: [],
  upcomingEvents: [],
  recentResults: [],
  nextEvent: null,
  record: { label: '2026', wins: 0, losses: 0, ties: 0, gamesPlayed: 0, winPercentage: null },
  standings: { enabled: false, label: '', rows: [], currentRow: null },
  leaderboards: [],
  trackingSummaries: [],
  sponsors: [],
  statTrackerConfigs: [],
  canManageTeam: true,
  canManageAdmins: false,
  staffPermissions: null,
  counts: { games: 0, practices: 0, completedGames: 0 }
};

const loadedDraft = {
  name: 'Bears',
  sport: 'Basketball',
  zip: '66210',
  isPublic: true,
  photoUrl: 'https://img.example.test/team.png',
  leagueUrl: 'https://league.example.test/standings',
  streamUrl: 'https://www.youtube.com/watch?v=LJNfHqRRhBI'
};

describe('isTeamSettingsDraftDirty', () => {
  it('detects text, visibility, and photo changes and clears when restored', () => {
    expect(isTeamSettingsDraftDirty(loadedDraft, loadedDraft, null)).toBe(false);

    for (const [field, value] of [
      ['name', 'Lady Bears'],
      ['sport', 'Soccer'],
      ['zip', '66211'],
      ['leagueUrl', 'https://league.example.test/new'],
      ['streamUrl', 'https://twitch.tv/bears']
    ] as const) {
      expect(isTeamSettingsDraftDirty({ ...loadedDraft, [field]: value }, loadedDraft, null)).toBe(true);
      expect(isTeamSettingsDraftDirty({ ...loadedDraft, [field]: loadedDraft[field] }, loadedDraft, null)).toBe(false);
    }

    expect(isTeamSettingsDraftDirty({ ...loadedDraft, isPublic: false }, loadedDraft, null)).toBe(true);
    expect(isTeamSettingsDraftDirty({ ...loadedDraft, isPublic: true }, loadedDraft, null)).toBe(false);
    expect(isTeamSettingsDraftDirty(loadedDraft, loadedDraft, new File(['photo'], 'team.png'))).toBe(true);
    expect(isTeamSettingsDraftDirty(loadedDraft, loadedDraft, null)).toBe(false);
  });
});

describe('TeamSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shellLayoutMocks.isDesktopWeb = false;
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:preview'),
      writable: true
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      writable: true
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue(managedModel);
    teamDetailServiceMocks.updateTeamSettingsForApp.mockResolvedValue(undefined);
    teamDetailServiceMocks.deleteTeamForApp.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('blocks non-staff users from the direct edit route', async () => {
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...managedModel,
      canManageTeam: false
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Only team staff can edit this team.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save team' })).toBeNull();
  });

  it('shows a retry path when the initial team settings load fails', async () => {
    teamDetailServiceMocks.loadParentTeamDetailBootstrap
      .mockRejectedValueOnce(new Error('Unable to load team settings.'))
      .mockResolvedValueOnce(managedModel);

    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Team settings unavailable')).toBeTruthy();
    expect(screen.getByText('Unable to load team settings.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    await waitFor(() => {
      expect(teamDetailServiceMocks.loadParentTeamDetailBootstrap).toHaveBeenCalledTimes(2);
    });
  });

  it('validates team name inline and saves the current draft from the mobile tray', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
          <Route path="/teams/:teamId" element={<div>Team detail page</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    const nameInput = screen.getByPlaceholderText('Team name');

    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(await screen.findByText('Team name is required.')).toBeTruthy();
    expect(teamDetailServiceMocks.updateTeamSettingsForApp).not.toHaveBeenCalled();

    fireEvent.change(nameInput, { target: { value: 'Lady Bears' } });
    fireEvent.change(screen.getByPlaceholderText('Basketball'), { target: { value: 'Soccer' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 66210'), { target: { value: '66210-1234' } });
    fireEvent.change(screen.getByPlaceholderText('https://league.example.com/standings'), { target: { value: 'https://league.example.test/new' } });
    fireEvent.change(screen.getByPlaceholderText('https://youtu.be/... or https://twitch.tv/...'), { target: { value: 'https://youtu.be/LJNfHqRRhBI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));

    await waitFor(() => expect(teamDetailServiceMocks.updateTeamSettingsForApp).toHaveBeenCalledWith('team-1', auth.user, {
      name: 'Lady Bears',
      sport: 'Soccer',
      zip: '66210-1234',
      isPublic: true,
      leagueUrl: 'https://league.example.test/new',
      streamUrl: 'https://youtu.be/LJNfHqRRhBI',
      photoFile: null
    }));
    expect(await screen.findByText('Team detail page')).toBeTruthy();
  });

  it('shows inline validation for invalid livestream links', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('https://youtu.be/... or https://twitch.tv/...'), { target: { value: 'not a stream url' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));

    expect(await screen.findByText('Livestream link must be a valid YouTube or Twitch URL.')).toBeTruthy();
    expect(teamDetailServiceMocks.updateTeamSettingsForApp).not.toHaveBeenCalled();
  });

  it('keeps unsaved edits and does not reload when choosing a new photo', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    const nameInput = screen.getByPlaceholderText('Team name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Updated Bears' } });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['photo'], 'team.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(nameInput.value).toBe('Updated Bears');
    await waitFor(() => {
      expect(teamDetailServiceMocks.loadParentTeamDetailBootstrap).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the mobile save tray only while the draft differs from the loaded settings', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    const trayName = /Team settings with unsaved changes/i;
    const nameInput = screen.getByPlaceholderText('Team name');
    const visibilityInput = screen.getByRole('checkbox', { name: /Public team/i });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    expect(screen.queryByRole('region', { name: trayName })).toBeNull();

    fireEvent.change(nameInput, { target: { value: 'Lady Bears' } });
    expect(screen.getByRole('region', { name: trayName })).toBeTruthy();
    fireEvent.change(nameInput, { target: { value: 'Bears' } });
    expect(screen.queryByRole('region', { name: trayName })).toBeNull();

    fireEvent.click(visibilityInput);
    expect(screen.getByRole('region', { name: trayName })).toBeTruthy();
    fireEvent.click(visibilityInput);
    expect(screen.queryByRole('region', { name: trayName })).toBeNull();

    fireEvent.change(fileInput, { target: { files: [new File(['photo'], 'team.png', { type: 'image/png' })] } });
    expect(screen.getByRole('region', { name: trayName })).toBeTruthy();
    fireEvent.change(fileInput, { target: { files: [] } });
    expect(screen.queryByRole('region', { name: trayName })).toBeNull();
  });

  it('keeps the dirty mobile draft and retry action when saving fails', async () => {
    const saveAttempt = createDeferred<void>();
    teamDetailServiceMocks.updateTeamSettingsForApp.mockReturnValueOnce(saveAttempt.promise);

    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    const nameInput = screen.getByPlaceholderText('Team name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Lady Bears' } });

    const tray = screen.getByRole('region', { name: /Team settings with unsaved changes/i });
    const saveButton = within(tray).getByRole('button', { name: 'Save team' });
    fireEvent.click(saveButton);

    await waitFor(() => expect(saveButton).toBeDisabled());
    fireEvent.click(saveButton);
    expect(teamDetailServiceMocks.updateTeamSettingsForApp).toHaveBeenCalledTimes(1);

    await act(async () => {
      saveAttempt.reject(new Error('Save unavailable.'));
    });

    expect(await screen.findByText('Save unavailable.')).toBeTruthy();
    expect(nameInput.value).toBe('Lady Bears');
    expect(screen.getByRole('region', { name: /Team settings with unsaved changes/i })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: /Team settings with unsaved changes/i })).getByRole('button', { name: 'Save team' })).toBeEnabled();
  });

  it('keeps one inline save action on desktop and does not render the mobile tray', async () => {
    shellLayoutMocks.isDesktopWeb = true;

    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Team name'), { target: { value: 'Lady Bears' } });

    expect(screen.queryByRole('region', { name: /Team settings with unsaved changes/i })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Save team' })).toHaveLength(1);
  });

  it('defaults legacy teams without visibility set to public on save', async () => {
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...managedModel,
      team: {
        ...managedModel.team,
        isPublic: undefined
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
          <Route path="/teams/:teamId" element={<div>Team detail page</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Team name'), { target: { value: 'Legacy Bears' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));

    await waitFor(() => expect(teamDetailServiceMocks.updateTeamSettingsForApp).toHaveBeenCalledWith('team-1', auth.user, {
      name: 'Legacy Bears',
      sport: 'Basketball',
      zip: '66210',
      isPublic: true,
      leagueUrl: 'https://league.example.test/standings',
      streamUrl: 'https://www.youtube.com/watch?v=LJNfHqRRhBI',
      photoFile: null
    }));
  });

  it('ignores stale team settings responses after navigating to a different team', async () => {
    const teamOneLoad = createDeferred<typeof managedModel>();
    const teamTwoLoad = createDeferred<typeof managedModel>();

    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockImplementation((requestedTeamId: string) => {
      if (requestedTeamId === 'team-1') return teamOneLoad.promise;
      if (requestedTeamId === 'team-2') return teamTwoLoad.promise;
      throw new Error(`Unexpected team id: ${requestedTeamId}`);
    });

    const router = createMemoryRouter(
      [
        {
          path: '/teams/:teamId/edit',
          element: <TeamSettings auth={auth} />
        }
      ],
      { initialEntries: ['/teams/team-1/edit'] }
    );

    render(<RouterProvider router={router} />);

    await act(async () => {
      await router.navigate('/teams/team-2/edit');
    });

    teamTwoLoad.resolve({
      ...managedModel,
      team: {
        ...managedModel.team,
        id: 'team-2',
        name: 'Wolves',
        sport: 'Soccer'
      }
    });

    expect(await screen.findByDisplayValue('Wolves')).toBeTruthy();
    expect((screen.getByPlaceholderText('Basketball') as HTMLInputElement).value).toBe('Soccer');

    teamOneLoad.resolve(managedModel);

    await waitFor(() => {
      expect((screen.getByPlaceholderText('Team name') as HTMLInputElement).value).toBe('Wolves');
      expect((screen.getByPlaceholderText('Basketball') as HTMLInputElement).value).toBe('Soccer');
    });
  });

  it('loads edit settings from the lightweight bootstrap path', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Edit team' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadParentTeamDetailBootstrap).toHaveBeenCalledTimes(1);
    expect(teamDetailServiceMocks.loadParentTeamDetailBootstrap).toHaveBeenCalledWith('team-1', auth.user, {
      includeOverviewSchedule: false
    });
    expect(teamDetailServiceMocks.loadParentTeamDetail).not.toHaveBeenCalled();
  });

  it('shows the Danger zone to the team owner and deletes after confirm (#5315)', async () => {
    const ownerAuth = { ...auth, user: { ...auth.user, uid: 'owner-1' } as AuthState['user'] };

    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={ownerAuth} />} />
          <Route path="/teams" element={<div>Teams list</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Danger zone')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete team' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Bears?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete team' }));

    await waitFor(() => {
      expect(teamDetailServiceMocks.deleteTeamForApp).toHaveBeenCalledWith('team-1', ownerAuth.user);
    });
    expect(await screen.findByText('Teams list')).toBeTruthy();
  });

  it('hides the Danger zone from a non-owner manager (#5315)', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1/edit']}>
        <Routes>
          <Route path="/teams/:teamId/edit" element={<TeamSettings auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('button', { name: 'Save team' })).toBeTruthy();
    expect(screen.queryByText('Danger zone')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete team' })).toBeNull();
    expect(teamDetailServiceMocks.deleteTeamForApp).not.toHaveBeenCalled();
  });
});
