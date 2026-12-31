// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, Outlet, Route, RouterProvider, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTeamSchedulePreviewEvents, TeamDetail } from './TeamDetail';
import { calculateRosterRenderWindow, rosterRenderLimits } from './team-detail/RosterTab';
import { clearScrollRestorationForTests, ScrollRestoration } from '../components/ScrollRestoration';
import { buildPrivateAiLaunchPrompt, parsePrivateAiLaunchContext } from '../lib/privateAiLaunch';
import type { ParentScheduleLoadResult } from '../lib/scheduleService';
import type { StatTrackerConfigPayload } from '../lib/statTrackerConfigEditor';
import type { TeamDetailEvent } from '../lib/teamDetailService';
import type { AuthState } from '../lib/types';

const resendVerificationEmail = vi.hoisted(() => vi.fn());
vi.mock('../lib/authService', () => ({ resendVerificationEmail }));

const teamDetailServiceMocks = vi.hoisted(() => ({
  addRosterPlayerForApp: vi.fn(),
  applyRosterImportPlanForApp: vi.fn(),
  archiveTeamTrackingItemForApp: vi.fn(),
  buildPublicTeamGamesIcsUrl: vi.fn(() => 'https://calendar.example.test/team.ics'),
  canExposePublicFanFeed: vi.fn(() => true),
  createStatTrackerConfigForApp: vi.fn(),
  createRosterParentInviteForApp: vi.fn(),
  deactivateRosterPlayerForApp: vi.fn(),
  grantScorekeeperAccessForApp: vi.fn(),
  grantTeamMediaManagerAccessForApp: vi.fn(),
  grantVideographerAccessForApp: vi.fn(),
  inviteTeamAdminForApp: vi.fn(),
  loadParentTeamDetail: vi.fn(),
  loadTeamScorePreviews: async () => [],
  loadParentTeamDetailBootstrap: vi.fn(),
  loadRosterFieldDefinitionsForApp: vi.fn(),
  loadRosterImportContextForApp: vi.fn(),
  loadTeamDetailInsights: vi.fn(),
  loadTeamDetailSponsors: vi.fn(),
  loadTeamRosterParentInvites: vi.fn(),
  loadTeamStaffPermissions: vi.fn(),
  loadTeamTrackingAdmin: vi.fn(),
  reactivateRosterPlayerForApp: vi.fn(),
  revokeScorekeeperAccessForApp: vi.fn(),
  revokeTeamAdminAccessForApp: vi.fn(),
  revokeTeamMediaManagerAccessForApp: vi.fn(),
  revokeVideographerAccessForApp: vi.fn(),
  saveTeamScheduleNotificationsForApp: vi.fn(),
  saveTeamTrackingItemForApp: vi.fn(),
  setPlayerTrackingStatusForApp: vi.fn(),
  updateStatTrackerConfigForApp: vi.fn()
}));

const scheduleServiceMocks = vi.hoisted(() => ({
  loadParentSchedule: vi.fn(),
  loadPreview: vi.fn(),
  createStaffRsvpReminderPreviewLoader: vi.fn(),
  sendStaffRsvpReminder: vi.fn()
}));

const rosterAiImportMocks = vi.hoisted(() => ({
  buildRosterAiImportCommitPlan: vi.fn((rows: any[] = []) => ({
    operations: rows.filter((row) => !row.errors?.length).map((row) => row.operation),
    addPlayers: rows.filter((row) => !row.errors?.length).map((row) => ({ name: row.name, number: row.number })),
    skippedRows: rows.filter((row) => row.errors?.length)
  })),
  generateRosterAiImportRows: vi.fn(),
  removeRosterAiImportPreviewRow: vi.fn((rows: any[] = [], rowNumber: number) => rows.filter((row) => row.rowNumber !== rowNumber)),
  updateRosterAiImportPreviewContact: vi.fn((rows: any[] = []) => rows),
  updateRosterAiImportPreviewField: vi.fn((rows: any[] = []) => rows),
  updateRosterAiImportPreviewRow: vi.fn((rows: any[] = [], rowNumber: number, changes: any) =>
    rows.map((row) =>
      row.rowNumber === rowNumber ? { ...row, ...changes, errors: [], duplicatePlayerId: '', duplicatePlayerName: '' } : row
    )
  )
}));

const rosterTabLoaderMocks = vi.hoisted(() => ({
  getLoadedRosterTab: () => undefined,
  loadRosterTab: vi.fn(() => import('./team-detail/RosterTab').then((module) => ({ default: module.RosterTab })))
}));

const insightsTabLoaderMocks = vi.hoisted(() => ({
  loadInsightsTab: vi.fn(() => import('./team-detail/InsightsTab').then((module) => ({ default: module.InsightsTab })))
}));

const moreTabLoaderMocks = vi.hoisted(() => ({
  loadMoreTab: vi.fn()
}));

const moreTabRenderMocks = vi.hoisted(() => ({
  render: vi.fn()
}));

const premiumAccessMocks = vi.hoisted(() => ({
  usePremiumFeatureAccess: vi.fn(() => ({ state: 'unlocked', reason: 'global-open' }))
}));

const publicActionsMocks = vi.hoisted(() => ({
  copyPublicText: vi.fn(),
  exportCsvFile: vi.fn(),
  openPublicUrl: vi.fn(),
  sharePublicUrl: vi.fn()
}));

const refreshOnResumeMocks = vi.hoisted(() => ({
  useRefreshOnResume: vi.fn()
}));

vi.mock('../lib/teamDetailService', () => teamDetailServiceMocks);
vi.mock('../lib/usePremiumFeatureAccess', () => premiumAccessMocks);
vi.mock('../lib/useRefreshOnResume', () => refreshOnResumeMocks);
vi.mock('../lib/rosterAiImport', () => rosterAiImportMocks);
vi.mock('./team-detail/insightsTabLoader', () => insightsTabLoaderMocks);
vi.mock('./team-detail/moreTabLoader', () => moreTabLoaderMocks);
vi.mock('./team-detail/MoreTab', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./team-detail/MoreTab')>();
  return {
    ...actual,
    MoreTab: (props: Parameters<typeof actual.MoreTab>[0]) => {
      moreTabRenderMocks.render(props);
      return actual.MoreTab(props);
    }
  };
});
vi.mock('./team-detail/rosterTabLoader', () => rosterTabLoaderMocks);
vi.mock('../lib/publicActions', () => publicActionsMocks);
vi.mock('../lib/homeLogic', () => ({
  getEventDetailPath: vi.fn(() => '/schedule/team-1/game-next')
}));
vi.mock('../lib/parentToolsService', () => ({
  getPrivateTeamCalendarFeedUrl: vi.fn(async () => 'https://calendar.example.test/private.ics'),
  getAppleCalendarFeedUrl: vi.fn(() => 'webcal://calendar.example.test/private.ics'),
  getGoogleCalendarFeedUrl: vi.fn(() => 'https://calendar.google.com/calendar/render')
}));
vi.mock('../lib/scheduleService', () => scheduleServiceMocks);
vi.mock('lucide-react', () => {
  const Icon = () => null;
  return {
    Award: Icon,
    BarChart3: Icon,
    CalendarDays: Icon,
    CheckCircle2: Icon,
    ClipboardCheck: Icon,
    ClipboardList: Icon,
    ChevronDown: Icon,
    ChevronRight: Icon,
    Code2: Icon,
    Copy: Icon,
    DollarSign: Icon,
    Download: Icon,
    Dumbbell: Icon,
    ExternalLink: Icon,
    FileSpreadsheet: Icon,
    ImageIcon: Icon,
    LinkIcon: Icon,
    Link2: Icon,
    LockKeyhole: Icon,
    Loader2: Icon,
    MapPin: Icon,
    MessageCircle: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Save: Icon,
    Settings: Icon,
    Shield: Icon,
    SlidersHorizontal: Icon,
    Sparkles: Icon,
    Ticket: Icon,
    Trophy: Icon,
    Share2: Icon,
    UserPlus: Icon,
    UserRound: Icon,
    Users: Icon,
    Zap: Icon
  };
});

const auth: AuthState = {
  user: {
    uid: 'parent-1',
    email: 'parent@example.com',
    displayName: 'Pat Parent'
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

const model = {
  team: {
    id: 'team-1',
    currentSeasonId: 'summer-2100',
    ownerId: 'owner-1',
    name: 'Bears',
    sport: 'Basketball',
    photoUrl: null,
    description: 'Parent-facing team page',
    zip: '66210',
    isPublic: true,
    active: true,
    leagueUrl: 'https://league.example.test/standings',
    bracketUrl: null,
    streamUrl: null,
    websiteUrl: 'https://allplays.ai/team.html#teamId=team-1',
    editTeamUrl: 'https://allplays.ai/edit-team.html#teamId=team-1',
    mediaUrl: 'https://allplays.ai/team-media.html#teamId=team-1',
    registrationProvider: [],
    scheduleNotifications: {
      enabled: true,
      reminderHours: 24,
      delivery: 'team_chat',
      hasExplicitReminderHours: true,
      summary: '24 hours'
    }
  },
  players: [{ id: 'player-1', name: 'Pat Star', number: '9', photoUrl: null, position: 'Guard', isLinked: true, active: true }],
  inactivePlayers: [{ id: 'player-2', name: 'Sam Bench', number: '12', photoUrl: null, position: 'Wing', isLinked: false, active: false }],
  linkedPlayers: [{ id: 'player-1', name: 'Pat Star', number: '9', photoUrl: null, position: 'Guard', isLinked: true, active: true }],
  upcomingEvents: [],
  recentResults: [],
  nextEvent: null,
  record: { label: '2100', wins: 4, losses: 2, ties: 0, gamesPlayed: 6, winPercentage: 66.7 },
  standings: { enabled: true, label: 'Standings', rows: [], currentRow: null },
  leaderboards: [],
  trackingSummaries: [],
  teamAnalytics: {
    seasonLabel: '2100',
    completedGameCount: 0,
    recentWins: 0,
    recentLosses: 0,
    recentTies: 0,
    averagePointsFor: 0,
    averagePointsAgainst: 0,
    scoreDifferential: 0,
    recentForm: [],
    progression: [],
    availableSeasons: [],
    seasons: []
  },
  sponsors: [],
  statTrackerConfigs: [],
  canManageTeam: false,
  canManageAdmins: false,
  canUsePrivateCalendarSync: true,
  staffPermissions: null,
  counts: { games: 0, practices: 0, completedGames: 0 }
};

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function createParentScheduleEvent({
  id,
  title,
  date,
  location = 'Main Gym',
  locationDetail = null,
  isDbGame = false,
  type = 'game',
  opponent = 'Tigers',
  teamId = 'team-1',
  teamName = 'Bears'
}: {
  id: string;
  title: string;
  date: Date;
  location?: string;
  locationDetail?: string | null;
  isDbGame?: boolean;
  type?: 'game' | 'practice';
  opponent?: string | null;
  teamId?: string;
  teamName?: string;
}): ParentScheduleLoadResult['events'][number] {
  return {
    eventKey: `${teamId}:${id}`,
    id,
    teamId,
    teamName,
    title,
    type,
    date,
    location,
    locationDetail,
    opponent,
    childId: '',
    childName: '',
    isDbGame,
    status: 'scheduled',
    homeScore: null,
    awayScore: null,
    isCancelled: false,
    assignments: [],
    openAssignmentCount: 0
  };
}

function createTeamDetailEvent({
  id,
  title,
  date,
  location = 'Main Gym',
  isDbGame = false
}: {
  id: string;
  title: string;
  date: Date;
  location?: string;
  isDbGame?: boolean;
}): TeamDetailEvent {
  return {
    id,
    title,
    type: 'game',
    date,
    location,
    opponent: 'Tigers',
    status: 'scheduled',
    liveStatus: '',
    visibility: 'public',
    isPrivate: false,
    isPublic: true,
    shareable: true,
    publicCalendar: true,
    homeScore: null,
    awayScore: null,
    isCancelled: false,
    isDbGame,
    statTrackerConfigId: '',
    statTrackerConfigLabel: 'No config assigned',
    statTrackerConfigBaseType: '',
    statTrackerConfigExists: false,
    statTrackerConfigIsBasketball: false
  };
}

function createScheduleLoadResult(events: ParentScheduleLoadResult['events'], isPartial: boolean): ParentScheduleLoadResult {
  const teamId = events[0]?.teamId || 'team-1';
  const teamName = events[0]?.teamName || 'Bears';
  return {
    children: [],
    staffTeams: [{ teamId, teamName }],
    events,
    isPartial
  };
}

describe('calculateRosterRenderWindow', () => {
  it('bounds the first active roster page and advances by page size', () => {
    expect(calculateRosterRenderWindow(120, rosterRenderLimits.activePlayers, rosterRenderLimits.activePlayers)).toEqual({
      visibleCount: 32,
      hiddenCount: 88,
      hasMore: true,
      nextLimit: 64
    });
  });

  it('caps show-more state at the total row count', () => {
    expect(calculateRosterRenderWindow(120, 96, rosterRenderLimits.activePlayers)).toEqual({
      visibleCount: 96,
      hiddenCount: 24,
      hasMore: true,
      nextLimit: 120
    });
  });

  it('uses the smaller inactive roster page size', () => {
    expect(calculateRosterRenderWindow(11, rosterRenderLimits.inactivePlayers, rosterRenderLimits.inactivePlayers)).toEqual({
      visibleCount: 8,
      hiddenCount: 3,
      hasMore: true,
      nextLimit: 11
    });
  });

  it('keeps collapsed tracking item statuses at zero rows until expanded', () => {
    expect(calculateRosterRenderWindow(120, 0, rosterRenderLimits.trackingStatuses)).toEqual({
      visibleCount: 0,
      hiddenCount: 120,
      hasMore: true,
      nextLimit: 24
    });
    expect(calculateRosterRenderWindow(120, 0, 0)).toEqual({
      visibleCount: 0,
      hiddenCount: 120,
      hasMore: true,
      nextLimit: 0
    });
  });
});

describe('TeamDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearScrollRestorationForTests();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
    teamDetailServiceMocks.loadParentTeamDetail.mockReset().mockResolvedValue(model);
    publicActionsMocks.openPublicUrl.mockResolvedValue(undefined);
    premiumAccessMocks.usePremiumFeatureAccess.mockReturnValue({ state: 'unlocked', reason: 'global-open' });
    refreshOnResumeMocks.useRefreshOnResume.mockImplementation(() => undefined);
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockImplementation((...args: any[]) =>
      teamDetailServiceMocks.loadParentTeamDetail(...args)
    );
    teamDetailServiceMocks.loadRosterFieldDefinitionsForApp.mockResolvedValue([]);
    teamDetailServiceMocks.loadRosterImportContextForApp.mockResolvedValue({
      fields: [],
      players: [...model.players, ...model.inactivePlayers]
    });
    teamDetailServiceMocks.applyRosterImportPlanForApp.mockResolvedValue({
      savedOperations: [],
      deactivatedCount: 0,
      reactivatedCount: 0,
      inviteResults: []
    });
    teamDetailServiceMocks.loadTeamDetailInsights.mockResolvedValue({
      leaderboards: [],
      trackingSummaries: [],
      teamAnalytics: model.teamAnalytics
    });
    teamDetailServiceMocks.loadTeamDetailSponsors.mockResolvedValue({ sponsors: [] });
    teamDetailServiceMocks.loadTeamRosterParentInvites.mockResolvedValue([]);
    teamDetailServiceMocks.loadTeamStaffPermissions.mockResolvedValue(null);
    teamDetailServiceMocks.loadTeamTrackingAdmin.mockResolvedValue([]);
    moreTabLoaderMocks.loadMoreTab
      .mockReset()
      .mockImplementation(() => import('./team-detail/MoreTab').then((module) => ({ default: module.MoreTab })));
    teamDetailServiceMocks.inviteTeamAdminForApp.mockResolvedValue({ status: 'sent', email: 'coach@example.com' });
    teamDetailServiceMocks.addRosterPlayerForApp.mockResolvedValue({ playerId: 'player-2' });
    teamDetailServiceMocks.archiveTeamTrackingItemForApp.mockResolvedValue(undefined);
    teamDetailServiceMocks.createStatTrackerConfigForApp.mockResolvedValue('config-new');
    teamDetailServiceMocks.createRosterParentInviteForApp.mockResolvedValue({
      code: 'ABCD1234',
      inviteUrl: 'https://allplays.ai/app/#/accept-invite?code=ABCD1234&type=parent',
      status: 'pending',
      existingUser: false,
      autoLinked: false,
      teamName: 'Bears',
      playerName: 'Pat Star'
    });
    teamDetailServiceMocks.deactivateRosterPlayerForApp.mockResolvedValue(undefined);
    teamDetailServiceMocks.reactivateRosterPlayerForApp.mockResolvedValue(undefined);
    teamDetailServiceMocks.grantScorekeeperAccessForApp.mockResolvedValue({ success: true });
    teamDetailServiceMocks.revokeScorekeeperAccessForApp.mockResolvedValue({ success: true });
    teamDetailServiceMocks.revokeTeamAdminAccessForApp.mockResolvedValue({ success: true });
    teamDetailServiceMocks.grantTeamMediaManagerAccessForApp.mockResolvedValue({ success: true });
    teamDetailServiceMocks.revokeTeamMediaManagerAccessForApp.mockResolvedValue({ success: true });
    teamDetailServiceMocks.grantVideographerAccessForApp.mockResolvedValue({ success: true });
    teamDetailServiceMocks.revokeVideographerAccessForApp.mockResolvedValue({ success: true });
    teamDetailServiceMocks.saveTeamScheduleNotificationsForApp.mockResolvedValue(model.team.scheduleNotifications);
    teamDetailServiceMocks.saveTeamTrackingItemForApp.mockResolvedValue('item-new');
    teamDetailServiceMocks.setPlayerTrackingStatusForApp.mockResolvedValue(undefined);
    teamDetailServiceMocks.updateStatTrackerConfigForApp.mockResolvedValue(undefined);
    scheduleServiceMocks.loadPreview.mockReset();
    scheduleServiceMocks.loadParentSchedule.mockReset().mockResolvedValue({
      children: [],
      events: [],
      staffTeams: [],
      isPartial: false
    });
    scheduleServiceMocks.createStaffRsvpReminderPreviewLoader.mockReset();
    scheduleServiceMocks.sendStaffRsvpReminder.mockReset();
    scheduleServiceMocks.createStaffRsvpReminderPreviewLoader.mockReturnValue({ loadPreview: scheduleServiceMocks.loadPreview });
    scheduleServiceMocks.loadPreview.mockResolvedValue({
      missingPlayerCount: 0,
      eligibleEmailCount: 0,
      emailRecipientCount: 0,
      chatRecipientCount: 0,
      skippedPlayers: []
    });
    scheduleServiceMocks.sendStaffRsvpReminder.mockResolvedValue({
      missingPlayerCount: 0,
      eligibleEmailCount: 0,
      emailSentCount: 0,
      chatMessageSent: true
    });
    rosterAiImportMocks.generateRosterAiImportRows.mockResolvedValue({ rows: [], errors: [] });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0, writable: true });
    Object.defineProperty(window, 'pageYOffset', { configurable: true, value: 0, writable: true });
  });

  it('builds a team preview from imported schedule events and removes player-scope duplicates', () => {
    const date = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const importedPractice = {
      eventKey: 'team-1:calendar-practice:player-1',
      id: 'calendar-practice',
      teamId: 'team-1',
      teamName: 'Bears',
      title: 'Imported skills practice',
      type: 'practice',
      date,
      location: 'Field 2',
      opponent: null,
      childId: 'player-1',
      childName: 'Avery',
      isDbGame: false,
      isCancelled: false,
      status: 'scheduled',
      assignments: [],
      openAssignmentCount: 0
    } as any;

    const preview = buildTeamSchedulePreviewEvents(
      [
        importedPractice,
        { ...importedPractice, eventKey: 'team-1:calendar-practice:player-2', childId: 'player-2', childName: 'Blake' },
        { ...importedPractice, eventKey: 'team-2:calendar-practice', teamId: 'team-2' }
      ],
      [],
      'team-1'
    );

    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatchObject({
      id: 'calendar-practice',
      title: 'Imported skills practice',
      type: 'practice',
      location: 'Field 2'
    });
  });

  it.each(['scheduled', 'completed'])('excludes past %s practices with legacy 0-0 scores from results (#5317)', (status) => {
    const practice = createParentScheduleEvent({
      id: 'practice-1', title: 'Practice', type: 'practice', date: new Date(Date.now() - 86400000)
    });
    const legacy = { ...practice, status, homeScore: 0, awayScore: 0 };
    expect(buildTeamSchedulePreviewEvents([legacy], [], 'team-1')).toHaveLength(0);
  });

  it('gives a bare-titled practice a dated title in the team preview (#5317)', () => {
    const practice = createParentScheduleEvent({
      id: 'practice-1', title: 'Practice', type: 'practice', date: new Date(Date.now() + 86400000)
    });
    const preview = buildTeamSchedulePreviewEvents([practice], [], 'team-1');
    expect(preview).toHaveLength(1);
    expect(preview[0].title).toMatch(/^Practice · /);
  });

  it('labels a schedule row with its tracker config even when the team model has not seen the game yet (#5367)', () => {
    const newGame = {
      eventKey: 'team-1:game-new',
      id: 'game-new',
      teamId: 'team-1',
      teamName: 'Bears',
      type: 'game',
      title: '',
      date: new Date('2099-11-27T00:30:00.000Z'),
      location: 'Main Gym',
      opponent: 'Tigers',
      childId: 'player-1',
      childName: 'Avery',
      isDbGame: true,
      isCancelled: false,
      status: 'scheduled',
      statTrackerConfigId: 'config-basketball',
      assignments: [],
      openAssignmentCount: 0
    } as any;
    const configs = [{ id: 'config-basketball', name: 'Basketball Standard', baseType: 'basketball', isBasketball: true }];

    const [row] = buildTeamSchedulePreviewEvents([newGame], [], 'team-1', Date.now(), { statTrackerConfigs: configs });
    expect(row).toMatchObject({
      statTrackerConfigId: 'config-basketball',
      statTrackerConfigLabel: 'Basketball Standard',
      statTrackerConfigExists: true,
      statTrackerConfigIsBasketball: true
    });

    const [rowWithoutConfigs] = buildTeamSchedulePreviewEvents([newGame], [], 'team-1');
    expect(rowWithoutConfigs.statTrackerConfigLabel).toBe('Tracker config assigned');

    const [unassigned] = buildTeamSchedulePreviewEvents([{ ...newGame, statTrackerConfigId: '' }], [], 'team-1', Date.now(), { statTrackerConfigs: configs });
    expect(unassigned.statTrackerConfigLabel).toBe('No config assigned');
  });

  it.each([false, true])('does not revive a stale bootstrap game after a dated observation (cancelled=%s)', (cancelled) => {
    const date = new Date(Date.now() + 86400000);
    const oldGame = { ...createTeamDetailEvent({ id: 'stable-game', title: 'Old bootstrap game', date, isDbGame: true }), isDbGame: undefined };
    const firstOccurrence = createTeamDetailEvent({ id: 'series', title: 'Occurrence one', date, isDbGame: false });
    const secondOccurrence = { ...firstOccurrence, title: 'Occurrence two', date: new Date(date.getTime() + 86400000) };
    const latest = { ...createParentScheduleEvent({ id: oldGame.id, title: 'Latest observed game', date: new Date(date.getTime() + 2 * 86400000), isDbGame: true }), isCancelled: cancelled, status: cancelled ? 'cancelled' : 'scheduled' };
    const events = buildTeamSchedulePreviewEvents([latest], [oldGame, firstOccurrence, secondOccurrence], 'team-1', Date.now(), { includeModelOnlyEvents: true });
    expect(events.map((event) => event.title)).toEqual(cancelled ? ['Occurrence one', 'Occurrence two'] : ['Occurrence one', 'Occurrence two', 'Latest observed game']);
  });

  it('shows the shared team skeleton while team detail is loading', () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByRole('status', { name: 'Loading team' })).toBeTruthy();
    expect(screen.queryByText('Getting the team photo, roster, schedule, standings, and parent-visible insights.')).toBeNull();
  });

  it('uses the loaded team current season for premium entitlement lookup', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    await waitFor(() =>
      expect(premiumAccessMocks.usePremiumFeatureAccess).toHaveBeenLastCalledWith(
        expect.objectContaining({
          teamId: 'team-1',
          currentSeasonId: 'summer-2100',
          normalAccess: true
        })
      )
    );
  });

  it.each([
    ['staff', { ...model, canManageTeam: true }],
    ['parent', model]
  ])('removes Team Pass sales for %s', async (_label, nextModel) => {
    premiumAccessMocks.usePremiumFeatureAccess.mockReturnValue({ state: 'locked', reason: 'missing-valid-entitlement' });
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(nextModel);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(screen.queryByText('Team Pass')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Buy Team Pass' })).toBeNull();
    expect(publicActionsMocks.openPublicUrl).not.toHaveBeenCalled();
  });

  it('keeps evaluating an existing Team Pass entitlement for paid access', async () => {
    premiumAccessMocks.usePremiumFeatureAccess.mockReturnValue({ state: 'unlocked', reason: 'valid-team-entitlement' });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    await waitFor(() =>
      expect(premiumAccessMocks.usePremiumFeatureAccess).toHaveBeenLastCalledWith(
        expect.objectContaining({
          teamId: 'team-1',
          currentSeasonId: 'summer-2100'
        })
      )
    );
    expect(screen.queryByText('Team Pass')).toBeNull();
  });

  it('refreshes existing premium entitlement state when the app resumes', async () => {
    let refreshOnResume: (() => void) | undefined;
    refreshOnResumeMocks.useRefreshOnResume.mockImplementation((refresh) => {
      refreshOnResume = refresh;
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(premiumAccessMocks.usePremiumFeatureAccess).toHaveBeenLastCalledWith(expect.objectContaining({ refreshVersion: 0 }));

    await act(async () => {
      refreshOnResume?.();
    });

    expect(premiumAccessMocks.usePremiumFeatureAccess).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teamId: 'team-1',
        currentSeasonId: 'summer-2100',
        refreshVersion: 1
      })
    );
  });

  it('loads the extracted MoreTab module once, only after More is selected', async () => {
    const moreTabModule = createDeferred<{ default: (typeof import('./team-detail/MoreTab'))['MoreTab'] }>();
    moreTabLoaderMocks.loadMoreTab.mockReturnValue(moreTabModule.promise);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(moreTabLoaderMocks.loadMoreTab).not.toHaveBeenCalled();
    expect(moreTabRenderMocks.render).not.toHaveBeenCalled();

    const teamTabs = within(screen.getByRole('navigation', { name: 'Team detail sections' }));
    fireEvent.click(teamTabs.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findByRole('heading', { name: 'Team schedule preview' })).toBeTruthy();
    expect(moreTabLoaderMocks.loadMoreTab).not.toHaveBeenCalled();
    expect(moreTabRenderMocks.render).not.toHaveBeenCalled();

    fireEvent.click(teamTabs.getByRole('button', { name: 'More' }));

    expect(await screen.findByRole('status', { name: 'Loading more' })).toBeTruthy();
    expect(moreTabLoaderMocks.loadMoreTab).toHaveBeenCalledTimes(1);

    await act(async () => {
      moreTabModule.resolve({
        default: (props) => {
          moreTabRenderMocks.render(props);
          return <div>Expected More controls</div>;
        }
      });
      await moreTabModule.promise;
    });

    expect(await screen.findByText('Expected More controls')).toBeTruthy();
    await waitFor(() =>
      expect(moreTabRenderMocks.render).toHaveBeenCalledWith(
        expect.objectContaining({
          model: expect.objectContaining({ team: expect.objectContaining({ id: 'team-1' }) }),
          auth,
          staffPermissionsLoading: false,
          staffPermissionsError: ''
        })
      )
    );

    const tabs = within(screen.getByRole('navigation', { name: 'Team detail sections' }));
    fireEvent.click(tabs.getByRole('button', { name: 'Overview' }));
    await waitFor(() => expect(screen.queryByText('Expected More controls')).toBeNull());
    fireEvent.click(tabs.getByRole('button', { name: 'More' }));

    expect(await screen.findByText('Expected More controls')).toBeTruthy();
    expect(moreTabLoaderMocks.loadMoreTab).toHaveBeenCalledTimes(1);
  });

  it('keeps a rejected More import local and retries it with a fresh lazy component', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    moreTabLoaderMocks.loadMoreTab.mockRejectedValueOnce(new Error('More chunk unavailable.')).mockResolvedValueOnce({
      default: () => <div>Recovered More controls</div>
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(await screen.findByRole('alert', { name: 'Screen error' })).toBeTruthy();
    expect(moreTabLoaderMocks.loadMoreTab).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Recovered More controls')).toBeTruthy();
    expect(screen.queryByRole('alert', { name: 'Screen error' })).toBeNull();
    expect(moreTabLoaderMocks.loadMoreTab).toHaveBeenCalledTimes(2);
  });

  it('shows an unavailable state without starting team tools for a rejected saved link', async () => {
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockRejectedValueOnce(new Error('Team not found.'));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Team unavailable')).toBeTruthy();
    expect(screen.getByText('Team not found.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to teams' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Bears' })).toBeNull();
    expect(moreTabLoaderMocks.loadMoreTab).not.toHaveBeenCalled();
    expect(teamDetailServiceMocks.loadParentTeamDetail).not.toHaveBeenCalled();
  });

  it('shows a retryable team detail error state and reloads on retry', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockRejectedValueOnce(new Error('Team detail unavailable.')).mockResolvedValueOnce(model);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Team detail unavailable.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadParentTeamDetail).toHaveBeenCalledTimes(2);
  });

  it('starts the roster import only when selected and reuses it after resolution', async () => {
    const rosterModule = createDeferred<{ default: typeof import('./team-detail/RosterTab').RosterTab }>();
    rosterTabLoaderMocks.loadRosterTab.mockReturnValueOnce(rosterModule.promise);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(rosterTabLoaderMocks.loadRosterTab).not.toHaveBeenCalled();
    expect(screen.queryByText('Player photos, numbers, linked-player shortcuts, and profile drill-in.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /schedule/i }));
    expect(rosterTabLoaderMocks.loadRosterTab).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    expect(screen.getByRole('status', { name: 'Loading roster' })).toBeTruthy();
    expect(rosterTabLoaderMocks.loadRosterTab).toHaveBeenCalledTimes(1);

    const { RosterTab } = await import('./team-detail/RosterTab');
    await act(async () => rosterModule.resolve({ default: RosterTab }));
    expect(await screen.findByText('Player photos, numbers, linked-player shortcuts, and profile drill-in.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /overview/i }));
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    expect(await screen.findByText('Player photos, numbers, linked-player shortcuts, and profile drill-in.')).toBeTruthy();
    expect(rosterTabLoaderMocks.loadRosterTab).toHaveBeenCalledTimes(1);
  });

  it('starts the insights import only when selected and reuses it after resolution', async () => {
    const insightsModule = createDeferred<{ default: typeof import('./team-detail/InsightsTab').InsightsTab }>();
    insightsTabLoaderMocks.loadInsightsTab.mockReturnValueOnce(insightsModule.promise);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadTeamDetailInsights).not.toHaveBeenCalled();
    expect(insightsTabLoaderMocks.loadInsightsTab).not.toHaveBeenCalled();
    expect(screen.queryByText('Team performance')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /schedule/i }));
    expect(insightsTabLoaderMocks.loadInsightsTab).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /insights/i }));
    await waitFor(() => expect(teamDetailServiceMocks.loadTeamDetailInsights).toHaveBeenCalledWith('team-1', auth.user));
    expect(screen.getByRole('status', { name: 'Loading insights' })).toBeTruthy();
    expect(insightsTabLoaderMocks.loadInsightsTab).toHaveBeenCalledTimes(1);

    const { InsightsTab } = await import('./team-detail/InsightsTab');
    await act(async () => insightsModule.resolve({ default: InsightsTab }));
    expect(await screen.findByText('Team performance')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /overview/i }));
    fireEvent.click(screen.getByRole('button', { name: /insights/i }));
    expect(await screen.findByText('Team performance')).toBeTruthy();
    expect(insightsTabLoaderMocks.loadInsightsTab).toHaveBeenCalledTimes(1);
  });

  it('keeps a rejected roster import local and retries it with a fresh lazy component', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rosterTabLoaderMocks.loadRosterTab.mockRejectedValueOnce(new Error('Roster chunk unavailable.'));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(await screen.findByRole('alert', { name: 'Screen error' })).toBeTruthy();
    expect(rosterTabLoaderMocks.loadRosterTab).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Player photos, numbers, linked-player shortcuts, and profile drill-in.')).toBeTruthy();
    expect(screen.queryByRole('alert', { name: 'Screen error' })).toBeNull();
    expect(rosterTabLoaderMocks.loadRosterTab).toHaveBeenCalledTimes(2);
  });

  it('uses the lightweight bootstrap and shares the complete schedule across team tabs', async () => {
    const scheduleEvent = createParentScheduleEvent({
      id: 'game-next',
      title: 'Bears vs Tigers',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000),
      locationDetail: 'Court 2'
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      canManageTeam: true,
      upcomingEvents: [],
      recentResults: [],
      statTrackerConfigs: []
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(createScheduleLoadResult([scheduleEvent], false));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadParentTeamDetailBootstrap).toHaveBeenCalledTimes(1);
    expect(teamDetailServiceMocks.loadParentTeamDetail).not.toHaveBeenCalled();
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /schedule/i }));

    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Bears vs Tigers')).toBeTruthy();
    expect(screen.getByRole('link', { name: /1\s+Upcoming/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review RSVP reminder' })).toBeNull();
    expect(teamDetailServiceMocks.loadParentTeamDetail).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Team detail sections' })).getByRole('button', { name: /overview/i }));

    const nextEventCard = screen.getByRole('link', { name: /Next event/i });
    expect(nextEventCard).toHaveTextContent('Bears vs Tigers');
    expect(nextEventCard).toHaveTextContent('Court 2');
    expect(screen.queryByText('Schedule is clear for now')).toBeNull();
  });

  it('loads the complete targeted schedule before confirming an empty team overview', async () => {
    const scheduleEvent = createParentScheduleEvent({
      id: 'game-next',
      title: 'Bears vs Tigers',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [],
      recentResults: [],
      nextEvent: null,
      statTrackerConfigs: []
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(createScheduleLoadResult([scheduleEvent], false));

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(screen.queryByText('Schedule is clear for now')).toBeNull();
    await waitFor(() =>
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledWith(auth.user, {
        hydrateDetails: false,
        expandStaffPlayers: false,
        targetTeamId: 'team-1',
        includePastGames: true
      })
    );
    const nextEventCard = await screen.findByRole('link', { name: /Next event/i });
    expect(nextEventCard).toHaveTextContent('Bears vs Tigers');
    expect(nextEventCard).toHaveTextContent('Main Gym');
    // #5394: the card shows the start time, not just the date.
    expect(nextEventCard).toHaveTextContent(
      scheduleEvent.date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    );
    expect(screen.getByRole('link', { name: /1\s+Upcoming/ })).toBeTruthy();
    expect(screen.queryByText('Schedule is clear for now')).toBeNull();
  });

  it('confirms a legitimate empty overview only after the targeted schedule completes', async () => {
    const scheduleLoad = createDeferred<ParentScheduleLoadResult>();
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [],
      recentResults: [],
      nextEvent: null
    });
    scheduleServiceMocks.loadParentSchedule.mockReturnValue(scheduleLoad.promise);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Checking schedule…')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadParentTeamDetailBootstrap).toHaveBeenCalledWith('team-1', auth.user, { onOverviewReady: expect.any(Function) });
    expect(screen.queryByText('Schedule is clear for now')).toBeNull();
    expect(screen.getByRole('link', { name: /Upcoming/ })).toHaveTextContent('—');

    await act(async () =>
      scheduleLoad.resolve({
        children: [],
        staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
        events: [],
        isPartial: false
      })
    );

    expect(await screen.findByText('Schedule is clear for now')).toBeTruthy();
    expect(screen.getByRole('link', { name: /0\s+Upcoming/ })).toBeTruthy();
  });

  it('automatically retries a partial-empty first load and recovers the complete overview', async () => {
    const scheduleEvent = createParentScheduleEvent({
      id: 'game-recovered',
      title: 'Recovered schedule game',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [],
      recentResults: [],
      nextEvent: null
    });
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(createScheduleLoadResult([], true))
      .mockResolvedValueOnce(createScheduleLoadResult([scheduleEvent], false));

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    const nextEventCard = await screen.findByRole('link', { name: /Next event/i });
    await waitFor(() => expect(nextEventCard).toHaveTextContent('Recovered schedule game'));
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('link', { name: /1\s+Upcoming/ })).toBeTruthy();
    expect(screen.queryByText('Schedule unavailable')).toBeNull();
    expect(screen.queryByText('Schedule is clear for now')).toBeNull();
  });

  it('expands a partial nonempty bootstrap with an earlier event on the automatic complete retry', async () => {
    const laterDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const earlierDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const laterModelEvent = createTeamDetailEvent({
      id: 'game-later',
      title: 'Later schedule game',
      date: laterDate
    });
    const laterScheduleEvent = createParentScheduleEvent({
      id: 'game-later',
      title: 'Later schedule game',
      date: laterDate
    });
    const earlierScheduleEvent = createParentScheduleEvent({
      id: 'game-earlier',
      title: 'Earlier recovered game',
      date: earlierDate
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [laterModelEvent],
      recentResults: [],
      nextEvent: laterModelEvent
    });
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(createScheduleLoadResult([laterScheduleEvent], true))
      .mockResolvedValueOnce(createScheduleLoadResult([laterScheduleEvent, earlierScheduleEvent], false));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Earlier recovered game')).toBeTruthy();
    expect(screen.getByText('Later schedule game')).toBeTruthy();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('link', { name: /2\s+Upcoming/ })).toBeTruthy();
    expect(screen.queryByText('Team schedule unavailable')).toBeNull();

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Team detail sections' })).getByRole('button', { name: /overview/i }));
    expect(screen.getByRole('link', { name: /Next event/i })).toHaveTextContent('Earlier recovered game');
  });

  it.each([
    [13, 8],
    [3, 3]
  ])('labels preview groups for %i unique upcoming events', async (upcomingCount, shown) => {
    const day = 86400000;
    const now = Date.now();
    const upcoming = Array.from({ length: upcomingCount }, (_, index) =>
      createParentScheduleEvent({ id: 'weekly-series', title: `Upcoming fixture ${index + 1}`, date: new Date(now + (index + 1) * day) })
    );
    const finals = Array.from({ length: 8 }, (_, index) => ({
      ...createParentScheduleEvent({
        id: `final-${index + 1}`,
        title: `Final fixture ${index + 1}`,
        date: new Date(now - (index + 1) * day)
      }),
      status: 'completed',
      homeScore: 57,
      awayScore: 31
    }));
    const events = [
      ...upcoming,
      ...finals,
      { ...upcoming[0], childId: 'another-player' },
      { ...upcoming[0], teamId: 'other-team', title: 'Other team fixture' }
    ];
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(createScheduleLoadResult(events.reverse(), false));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: `Upcoming — showing ${shown} of ${upcomingCount}` })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Recent results — showing 3 of 8' })).toBeTruthy();
    expect(screen.getAllByText(/^Upcoming fixture \d+$/).map((row) => row.textContent)).toEqual(
      Array.from({ length: shown }, (_, index) => `Upcoming fixture ${index + 1}`)
    );
    expect(screen.getAllByText(/^Final fixture \d+$/).map((row) => row.textContent)).toEqual(
      ['Final fixture 1', 'Final fixture 2', 'Final fixture 3']
    );
    expect(screen.queryByText('Other team fixture')).toBeNull();
    expect(screen.getByRole('link', { name: 'View full team schedule' })).toHaveAttribute('href', '/schedule?teamId=team-1');
  });

  it('keeps a live scored game out of recent results even beyond the upcoming display cap', async () => {
    const now = Date.now();
    const earlierEvents = Array.from({ length: 8 }, (_, index) =>
      createParentScheduleEvent({ id: `earlier-${index}`, title: `Earlier fixture ${index}`, date: new Date(now - 3600000) })
    );
    const live = {
      ...createParentScheduleEvent({ id: 'live', title: 'Live fixture', date: new Date(now - 1800000) }),
      liveStatus: 'live',
      homeScore: 12,
      awayScore: 9
    };
    const olderScoredGame = {
      ...createParentScheduleEvent({ id: 'older', title: 'Older fixture', date: new Date(now - 86400000) }),
      homeScore: 42,
      awayScore: 38
    };
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(
      createScheduleLoadResult([...earlierEvents, live, olderScoredGame], false)
    );

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Upcoming — showing 8 of 9' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Recent results — showing 1 of 1' })).toBeTruthy();
    expect(screen.getByText('Older fixture')).toBeTruthy();
    expect(screen.queryByText('Live fixture')).toBeNull();
  });

  it('lets a complete empty schedule replace a stale bootstrap event', async () => {
    const staleEvent = createTeamDetailEvent({
      id: 'game-stale',
      title: 'Stale bootstrap game',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [staleEvent],
      recentResults: [],
      nextEvent: staleEvent
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(createScheduleLoadResult([], false));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('No team events found.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /^(Upcoming|Recent results)/ })).toBeNull();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: /0\s+Upcoming/ })).toBeTruthy();
    expect(screen.queryByText('Stale bootstrap game')).toBeNull();

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Team detail sections' })).getByRole('button', { name: /overview/i }));
    expect(screen.getByText('Schedule is clear for now')).toBeTruthy();
    expect(screen.queryByText('Stale bootstrap game')).toBeNull();
  });

  it('keeps repeated empty loads without an explicit completeness flag retryable', async () => {
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [],
      recentResults: [],
      nextEvent: null
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue({
      children: [],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
      events: []
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Some schedule sources could not be loaded, so this list may be incomplete.')).toBeTruthy();
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('No team events found.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry schedule' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Upcoming/ })).toHaveTextContent('—');

    const tabNavigation = within(screen.getByRole('navigation', { name: 'Team detail sections' }));
    fireEvent.click(tabNavigation.getByRole('button', { name: /overview/i }));
    expect(screen.getByText('Schedule incomplete')).toBeTruthy();
    expect(screen.getByText('Some schedule sources could not be loaded. Open the schedule to retry.')).toBeTruthy();
    expect(screen.queryByText('Schedule is clear for now')).toBeNull();

    const recoveredEvent = createParentScheduleEvent({
      id: 'game-recovered',
      title: 'Recovered complete game',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(createScheduleLoadResult([recoveredEvent], false));
    fireEvent.click(tabNavigation.getByRole('button', { name: /schedule/i }));

    expect(await screen.findByText('Recovered complete game')).toBeTruthy();
    expect(screen.queryByText('Some schedule sources could not be loaded, so this list may be incomplete.')).toBeNull();
    expect(screen.getByRole('link', { name: /1\s+Upcoming/ })).toBeTruthy();
  });

  it('preserves every event from the last complete schedule when a later nonempty refresh stays partial', async () => {
    const eventDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const modelEvent = createTeamDetailEvent({
      id: 'game-known',
      title: 'Known complete game',
      date: eventDate
    });
    const scheduleEvent = createParentScheduleEvent({
      id: 'game-known',
      title: 'Known complete game',
      date: eventDate
    });
    const secondScheduleEvent = createParentScheduleEvent({
      id: 'game-second',
      title: 'Second complete game',
      date: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
    });
    const correctedScheduleEvent = createParentScheduleEvent({
      id: 'game-known',
      title: 'Corrected partial game',
      date: eventDate,
      location: 'Updated field'
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [modelEvent],
      recentResults: [],
      nextEvent: modelEvent
    });
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(createScheduleLoadResult([scheduleEvent, secondScheduleEvent], false))
      .mockResolvedValueOnce(createScheduleLoadResult([scheduleEvent], true))
      .mockResolvedValue(createScheduleLoadResult([correctedScheduleEvent], true));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('link', { name: /2\s+Upcoming/ })).toBeTruthy();
    expect(screen.getByText('Known complete game')).toBeTruthy();
    expect(screen.getByText('Second complete game')).toBeTruthy();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);

    const tabNavigation = within(screen.getByRole('navigation', { name: 'Team detail sections' }));
    fireEvent.click(tabNavigation.getByRole('button', { name: /overview/i }));
    expect(screen.getByRole('link', { name: /Next event/i })).toHaveTextContent('Known complete game');

    fireEvent.click(tabNavigation.getByRole('button', { name: /schedule/i }));
    expect(await screen.findByText('Some schedule sources could not be loaded, so this list may be incomplete.')).toBeTruthy();
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(3));
    expect(screen.getByText('Corrected partial game')).toBeTruthy();
    expect(screen.queryByText('Known complete game')).toBeNull();
    expect(screen.getByText('Updated field')).toBeTruthy();
    expect(screen.getByText('Second complete game')).toBeTruthy();
    expect(screen.getByRole('link', { name: /2\s+Upcoming/ })).toBeTruthy();
    expect(screen.queryByText('No team events found.')).toBeNull();

    fireEvent.click(tabNavigation.getByRole('button', { name: /overview/i }));
    expect(screen.getByRole('link', { name: /Next event/i })).toHaveTextContent('Known complete game');
    expect(screen.queryByText('Schedule is clear for now')).toBeNull();
  });

  it.each([false, true])('reconciles rescheduled database games by ID while preserving imported occurrences (cancelled=%s)', async (cancelled) => {
    const eventDate = new Date(Date.now() + 86400000);
    const original = createParentScheduleEvent({ id: 'game-moved', title: 'Original appointment', date: eventDate, isDbGame: true });
    const interim = { ...original, title: 'Interim appointment', date: new Date(eventDate.getTime() + 86400000) };
    const latest = { ...original, title: 'Latest appointment', date: new Date(eventDate.getTime() + 2 * 86400000), isCancelled: cancelled, status: cancelled ? 'cancelled' : 'scheduled' };
    const firstOccurrence = createParentScheduleEvent({ id: 'calendar-series', title: 'First imported occurrence', date: eventDate, isDbGame: false });
    const secondOccurrence = { ...firstOccurrence, title: 'Second imported occurrence', date: new Date(eventDate.getTime() + 86400000) };
    const recovered = { ...original, title: 'Recovered appointment', date: new Date(eventDate.getTime() + 3 * 86400000) };
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({ ...model, upcomingEvents: [createTeamDetailEvent({ id: original.id, title: 'Stale bootstrap appointment', date: eventDate, isDbGame: true })], recentResults: [], nextEvent: null });
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(createScheduleLoadResult([original, firstOccurrence, secondOccurrence], false))
      .mockResolvedValueOnce(createScheduleLoadResult([interim], true))
      .mockResolvedValueOnce(createScheduleLoadResult([latest], true))
      .mockResolvedValue(createScheduleLoadResult([recovered], false));
    render(<MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}><Routes><Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('Original appointment')).toBeTruthy();
    const tabs = within(screen.getByRole('navigation', { name: 'Team detail sections' }));
    fireEvent.click(tabs.getByRole('button', { name: /overview/i }));
    fireEvent.click(tabs.getByRole('button', { name: /schedule/i }));
    await screen.findByText('Some schedule sources could not be loaded, so this list may be incomplete.');
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('Original appointment')).toBeNull();
    expect(screen.queryByText('Stale bootstrap appointment')).toBeNull();
    expect(screen.queryByText('Interim appointment')).toBeNull();
    if (cancelled) expect(screen.queryByText('Latest appointment')).toBeNull();
    else expect(screen.getByText('Latest appointment')).toBeTruthy();
    expect(screen.getByText('First imported occurrence')).toBeTruthy();
    expect(screen.getByText('Second imported occurrence')).toBeTruthy();
    expect(screen.getByRole('link', { name: /3\s+Upcoming/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry schedule' }));
    expect(await screen.findByText('Recovered appointment')).toBeTruthy();
    expect(screen.queryByText('First imported occurrence')).toBeNull();
    expect(screen.queryByText('Second imported occurrence')).toBeNull();
    expect(screen.getByRole('link', { name: /1\s+Upcoming/ })).toBeTruthy();
  });

  it('ignores out-of-order schedule results and errors after the team route changes', async () => {
    const staleTeamOneLoad = createDeferred<ParentScheduleLoadResult>();
    const staleTeamOneError = createDeferred<ParentScheduleLoadResult>();
    const staleTeamOneEvent = createParentScheduleEvent({
      id: 'game-stale-team-one',
      title: 'Stale Bears game',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    const teamTwoEvent = createParentScheduleEvent({
      id: 'game-team-two',
      title: 'Current Tigers game',
      date: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      teamId: 'team-2',
      teamName: 'Tigers'
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockImplementation(async (requestedTeamId: string) => ({
      ...model,
      team: {
        ...model.team,
        id: requestedTeamId,
        name: requestedTeamId === 'team-2' ? 'Tigers' : 'Bears'
      },
      upcomingEvents: [],
      recentResults: [],
      nextEvent: null
    }));
    let teamOneLoadCount = 0;
    scheduleServiceMocks.loadParentSchedule.mockImplementation((_user: unknown, options: { targetTeamId?: string }) => {
      if (options.targetTeamId === 'team-1') {
        teamOneLoadCount += 1;
        return teamOneLoadCount === 1 ? staleTeamOneLoad.promise : staleTeamOneError.promise;
      }
      return Promise.resolve(createScheduleLoadResult([teamTwoEvent], false));
    });

    const router = createMemoryRouter([{ path: '/teams/:teamId', element: <TeamDetail auth={auth} /> }], {
      initialEntries: ['/teams/team-1']
    });
    render(<RouterProvider router={router} />);

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /schedule/i }));
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2));

    await act(async () => {
      await router.navigate('/teams/team-2');
    });

    expect(await screen.findByRole('heading', { name: 'Tigers' })).toBeTruthy();
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(3));
    const nextEventCard = await screen.findByRole('link', { name: /Next event/i });
    await waitFor(() => expect(nextEventCard).toHaveTextContent('Current Tigers game'));

    await act(async () => {
      staleTeamOneLoad.resolve(createScheduleLoadResult([staleTeamOneEvent], false));
      staleTeamOneError.reject(new Error('Stale Bears schedule failure'));
      await Promise.resolve();
    });

    expect(screen.getByRole('heading', { name: 'Tigers' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Next event/i })).toHaveTextContent('Current Tigers game');
    expect(screen.getByRole('link', { name: /1\s+Upcoming/ })).toBeTruthy();
    expect(screen.queryByText('Stale Bears game')).toBeNull();
    expect(screen.queryByText('Stale Bears schedule failure')).toBeNull();
    expect(screen.queryByText('Schedule unavailable')).toBeNull();
  });

  it('hydrates overview collections before rendering the default team hub stats', async () => {
    const nextEvent = {
      id: 'game-next',
      title: 'Bears vs Tigers',
      type: 'game',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000),
      location: 'Main Gym',
      opponent: 'Tigers',
      status: 'scheduled',
      liveStatus: '',
      visibility: 'public',
      isPrivate: false,
      isPublic: true,
      shareable: true,
      publicCalendar: true,
      homeScore: null,
      awayScore: null,
      isCancelled: false,
      statTrackerConfigId: '',
      statTrackerConfigLabel: 'No config assigned',
      statTrackerConfigBaseType: '',
      statTrackerConfigExists: false,
      statTrackerConfigIsBasketball: false
    };
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [nextEvent],
      recentResults: [
        {
          id: 'game-final',
          title: 'Bears vs Wolves',
          type: 'game',
          date: new Date(Date.now() - 24 * 60 * 60 * 1000),
          location: 'Main Gym',
          opponent: 'Wolves',
          status: 'completed',
          liveStatus: 'completed',
          visibility: 'public',
          isPrivate: false,
          isPublic: true,
          shareable: true,
          publicCalendar: true,
          homeScore: 60,
          awayScore: 55,
          isCancelled: false,
          statTrackerConfigId: '',
          statTrackerConfigLabel: 'No config assigned',
          statTrackerConfigBaseType: '',
          statTrackerConfigExists: false,
          statTrackerConfigIsBasketball: false
        }
      ],
      nextEvent,
      counts: { games: 2, practices: 0, completedGames: 1 }
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(
      createScheduleLoadResult(
        [
          createParentScheduleEvent({
            id: nextEvent.id,
            title: nextEvent.title,
            date: nextEvent.date,
            isDbGame: true
          })
        ],
        false
      )
    );

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(await screen.findByText(/Bears vs Tigers/i)).toBeTruthy();
    expect(teamDetailServiceMocks.loadParentTeamDetailBootstrap).toHaveBeenCalledTimes(1);
    expect(teamDetailServiceMocks.loadParentTeamDetail).not.toHaveBeenCalled();
  });

  it('links team overview summary stats and cards to their matching workflows', async () => {
    const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      upcomingEvents: [
        {
          id: 'game-next',
          title: 'Bears vs Tigers',
          type: 'game',
          date: futureDate,
          location: 'Main Gym',
          opponent: 'Tigers',
          status: 'scheduled',
          liveStatus: '',
          visibility: 'public',
          isPrivate: false,
          isPublic: true,
          shareable: true,
          publicCalendar: true,
          homeScore: null,
          awayScore: null,
          isCancelled: false,
          statTrackerConfigId: '',
          statTrackerConfigLabel: 'No config assigned',
          statTrackerConfigBaseType: '',
          statTrackerConfigExists: false,
          statTrackerConfigIsBasketball: false
        }
      ],
      nextEvent: {
        id: 'game-next',
        title: 'Bears vs Tigers',
        type: 'game',
        date: futureDate,
        location: 'Main Gym',
        opponent: 'Tigers',
        status: 'scheduled',
        liveStatus: '',
        visibility: 'public',
        isPrivate: false,
        isPublic: true,
        shareable: true,
        publicCalendar: true,
        homeScore: null,
        awayScore: null,
        isCancelled: false,
        statTrackerConfigId: '',
        statTrackerConfigLabel: 'No config assigned',
        statTrackerConfigBaseType: '',
        statTrackerConfigExists: false,
        statTrackerConfigIsBasketball: false
      }
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(
      createScheduleLoadResult(
        [
          createParentScheduleEvent({
            id: 'game-next',
            title: 'Bears vs Tigers',
            date: futureDate,
            isDbGame: true
          })
        ],
        false
      )
    );

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /4-2\s+Record/ }).getAttribute('href')).toBe('/schedule?teamId=team-1&filter=recent-results');
    expect(screen.getByRole('link', { name: /1\s+Roster/ }).getAttribute('href')).toBe('/teams/team-1?tab=roster');
    expect((await screen.findByRole('link', { name: /1\s+Upcoming/ })).getAttribute('href')).toBe('/teams/team-1?tab=schedule');
    expect(screen.getByRole('link', { name: /Season record \(2100\)/ }).getAttribute('href')).toBe(
      '/schedule?teamId=team-1&filter=recent-results'
    );
    expect(screen.getByRole('link', { name: /Next event/ }).getAttribute('href')).toBe('/schedule?teamId=team-1');
    expect(screen.getByRole('link', { name: /Roster size/ }).getAttribute('href')).toBe('/teams/team-1?tab=roster');
  });

  it('uses singular wording when the team has one completed game', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      record: { label: '1-0', wins: 1, losses: 0, ties: 0, gamesPlayed: 1, winPercentage: 100 }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('1 completed game · 100%')).toBeTruthy();
    expect(screen.queryByText('1 completed games · 100%')).toBeNull();
  });

  it('surfaces authoritative schedule failures on the schedule tab and lets users retry', async () => {
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [],
      recentResults: [],
      statTrackerConfigs: []
    });
    scheduleServiceMocks.loadParentSchedule.mockRejectedValueOnce(new Error('Schedule load failed.')).mockResolvedValueOnce({
      children: [],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
      events: [
        {
          eventKey: 'team-1:game-next',
          id: 'game-next',
          teamId: 'team-1',
          teamName: 'Bears',
          title: 'Bears vs Tigers',
          type: 'game',
          date: new Date(Date.now() + 24 * 60 * 60 * 1000),
          location: 'Main Gym',
          opponent: 'Tigers',
          childId: '',
          childName: '',
          isDbGame: true,
          status: 'scheduled',
          homeScore: null,
          awayScore: null,
          isCancelled: false,
          assignments: [],
          openAssignmentCount: 0
        }
      ],
      isPartial: false
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Schedule load failed.')).toBeTruthy();
    expect(screen.queryByText('No team events found.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry schedule' }));

    expect(await screen.findByText('Bears vs Tigers')).toBeTruthy();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
  });

  it('shows loaded events with a partial-data notice when the authoritative schedule stays partial (#5318)', async () => {
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [],
      recentResults: [],
      statTrackerConfigs: []
    });
    const event = createParentScheduleEvent({
      id: 'game-next',
      title: 'Bears vs Tigers',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(createScheduleLoadResult([event], true));

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Bears vs Tigers')).toBeTruthy();
    expect(screen.getByText('Some schedule sources could not be loaded, so this list may be incomplete.')).toBeTruthy();
    expect(screen.queryByText('Team schedule unavailable')).toBeNull();
    expect(screen.queryByText('No team events found.')).toBeNull();
    expect(screen.getByRole('heading', { name: /^Upcoming$/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /showing .* of/ })).toBeNull();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledWith(auth.user, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      targetTeamId: 'team-1',
      includePastGames: true
    });

    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(createScheduleLoadResult([event], false));
    fireEvent.click(screen.getByRole('button', { name: 'Retry schedule' }));
    expect(await screen.findByRole('heading', { name: 'Upcoming — showing 1 of 1' })).toBeTruthy();
    expect(screen.queryByText(/Some schedule sources could not be loaded/)).toBeNull();
  });

  it('renders before the overview arrives and keeps the complete schedule authoritative (#5533)', async () => {
    const base = { ...model, upcomingEvents: [], recentResults: [], nextEvent: null };
    const schedule = createDeferred<ParentScheduleLoadResult>();
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue(base);
    scheduleServiceMocks.loadParentSchedule.mockReturnValue(schedule.promise);
    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    const { onOverviewReady } = teamDetailServiceMocks.loadParentTeamDetailBootstrap.mock.calls[0][2];
    const event = createTeamDetailEvent({ id: 'fallback-practice', title: 'Fallback practice', date: new Date(Date.now() + 86400000) });
    act(() => onOverviewReady(base, { upcomingEvents: [event], recentResults: [], nextEvent: event }));
    expect(await screen.findByText('Fallback practice')).toBeTruthy();
    await act(async () => schedule.resolve({ children: [], events: [], isPartial: false }));
    expect(screen.queryByText('Fallback practice')).toBeNull();
  });

  it('shows the bootstrap overview events on the schedule tab while the targeted load is still pending (#5318)', async () => {
    const modelEvent = createTeamDetailEvent({
      id: 'game-next',
      title: 'Bears vs Tigers',
      date: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    teamDetailServiceMocks.loadParentTeamDetailBootstrap.mockResolvedValue({
      ...model,
      upcomingEvents: [modelEvent],
      recentResults: [],
      statTrackerConfigs: []
    });
    const scheduleLoad = createDeferred<ParentScheduleLoadResult>();
    scheduleServiceMocks.loadParentSchedule.mockReturnValue(scheduleLoad.promise);

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Bears vs Tigers')).toBeTruthy();
    expect(screen.getByText('Loading the complete team schedule…')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /^Upcoming$/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /showing .* of/ })).toBeNull();
    expect(screen.queryByText('No team events found.')).toBeNull();

    scheduleLoad.reject(new Error('Schedule load failed'));
    expect(await screen.findByText('Team schedule unavailable')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /^Upcoming$/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /showing .* of/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry schedule' })).toBeTruthy();
  });

  it('retries a retryable RSVP reminder preview failure from the shared error state', async () => {
    const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const managedModel = {
      ...model,
      canManageTeam: true,
      upcomingEvents: [
        {
          id: 'game-next',
          title: 'Bears vs Tigers',
          type: 'game',
          date: futureDate,
          location: 'Main Gym',
          opponent: 'Tigers',
          status: 'scheduled',
          isCancelled: false,
          isDbGame: true,
          homeScore: null,
          awayScore: null,
          statTrackerConfigId: '',
          statTrackerConfigExists: false,
          statTrackerConfigLabel: 'No stat config',
          statTrackerConfigIsBasketball: false
        }
      ]
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(
      createScheduleLoadResult(
        [
          createParentScheduleEvent({
            id: 'game-next',
            title: 'Bears vs Tigers',
            date: futureDate,
            isDbGame: true
          })
        ],
        false
      )
    );
    scheduleServiceMocks.loadPreview.mockRejectedValueOnce(new Error('Reminder preview temporarily unavailable.')).mockResolvedValueOnce({
      missingPlayerCount: 0,
      eligibleEmailCount: 0,
      emailRecipientCount: 0,
      chatRecipientCount: 0,
      skippedPlayers: []
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Bears vs Tigers')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review RSVP reminder' }));

    expect(await screen.findByText('Reminder preview temporarily unavailable.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry reminder preview' }));

    expect(await screen.findByText('All player RSVPs are in.')).toBeTruthy();
    expect(scheduleServiceMocks.loadPreview).toHaveBeenCalledTimes(2);
  });

  it('does not offer database RSVP reminders for imported calendar events', async () => {
    const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      canManageTeam: true,
      upcomingEvents: [
        {
          id: 'imported-practice',
          title: 'Bears Practice',
          type: 'practice',
          date: futureDate,
          location: 'Soccer Complex',
          locationDetail: 'Field 7 NE',
          opponent: 'TBD',
          status: 'scheduled',
          isCancelled: false,
          isDbGame: false,
          homeScore: null,
          awayScore: null,
          statTrackerConfigId: '',
          statTrackerConfigExists: false,
          statTrackerConfigLabel: 'No stat config',
          statTrackerConfigIsBasketball: false
        }
      ]
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(
      createScheduleLoadResult(
        [
          createParentScheduleEvent({
            id: 'imported-practice',
            title: 'Bears Practice',
            date: futureDate,
            location: 'Soccer Complex',
            type: 'practice',
            opponent: null,
            isDbGame: false
          })
        ],
        false
      )
    );

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=schedule']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Bears Practice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review RSVP reminder' })).toBeNull();
  });

  it('does not reload team detail when the auth object identity changes but the signed-in user does not', async () => {
    const initialAuth: AuthState = { ...auth, user: { ...auth.user! } as AuthState['user'] };
    const nextAuth: AuthState = { ...auth, user: { ...auth.user! } as AuthState['user'] };
    const view = render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={initialAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadParentTeamDetail).toHaveBeenCalledTimes(1);

    view.rerender(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={nextAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadParentTeamDetail).toHaveBeenCalledTimes(1);
  });

  it('drives team tabs from the route search state', async () => {
    const managedModel = { ...model, canManageTeam: true };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    const router = createMemoryRouter(
      [
        {
          path: '/teams/:teamId',
          element: <TeamDetail auth={auth} />
        }
      ],
      { initialEntries: ['/teams/team-1?tab=roster'] }
    );

    render(<RouterProvider router={router} />);

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    const tabNav = screen.getByTestId('team-detail-tab-nav');
    expect(tabNav.classList.contains('team-detail-tab-nav')).toBe(true);
    expect(tabNav.classList.contains('sticky')).toBe(true);
    expect(tabNav.classList.contains('top-24')).toBe(true);
    expect(tabNav.querySelectorAll('button')).toHaveLength(5);
    const tabControls = within(tabNav);
    expect(tabControls.getByRole('button', { name: /roster/i }).getAttribute('aria-pressed')).toBe('true');
    expect((await screen.findAllByText('Add player')).length).toBeGreaterThan(0);
    expect(router.state.location.search).toBe('?tab=roster');
    vi.mocked(window.scrollTo).mockClear();

    fireEvent.click(tabControls.getByRole('button', { name: /schedule/i }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=schedule'));
    expect(tabControls.getByRole('button', { name: /schedule/i }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' }));
    vi.mocked(window.scrollTo).mockClear();

    fireEvent.click(tabControls.getByRole('button', { name: 'More' }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=more'));
    expect(tabControls.getByRole('button', { name: 'More' }).getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByText('Stat tracker configs')).toBeTruthy();
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' }));
    vi.mocked(window.scrollTo).mockClear();

    fireEvent.click(tabControls.getByRole('button', { name: /overview/i }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(tabControls.getByRole('button', { name: /overview/i }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' }));
  });

  it('defers insights until the Insights tab is selected', async () => {
    const router = createMemoryRouter([{ path: '/teams/:teamId', element: <TeamDetail auth={auth} /> }], {
      initialEntries: ['/teams/team-1']
    });

    render(<RouterProvider router={router} />);

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(teamDetailServiceMocks.loadTeamDetailInsights).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /insights/i }));
    await waitFor(() => expect(teamDetailServiceMocks.loadTeamDetailInsights).toHaveBeenCalledWith('team-1', auth.user));
    expect(teamDetailServiceMocks.loadTeamDetailInsights).toHaveBeenCalledTimes(1);
  });

  it('reuses an in-flight insights load when the tab is left and reselected', async () => {
    const insights = createDeferred<any>();
    teamDetailServiceMocks.loadTeamDetailInsights.mockReturnValue(insights.promise);
    const router = createMemoryRouter([{ path: '/teams/:teamId', element: <TeamDetail auth={auth} /> }], {
      initialEntries: ['/teams/team-1?tab=insights']
    });

    render(<RouterProvider router={router} />);

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    await waitFor(() => expect(teamDetailServiceMocks.loadTeamDetailInsights).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /overview/i }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
    fireEvent.click(screen.getByRole('button', { name: /insights/i }));
    expect(teamDetailServiceMocks.loadTeamDetailInsights).toHaveBeenCalledTimes(1);

    insights.resolve({ leaderboards: [], trackingSummaries: [], teamAnalytics: model.teamAnalytics });

    expect(await screen.findByText('Team performance appears after a completed game has a final score.')).toBeTruthy();
    expect(screen.queryByText('Loading team performance…')).toBeNull();
  });

  it('renders team performance metrics and accessible score graphs in Insights', async () => {
    const teamAnalytics: any = {
      seasonLabel: '2026',
      completedGameCount: 3,
      recentWins: 1,
      recentLosses: 1,
      recentTies: 1,
      averagePointsFor: 2.3,
      averagePointsAgainst: 2,
      scoreDifferential: 1,
      recentForm: [
        {
          id: 'game-1',
          date: new Date('2026-03-01'),
          dateLabel: 'Mar 1',
          seasonLabel: '2026',
          opponent: 'Bears',
          pointsFor: 4,
          pointsAgainst: 1,
          differential: 3,
          result: 'W' as const
        },
        {
          id: 'game-2',
          date: new Date('2026-03-02'),
          dateLabel: 'Mar 2',
          seasonLabel: '2026',
          opponent: 'Cats',
          pointsFor: 1,
          pointsAgainst: 3,
          differential: -2,
          result: 'L' as const
        },
        {
          id: 'game-3',
          date: new Date('2026-03-03'),
          dateLabel: 'Mar 3',
          seasonLabel: '2026',
          opponent: 'Owls',
          pointsFor: 2,
          pointsAgainst: 2,
          differential: 0,
          result: 'T' as const
        }
      ],
      progression: [
        {
          id: 'game-1',
          date: new Date('2026-03-01'),
          dateLabel: 'Mar 1',
          seasonLabel: '2026',
          opponent: 'Bears',
          pointsFor: 4,
          pointsAgainst: 1,
          differential: 3,
          result: 'W' as const
        },
        {
          id: 'game-2',
          date: new Date('2026-03-02'),
          dateLabel: 'Mar 2',
          seasonLabel: '2026',
          opponent: 'Cats',
          pointsFor: 1,
          pointsAgainst: 3,
          differential: -2,
          result: 'L' as const
        },
        {
          id: 'game-3',
          date: new Date('2026-03-03'),
          dateLabel: 'Mar 3',
          seasonLabel: '2026',
          opponent: 'Owls',
          pointsFor: 2,
          pointsAgainst: 2,
          differential: 0,
          result: 'T' as const
        }
      ],
      availableSeasons: ['2026', '2025'],
      seasons: [
        {
          seasonLabel: '2025',
          completedGameCount: 1,
          recentWins: 1,
          recentLosses: 0,
          recentTies: 0,
          averagePointsFor: 5,
          averagePointsAgainst: 0,
          scoreDifferential: 5,
          recentForm: [
            {
              id: 'older-game',
              date: new Date('2025-10-01'),
              dateLabel: 'Oct 1',
              seasonLabel: '2025',
              opponent: 'Foxes',
              pointsFor: 5,
              pointsAgainst: 0,
              differential: 5,
              result: 'W' as const
            }
          ],
          progression: [
            {
              id: 'older-game',
              date: new Date('2025-10-01'),
              dateLabel: 'Oct 1',
              seasonLabel: '2025',
              opponent: 'Foxes',
              pointsFor: 5,
              pointsAgainst: 0,
              differential: 5,
              result: 'W' as const
            }
          ]
        }
      ]
    };
    teamDetailServiceMocks.loadTeamDetailInsights.mockResolvedValue({
      leaderboards: [],
      trackingSummaries: [],
      teamAnalytics,
      rosterStatistics: {
        seasonLabel: '2026',
        availableSeasons: ['2026', '2025'],
        unavailableSeasons: [],
        seasons: [
          {
            seasonLabel: '2026',
            columns: [{ id: 'pts', label: 'PTS' }],
            rows: [
              { playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', values: { pts: { value: 12, formattedValue: '12' } } }
            ]
          },
          {
            seasonLabel: '2025',
            columns: [{ id: 'pts', label: 'PTS' }],
            rows: [{ playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', values: { pts: { value: 4, formattedValue: '4' } } }]
          }
        ]
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=insights']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Team performance')).toBeTruthy();
    expect((await screen.findAllByText('2.3')).length).toBeGreaterThan(0);
    expect(screen.getByText('Game-by-game scoring')).toBeTruthy();
    expect(screen.getByText('Season pulse')).toBeTruthy();
    expect(screen.getByLabelText('W against Bears, 4 to 1')).toBeTruthy();
    expect(screen.getByLabelText('Mar 2 against Cats: 1 point for and 3 points against')).toBeTruthy();
    expect(screen.getByText('Roster statistics')).toBeTruthy();
    expect(await screen.findByText('12')).toBeTruthy();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['2026', '2025']);
    fireEvent.change(screen.getByLabelText('Season'), { target: { value: '2025' } });
    expect(await screen.findByText('Positive margin: +5 points per game')).toBeTruthy();
    expect(screen.getByLabelText('W against Foxes, 5 to 0')).toBeTruthy();
    expect(await screen.findByText('4')).toBeTruthy();
  });

  it('renders an unavailable state instead of zero totals when season aggregation fails', async () => {
    const teamAnalytics = {
      ...model.teamAnalytics,
      seasonLabel: '2026',
      availableSeasons: ['2026'],
      seasons: []
    };
    teamDetailServiceMocks.loadTeamDetailInsights.mockResolvedValue({
      leaderboards: [],
      trackingSummaries: [],
      teamAnalytics,
      rosterStatistics: {
        seasonLabel: '2026',
        availableSeasons: ['2026', '2025'],
        unavailableSeasons: ['2026'],
        seasons: [
          {
            seasonLabel: '2025',
            columns: [{ id: 'pts', label: 'PTS' }],
            rows: [
              { playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', values: { pts: { value: 99, formattedValue: '99' } } }
            ],
            diamond: {
              hasDiamond: true,
              pending: false,
              sourceRevisions: [10],
              requestedStatVisibility: 'manager-internal',
              statVisibility: 'manager-internal',
              privateStatsStatus: 'complete',
              publicStatsStatus: 'complete'
            }
          }
        ]
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=insights']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Statistics for the 2026 season could not be loaded.')).toBeTruthy();
    expect(screen.queryByRole('cell', { name: '99' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export internal CSV' })).toBeNull();
  });

  it('renders Diamond partial roster values as observed and not-collected values as em dashes', async () => {
    const teamAnalytics = {
      ...model.teamAnalytics,
      seasonLabel: '2026',
      availableSeasons: ['2026'],
      seasons: []
    };
    teamDetailServiceMocks.loadTeamDetailInsights.mockResolvedValue({
      leaderboards: [],
      trackingSummaries: [],
      teamAnalytics,
      rosterStatistics: {
        seasonLabel: '2026',
        availableSeasons: ['2026'],
        unavailableSeasons: [],
        seasons: [
          {
            seasonLabel: '2026',
            columns: [
              { id: 'h', label: 'H' },
              { id: 'sb', label: 'SB' },
              { id: 'era', label: 'ERA' }
            ],
            rows: [
              {
                playerId: 'player-1',
                playerName: 'Pat Star',
                playerNumber: '9',
                values: {
                  h: { value: 0, formattedValue: '0', available: true, observed: false, status: 'complete' },
                  sb: { value: 2, formattedValue: '2', available: true, observed: true, status: 'partial' },
                  era: { value: null, formattedValue: '—', available: false, observed: false, status: 'not_collected' }
                }
              }
            ],
            diamond: {
              hasDiamond: true,
              pending: true,
              sourceRevisions: [14],
              requestedStatVisibility: 'manager-internal',
              statVisibility: 'public',
              privateStatsStatus: 'unavailable',
              publicStatsStatus: 'unavailable'
            }
          }
        ]
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=insights']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Diamond scorebook stats · Public · Read only')).toBeTruthy();
    expect(screen.getByText('Internal stats are unavailable. Public projection status: Unavailable. Refresh to retry.')).toBeTruthy();
    expect(screen.queryByText(/showing the complete public projection/i)).toBeNull();
    expect(screen.getByText('Observed')).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Not collected' })).toHaveTextContent('—');
    expect(screen.getByText('Source revisions: 14')).toBeTruthy();
  });

  it('links canonical Insights participants but never links or exposes projected-only IDs', async () => {
    const teamAnalytics = {
      ...model.teamAnalytics,
      seasonLabel: '2026',
      availableSeasons: ['2026'],
      seasons: []
    };
    teamDetailServiceMocks.loadTeamDetailInsights.mockResolvedValue({
      leaderboards: [
        {
          id: 'h',
          label: 'Hits',
          leaders: [
            {
              playerId: 'player-1',
              playerName: 'Canonical Player',
              playerNumber: '7',
              photoUrl: null,
              rank: 1,
              formattedValue: '2'
            },
            {
              playerId: 'manual:private-source-id',
              playerName: 'Manual Guest',
              playerNumber: '44',
              photoUrl: null,
              canOpenProfile: false,
              rank: 2,
              formattedValue: '1'
            }
          ]
        }
      ],
      trackingSummaries: [],
      teamAnalytics,
      rosterStatistics: {
        seasonLabel: '2026',
        availableSeasons: ['2026'],
        unavailableSeasons: [],
        seasons: [
          {
            seasonLabel: '2026',
            columns: [{ id: 'h', label: 'H' }],
            rows: [
              {
                playerId: 'player-1',
                playerName: 'Canonical Player',
                playerNumber: '7',
                values: { h: { value: 2, formattedValue: '2' } }
              },
              {
                playerId: 'manual:private-source-id',
                playerName: 'Manual Guest',
                playerNumber: '44',
                canOpenProfile: false,
                values: { h: { value: 1, formattedValue: '1' } }
              }
            ],
            diamond: {
              hasDiamond: true,
              pending: false,
              sourceRevisions: [8],
              requestedStatVisibility: 'public',
              statVisibility: 'public',
              privateStatsStatus: 'not-requested',
              publicStatsStatus: 'complete'
            }
          }
        ]
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=insights']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Open Canonical Player profile' })).toHaveLength(2));
    const canonicalLinks = screen.getAllByRole('link', { name: 'Open Canonical Player profile' });
    canonicalLinks.forEach((link) => expect(link).toHaveAttribute('href', '/players/team-1/player-1'));
    expect(screen.queryByRole('link', { name: 'Open Manual Guest profile' })).toBeNull();
    expect(document.querySelector('a[href*="manual"]')).toBeNull();
    expect(document.body).not.toHaveTextContent('manual:private-source-id');
    expect(screen.getAllByText('#44 Manual Guest')).toHaveLength(2);
  });

  it('renders an explicit team performance empty state in Insights', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=insights']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Team performance appears after a completed game has a final score.')).toBeTruthy();
  });

  it('opens player detail when the roster row surface is clicked', async () => {
    const router = createMemoryRouter(
      [
        { path: '/teams/:teamId', element: <TeamDetail auth={auth} /> },
        { path: '/players/:teamId/:playerId', element: <div>Player profile opened</div> }
      ],
      { initialEntries: ['/teams/team-1?tab=roster'] }
    );

    render(<RouterProvider router={router} />);
    const row = await screen.findByTestId('roster-player-row');
    fireEvent.click(row);

    expect(await screen.findByText('Player profile opened')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/players/team-1/player-1');
  });

  it('shows age classification to staff and suppresses it for non-managers', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValueOnce({
      ...model,
      canManageTeam: true,
      players: [{ ...model.players[0], ageClassification: 'Grade 6' }]
    });
    const staffRouter = createMemoryRouter([{ path: '/teams/:teamId', element: <TeamDetail auth={auth} /> }], {
      initialEntries: ['/teams/team-1?tab=roster']
    });
    render(<RouterProvider router={staffRouter} />);
    expect(await screen.findByText('Grade 6 · Guard')).toHaveTextContent('Guard');

    cleanup();
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValueOnce({
      ...model,
      players: [{ ...model.players[0], ageClassification: 'Grade 6' }]
    });
    const parentRouter = createMemoryRouter([{ path: '/teams/:teamId', element: <TeamDetail auth={auth} /> }], {
      initialEntries: ['/teams/team-1?tab=roster']
    });
    render(<RouterProvider router={parentRouter} />);
    expect(await screen.findByTestId('roster-player-row')).toBeTruthy();
    expect(screen.queryByText('Grade 6')).toBeNull();
    expect(screen.getByText('Guard')).toBeVisible();
  });

  it('steps back to team overview before leaving the team hub', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/teams',
          element: <div>Teams list</div>
        },
        {
          path: '/teams/:teamId',
          element: <TeamDetail auth={auth} />
        }
      ],
      { initialEntries: ['/teams', '/teams/team-1', '/teams/team-1?tab=roster'], initialIndex: 2 }
    );

    render(<RouterProvider router={router} />);

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /roster/i }).getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      await router.navigate(-1);
    });

    await waitFor(() => expect(router.state.location.pathname).toBe('/teams/team-1'));
    expect(router.state.location.search).toBe('');
    expect(screen.getByRole('button', { name: /overview/i }).getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      await router.navigate(-1);
    });

    await waitFor(() => expect(router.state.location.pathname).toBe('/teams'));
    expect(await screen.findByText('Teams list')).toBeTruthy();
  });

  it('wins the final scroll position after ScrollRestoration restores a POP entry', async () => {
    let scrollYValue = 0;
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const scrollTo = vi.fn((optionsOrX: ScrollToOptions | number, y?: number) => {
      scrollYValue = typeof optionsOrX === 'number' ? Number(y || 0) : Number(optionsOrX.top || 0);
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollYValue });
    Object.defineProperty(window, 'pageYOffset', { configurable: true, get: () => scrollYValue });
    Object.defineProperty(window, 'scrollTo', { configurable: true, value: scrollTo });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const frameId = nextFrameId++;
      frames.set(frameId, callback);
      return frameId;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((frameId) => {
      frames.delete(frameId);
    });
    const flushFrames = async () => {
      const pendingFrames = Array.from(frames.values());
      frames.clear();
      pendingFrames.forEach((callback) => callback(performance.now()));
      await Promise.resolve();
    };
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <>
              <ScrollRestoration />
              <Outlet />
            </>
          ),
          children: [
            { path: 'teams/:teamId', element: <TeamDetail auth={auth} /> },
            { path: 'players/:teamId/:playerId', element: <div>Player profile</div> }
          ]
        }
      ],
      { initialEntries: ['/teams/team-1?tab=roster'] }
    );

    render(<RouterProvider router={router} />);
    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    await act(flushFrames);
    await act(flushFrames);

    window.scrollTo({ top: 1600, behavior: 'auto' });
    await act(async () => {
      await router.navigate('/players/team-1/player-1');
    });
    expect(await screen.findByText('Player profile')).toBeTruthy();
    await act(flushFrames);
    expect(scrollYValue).toBe(0);

    const callsBeforePop = scrollTo.mock.calls.length;
    await act(async () => {
      await router.navigate(-1);
    });
    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    await act(flushFrames);
    await act(flushFrames);

    expect(scrollTo.mock.calls.slice(callsBeforePop)).toEqual([[{ top: 1600, left: 0, behavior: 'auto' }], [{ top: 0, behavior: 'auto' }]]);
    expect(scrollYValue).toBe(0);
  });

  it('renders native standings rows with the current team highlight and expandable overflow', async () => {
    const standingsRows = [
      { rank: 1, team: 'Lions', w: 8, l: 1, t: 0, points: 16 },
      { rank: 2, team: 'Tigers', w: 7, l: 2, t: 0, points: 14 },
      { rank: 3, team: 'Wolves', w: 6, l: 3, t: 0, points: 12 },
      { rank: 4, team: 'Hawks', w: 5, l: 4, t: 0, points: 10 },
      { rank: 5, team: 'Falcons', w: 4, l: 5, t: 0, points: 8 },
      { rank: 6, team: 'Bears', w: 3, l: 6, t: 0, points: 6 }
    ];
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      standings: {
        enabled: true,
        label: 'Points table',
        rows: standingsRows,
        currentRow: standingsRows[5]
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Rank' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Record' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'PTS' })).toBeTruthy();
    expect(screen.getByText('Lions')).toBeTruthy();
    expect(screen.queryByText('Falcons')).toBeNull();
    const currentTeamCell = screen.getAllByText('Bears').find((element) => element.tagName === 'TD');
    expect(currentTeamCell).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 1 more team' })).toBeTruthy();

    const currentTeamRow = currentTeamCell?.closest('tr');
    expect(currentTeamRow?.getAttribute('aria-current')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more team' }));
    expect(await screen.findByText('Falcons')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show fewer teams' })).toBeTruthy();
  });

  it('shows win percentage as the standings context column when the standings label is win percentage', async () => {
    const standingsRows = [
      { rank: 1, team: 'Lions', w: 8, l: 1, t: 0, points: 16, winPct: 0.889 },
      { rank: 2, team: 'Bears', w: 6, l: 3, t: 0, points: 12, winPct: 0.667 }
    ];
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      standings: {
        enabled: true,
        label: 'Win percentage',
        rows: standingsRows,
        currentRow: standingsRows[1]
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'PCT' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'PTS' })).toBeNull();
    expect(screen.getByText('0.667')).toBeTruthy();
  });

  it('falls back to the external league page when native standings rows are unavailable', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    const leagueLinks = screen.getAllByRole('link', { name: 'League page' });
    expect(leagueLinks.some((link) => link.getAttribute('href') === 'https://league.example.test/standings')).toBe(true);
    expect(screen.getByText('Open the league page for current standings.')).toBeTruthy();
  });

  it('lets team staff deactivate and reactivate players from the roster tab', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail
      .mockResolvedValueOnce(managedModel)
      .mockResolvedValueOnce({
        ...managedModel,
        players: [],
        inactivePlayers: [managedModel.inactivePlayers[0], { ...managedModel.players[0], active: false }]
      })
      .mockResolvedValueOnce(managedModel);
    // #5312: the confirm step must be the in-app dialog, never a native
    // window.confirm() (which can be auto-dismissed and swallow the click).
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));

    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));

    const deactivateDialog = await screen.findByRole('dialog', { name: 'Deactivate Pat Star?' });
    expect(
      within(deactivateDialog).getByText(
        'Linked parents may lose access to this team, including history, until the player is reactivated or parent scope is repaired.'
      )
    ).toBeTruthy();
    fireEvent.click(within(deactivateDialog).getByRole('button', { name: 'Deactivate' }));

    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(teamDetailServiceMocks.deactivateRosterPlayerForApp).toHaveBeenCalledWith('team-1', 'player-1'));
    expect(await screen.findByText('Pat Star deactivated.')).toBeTruthy();
    expect(await screen.findByText('Inactive roster')).toBeTruthy();

    const reactivateButtons = await screen.findAllByRole('button', { name: 'Reactivate' });
    fireEvent.click(reactivateButtons[0]);

    const reactivateDialog = await screen.findByRole('dialog', { name: 'Reactivate Sam Bench?' });
    fireEvent.click(within(reactivateDialog).getByRole('button', { name: 'Reactivate' }));

    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(teamDetailServiceMocks.reactivateRosterPlayerForApp).toHaveBeenCalledWith('team-1', 'player-2'));
    expect(await screen.findByText('Sam Bench reactivated.')).toBeTruthy();
  });

  it('cancels a roster deactivate from the in-app dialog without writing (#5312)', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValueOnce(managedModel);
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));

    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));

    const dialog = await screen.findByRole('dialog', { name: 'Deactivate Pat Star?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(teamDetailServiceMocks.deactivateRosterPlayerForApp).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the native add-player form only for team managers', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    expect(screen.queryByRole('button', { name: 'Add player' })).toBeNull();

    cleanup();
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      canManageTeam: true
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    expect(await screen.findByRole('button', { name: 'Add player' })).toBeTruthy();
  });

  it('lets team staff add a player from the native roster tab and refreshes the roster', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValueOnce(managedModel).mockResolvedValueOnce({
      ...managedModel,
      players: [
        ...managedModel.players,
        { id: 'player-2', name: 'Alex New', number: '14', photoUrl: null, position: '', isLinked: false, active: true }
      ]
    });
    teamDetailServiceMocks.loadRosterFieldDefinitionsForApp.mockResolvedValue([
      {
        key: 'grad_year',
        label: 'Grad Year',
        type: 'menu',
        section: '',
        required: false,
        options: [{ value: '2028', label: '2028' }],
        description: '',
        visibility: 'team',
        active: true,
        sortOrder: 1
      }
    ]);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add player' }));
    expect(screen.getByText("Add a player to this team's roster.")).toBeTruthy();
    expect(screen.queryByText(/legacy roster editor/i)).toBeNull();

    await waitFor(() => expect(teamDetailServiceMocks.loadRosterFieldDefinitionsForApp).toHaveBeenCalledWith('team-1', auth.user));
    fireEvent.change(screen.getByPlaceholderText('Player name'), { target: { value: 'Alex New' } });
    fireEvent.change(screen.getByPlaceholderText('Optional'), { target: { value: '14' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Grad Year' }), { target: { value: '2028' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save player' }));

    await waitFor(() =>
      expect(teamDetailServiceMocks.addRosterPlayerForApp).toHaveBeenCalledWith('team-1', auth.user, {
        name: 'Alex New',
        number: '14',
        photoFile: null,
        rosterFieldValues: {
          grad_year: '2028'
        }
      })
    );
    await waitFor(() => expect(teamDetailServiceMocks.loadParentTeamDetail).toHaveBeenCalledTimes(2));
    const status = await screen.findByText('Alex New added to roster.');
    expect(status.closest('[role="status"]')?.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByRole('link', { name: '2 Roster' })).toBeInTheDocument();
    expect(screen.getAllByTestId('roster-player-row').some((row) => within(row).queryByText(/Alex New/))).toBe(true);
  });

  it('keeps the confirmed player and header count when an older roster refresh finishes late', async () => {
    const managedModel = { ...model, canManageTeam: true };
    const olderRefresh = createDeferred<typeof managedModel>();
    const deactivatedModel = {
      ...managedModel,
      players: [],
      inactivePlayers: [...managedModel.inactivePlayers, { ...managedModel.players[0], active: false }]
    };
    teamDetailServiceMocks.loadParentTeamDetail
      .mockResolvedValueOnce(managedModel)
      .mockReturnValueOnce(olderRefresh.promise)
      .mockResolvedValueOnce({
        ...deactivatedModel,
        players: [{ ...managedModel.players[0], id: 'player-new', name: 'New Player', isLinked: false }]
      });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    const dialog = await screen.findByRole('dialog', { name: 'Deactivate Pat Star?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(teamDetailServiceMocks.loadParentTeamDetail).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'Add player' }));
    fireEvent.change(screen.getByPlaceholderText('Player name'), { target: { value: 'New Player' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save player' }));

    function expectConfirmedRoster() {
      const activeRows = screen.getAllByTestId('roster-player-row');
      expect(activeRows).toHaveLength(1);
      expect(activeRows[0]).toHaveTextContent('New Player');
      expect(activeRows[0]).not.toHaveTextContent('Pat Star');
      expect(screen.getByRole('link', { name: '1 Roster' })).toBeInTheDocument();
    }

    expect(await screen.findByText('New Player added to roster.')).toBeInTheDocument();
    expectConfirmedRoster();

    await act(async () => olderRefresh.resolve(deactivatedModel));

    expect(screen.getByText('Pat Star deactivated.')).toBeInTheDocument();
    expectConfirmedRoster();
  });

  it('warns before adding a player whose jersey number is already on the active roster (#5365)', async () => {
    const managedModel = { ...model, canManageTeam: true };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadRosterFieldDefinitionsForApp.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add player' }));
    fireEvent.change(screen.getByPlaceholderText('Player name'), { target: { value: 'Alex New' } });
    fireEvent.change(screen.getByPlaceholderText('Optional'), { target: { value: ' 9 ' } });

    expect(screen.getByRole('alert')).toHaveTextContent('#9 is already worn by Pat Star.');

    fireEvent.click(screen.getByRole('button', { name: 'Save player' }));
    expect(teamDetailServiceMocks.addRosterPlayerForApp).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Select Save player again to keep the duplicate.');

    fireEvent.click(screen.getByRole('button', { name: 'Save player' }));
    await waitFor(() => expect(teamDetailServiceMocks.addRosterPlayerForApp).toHaveBeenCalledTimes(1));
  });

  it('adds a player with an unused jersey number without a duplicate warning', async () => {
    const managedModel = { ...model, canManageTeam: true };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadRosterFieldDefinitionsForApp.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add player' }));
    fireEvent.change(screen.getByPlaceholderText('Player name'), { target: { value: 'Alex New' } });
    fireEvent.change(screen.getByPlaceholderText('Optional'), { target: { value: '90' } });

    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save player' }));
    await waitFor(() => expect(teamDetailServiceMocks.addRosterPlayerForApp).toHaveBeenCalledTimes(1));
  });

  it('closes and refreshes after a player is created even when its photo reports a partial-save warning', async () => {
    const managedModel = { ...model, canManageTeam: true };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValueOnce(managedModel).mockResolvedValueOnce({
      ...managedModel,
      players: [
        ...managedModel.players,
        { id: 'player-2', name: 'Alex New', number: '14', photoUrl: null, position: '', isLinked: false, active: true }
      ]
    });
    teamDetailServiceMocks.addRosterPlayerForApp.mockResolvedValueOnce({
      playerId: 'player-2',
      player: { name: 'Alex New', number: '14', photoUrl: null, photoPath: null, profile: { customFields: {} } },
      photoWarning: 'Player was added, but the photo upload failed: storage unavailable'
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add player' }));
    fireEvent.change(screen.getByPlaceholderText('Player name'), { target: { value: 'Alex New' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save player' }));

    expect(await screen.findByText('Player was added, but the photo upload failed: storage unavailable')).toBeTruthy();
    await waitFor(() => expect(teamDetailServiceMocks.loadParentTeamDetail).toHaveBeenCalledTimes(2));
    expect(screen.queryByPlaceholderText('Player name')).toBeNull();
  });

  it('opens bulk roster import in a new team-scoped AI chat instead of rendering a second importer', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
          <Route path="/ai" element={<div>AI chat destination</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(await screen.findByText('Bulk roster import')).toBeTruthy();
    expect(screen.queryByLabelText('Roster text or AI instructions')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm roster import' })).toBeNull();

    const launchLink = screen.getByRole('link', { name: 'Start roster import' });
    const href = launchLink.getAttribute('href') || '';
    const context = parsePrivateAiLaunchContext(href.slice(href.indexOf('?')));
    expect(context).toEqual({
      newChat: true,
      intent: 'roster-import',
      teamId: 'team-1',
      teamName: 'Bears',
      prompt: buildPrivateAiLaunchPrompt('roster-import', 'Bears')
    });

    fireEvent.click(launchLink);
    expect(await screen.findByText('AI chat destination')).toBeTruthy();
  });

  it('shows the group banner and a separate logo on the signed-in team page', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      team: { ...model.team, photoUrl: 'https://example.test/logo.png', bannerUrl: 'https://example.test/group.jpg' }
    });
    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByAltText('Bears team banner')).toHaveAttribute('src', 'https://example.test/group.jpg');
    expect(screen.getByAltText('Bears logo')).toHaveAttribute('src', 'https://example.test/logo.png');
  });

  it('uses descriptive alt text for team and roster photos', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      team: {
        ...model.team,
        photoUrl: 'https://cdn.example.test/team.jpg'
      },
      players: [{ ...model.players[0], photoUrl: 'https://cdn.example.test/player.jpg' }]
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByAltText('Bears team photo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    expect(await screen.findByAltText('Pat Star player photo')).toBeTruthy();
  });

  it('clears roster invite and tracking loading states after deferred roster loads finish', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    const inviteLoad = createDeferred<unknown[]>();
    const trackingLoad = createDeferred<unknown[]>();
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamRosterParentInvites.mockReturnValue(inviteLoad.promise);
    teamDetailServiceMocks.loadTeamTrackingAdmin.mockReturnValue(trackingLoad.promise);

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Loading parent invite status…')).toBeTruthy();
    expect(await screen.findByText('Loading tracking items…')).toBeTruthy();

    inviteLoad.resolve([]);
    trackingLoad.resolve([]);

    await waitFor(() => {
      expect(screen.queryByText('Loading parent invite status…')).toBeNull();
      expect(screen.queryByText('Loading tracking items…')).toBeNull();
    });
    expect(screen.getByText('No tracking items found.')).toBeTruthy();
  });

  it('renders multiple tracking items with completion badges and lets staff manage statuses from the roster tab', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamTrackingAdmin
      .mockResolvedValueOnce([
        {
          id: 'item-1',
          name: 'Waiver',
          description: 'Signed form',
          visibility: 'public',
          status: 'active',
          active: true,
          archived: false,
          completionSummary: { total: 1, complete: 0, incomplete: 1 },
          playerStatuses: [{ playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', photoUrl: null, complete: false }]
        },
        {
          id: 'item-2',
          name: 'Jersey',
          description: '',
          visibility: 'private',
          status: 'active',
          active: true,
          archived: false,
          completionSummary: { total: 1, complete: 1, incomplete: 0 },
          playerStatuses: [{ playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', photoUrl: null, complete: true }]
        }
      ])
      .mockResolvedValueOnce([
        {
          id: 'item-1',
          name: 'Waiver',
          description: 'Signed form',
          visibility: 'public',
          status: 'active',
          active: true,
          archived: false,
          completionSummary: { total: 1, complete: 1, incomplete: 0 },
          playerStatuses: [{ playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', photoUrl: null, complete: true }]
        }
      ])
      .mockResolvedValueOnce([
        {
          id: 'item-1',
          name: 'Waiver',
          description: 'Signed form',
          visibility: 'public',
          status: 'active',
          active: true,
          archived: false,
          completionSummary: { total: 1, complete: 1, incomplete: 0 },
          playerStatuses: [{ playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', photoUrl: null, complete: true }]
        }
      ])
      .mockResolvedValueOnce([]);

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(await screen.findByText('Tracking items')).toBeTruthy();
    expect(await screen.findByText('Waiver')).toBeTruthy();
    expect(await screen.findByText('Jersey')).toBeTruthy();
    expect(screen.getByText('0/1 done')).toBeTruthy();
    expect(screen.getByText('1/1 done')).toBeTruthy();
    await waitFor(() => expect(teamDetailServiceMocks.loadTeamTrackingAdmin).toHaveBeenCalledWith('team-1', auth.user));

    fireEvent.click(screen.getByRole('button', { name: 'Show players (1) for Waiver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() =>
      expect(teamDetailServiceMocks.setPlayerTrackingStatusForApp).toHaveBeenCalledWith(
        'team-1',
        auth.user,
        'item-1',
        expect.objectContaining({ id: 'player-1', number: '9' }),
        true
      )
    );
    expect(await screen.findByText('Pat Star marked done for Waiver.')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Medical release form'), { target: { value: 'Jersey check' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create item' }));
    await waitFor(() =>
      expect(teamDetailServiceMocks.saveTeamTrackingItemForApp).toHaveBeenCalledWith(
        'team-1',
        auth.user,
        {
          name: 'Jersey check',
          description: '',
          visibility: 'private',
          status: 'active'
        },
        undefined
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const archiveDialog = await screen.findByRole('dialog', { name: 'Archive Waiver?' });
    fireEvent.click(within(archiveDialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(teamDetailServiceMocks.archiveTeamTrackingItemForApp).toHaveBeenCalledWith('team-1', auth.user, 'item-1'));
  });

  it('bounds initial large roster and tracking matrix rows while keeping summaries visible', async () => {
    const largePlayers = Array.from({ length: 120 }, (_, index) => ({
      id: `player-${index + 1}`,
      name: `Player ${index + 1}`,
      number: String(index + 1),
      photoUrl: null,
      position: 'Player',
      isLinked: index === 0,
      active: true
    }));
    const inactivePlayers = Array.from({ length: 12 }, (_, index) => ({
      id: `inactive-${index + 1}`,
      name: `Inactive ${index + 1}`,
      number: String(index + 1),
      photoUrl: null,
      position: 'Player',
      isLinked: false,
      active: false
    }));
    const trackingItems = Array.from({ length: 8 }, (_, itemIndex) => ({
      id: `item-${itemIndex + 1}`,
      name: `Checklist ${itemIndex + 1}`,
      description: '',
      visibility: 'public' as const,
      status: 'active' as const,
      active: true,
      archived: false,
      completionSummary: { total: 120, complete: itemIndex, incomplete: 120 - itemIndex },
      playerStatuses: largePlayers.map((player, playerIndex) => ({
        playerId: player.id,
        playerName: player.name,
        playerNumber: player.number,
        photoUrl: null,
        complete: playerIndex < itemIndex
      }))
    }));
    teamDetailServiceMocks.loadParentTeamDetail.mockImplementation(async (teamId: string) => ({
      ...model,
      team: {
        ...model.team,
        id: teamId,
        name: teamId === 'team-2' ? 'Tigers' : model.team.name
      },
      canManageTeam: true,
      players: largePlayers,
      inactivePlayers,
      linkedPlayers: [largePlayers[0]]
    }));
    teamDetailServiceMocks.loadTeamTrackingAdmin.mockResolvedValue(trackingItems);

    const router = createMemoryRouter([{ path: '/teams/:teamId', element: <TeamDetail auth={auth} /> }], {
      initialEntries: ['/teams/team-1?tab=roster']
    });
    render(<RouterProvider router={router} />);

    expect(await screen.findByText('120 active')).toBeTruthy();
    expect(await screen.findByText('Checklist 8')).toBeTruthy();
    expect(screen.getAllByTestId('roster-player-row')).toHaveLength(rosterRenderLimits.activePlayers);
    expect(screen.queryAllByLabelText(/^Recipient email for /)).toHaveLength(0);
    expect(screen.queryAllByTestId('parent-invite-editor')).toHaveLength(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'Manage invite' })[0]);
    expect(screen.getAllByTestId('parent-invite-editor')).toHaveLength(1);
    expect(screen.getAllByLabelText(/^Recipient email for /)).toHaveLength(1);
    expect(screen.getAllByTestId('inactive-roster-player-row')).toHaveLength(rosterRenderLimits.inactivePlayers);
    expect(screen.queryAllByTestId('tracking-status-row')).toHaveLength(0);
    expect(screen.getAllByText(/\/120 done$/)).toHaveLength(8);
    expect(
      screen.getAllByTestId('roster-player-row').length +
        screen.getAllByTestId('inactive-roster-player-row').length +
        screen.queryAllByTestId('tracking-status-row').length
    ).toBeLessThan(80);

    fireEvent.click(screen.getByRole('button', { name: 'Show 32 more active players' }));
    expect(screen.getAllByTestId('roster-player-row')).toHaveLength(64);
    expect(screen.getAllByTestId('inactive-roster-player-row')).toHaveLength(rosterRenderLimits.inactivePlayers);

    fireEvent.click(screen.getByRole('button', { name: 'Show 4 more inactive players' }));
    expect(screen.getAllByTestId('roster-player-row')).toHaveLength(64);
    expect(screen.getAllByTestId('inactive-roster-player-row')).toHaveLength(12);

    expect(screen.getByRole('button', { name: 'Show players (120) for Checklist 8' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show players (120) for Checklist 1' }));

    expect(await screen.findAllByTestId('tracking-status-row')).toHaveLength(rosterRenderLimits.trackingStatuses);
    expect(screen.getAllByRole('button', { name: 'Open' })).toHaveLength(rosterRenderLimits.trackingStatuses);
    expect(screen.getByRole('button', { name: 'Show 24 more statuses for Checklist 1' })).toBeTruthy();

    await act(async () => {
      await router.navigate('/teams/team-2?tab=roster');
    });

    expect(await screen.findByRole('heading', { name: 'Tigers' })).toBeTruthy();
    expect(screen.getAllByTestId('roster-player-row')).toHaveLength(rosterRenderLimits.activePlayers);
    expect(screen.getAllByTestId('inactive-roster-player-row')).toHaveLength(rosterRenderLimits.inactivePlayers);
    expect(screen.queryAllByTestId('tracking-status-row')).toHaveLength(0);
    expect(screen.queryAllByTestId('parent-invite-editor')).toHaveLength(0);
    expect(screen.queryAllByLabelText(/^Recipient email for /)).toHaveLength(0);
  }, 15_000);

  it('links staff to the native awards studio from the team more tab', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      canManageTeam: true
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    expect((await screen.findByRole('link', { name: /edit team/i })).getAttribute('href')).toBe('/teams/team-1/edit');
    expect((await screen.findByRole('link', { name: /awards studio/i })).getAttribute('href')).toBe('/teams/team-1/certificates');
  });

  it('links staff to the native drill library from the team more tab', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      canManageTeam: true
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    expect((await screen.findByText('Drill library')).closest('a')?.getAttribute('href')).toBe('/teams/team-1/drills');
  });

  function renderSettings() {
    const managed = {
      ...model,
      canManageTeam: true,
      statTrackerConfigs: [
        {
          id: 'saved',
          name: 'Rates',
          columns: ['Rate', 'PTS'],
          columnNames: ['Rate', 'PTS'],
          statDefinitions: [
            { id: 'rate', formula: 'PTS/3', label: 'New Rate', precision: 0 },
            { id: 'hidden', scope: 'team' }
          ],
          assignedUpcomingGames: []
        }
      ]
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managed);
    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );
    return managed;
  }

  it('keeps valid column actions and lets a corrected edit commit once even if refresh fails', async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Column changes keep the original formula.')).toBeTruthy();
    fireEvent.click(screen.getAllByText('Down')[0]);
    const save = screen.getByRole('button', { name: 'Save config' });
    const first = screen.getAllByLabelText('Label')[0];
    fireEvent.change(first, { target: { value: 'Hidden' } });
    save.focus();
    fireEvent.click(save);
    expect(screen.getByText('Check the stat configuration before saving.')).toBeTruthy();
    expect(document.activeElement).toBe(save);
    expect(teamDetailServiceMocks.updateStatTrackerConfigForApp).not.toHaveBeenCalled();
    fireEvent.change(first, { target: { value: 'Points' } });
    teamDetailServiceMocks.loadParentTeamDetail.mockRejectedValueOnce(Error('offline'));
    fireEvent.click(save);
    expect(await screen.findByText('Config saved. Reload to refresh the list.')).toBeTruthy();
    expect(screen.queryByText('Save config')).toBeNull();
    expect(screen.getByText('Rates')).toBeTruthy();
    expect(teamDetailServiceMocks.updateStatTrackerConfigForApp).toHaveBeenCalledTimes(1);
    expect(teamDetailServiceMocks.updateStatTrackerConfigForApp).toHaveBeenCalledWith('team-1', 'saved', auth.user, {
      name: 'Rates',
      baseType: 'Custom',
      columns: ['Points', 'Rate'],
      statDefinitions: [
        expect.objectContaining({ id: 'pts' }),
        expect.objectContaining({ formula: 'PTS/3', precision: 0 }),
        expect.objectContaining({ id: 'hidden' })
      ]
    });
  });

  it.each(['list', 'staff'])('retires only the acknowledged form across a held %s read', async (step) => {
    const managed = renderSettings();
    const write = createDeferred<string>();
    const read = createDeferred<any>();
    fireEvent.click(await screen.findByRole('button', { name: 'Create config' }));
    fireEvent.change(screen.getByLabelText('Preset library'), { target: { value: 'basketball' } });
    fireEvent.click(screen.getByText('Apply preset'));
    const submit = screen.getByRole('button', { name: 'Create config' });
    const create = teamDetailServiceMocks.createStatTrackerConfigForApp;
    create.mockRejectedValueOnce(Error('Disconnected')).mockReturnValueOnce(write.promise);
    fireEvent.click(submit);
    expect(await screen.findByText('Disconnected')).toBeTruthy();
    const loader = step === 'list' ? teamDetailServiceMocks.loadParentTeamDetail : teamDetailServiceMocks.loadTeamStaffPermissions;
    loader.mockReturnValueOnce(read.promise);
    const before = loader.mock.calls.length;
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(create).toHaveBeenCalledTimes(2);
    await act(async () => write.resolve('new'));
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(before + 1));
    expect(screen.queryByLabelText('Preset library')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const input = screen.getAllByLabelText('Label')[0];
    input.focus();
    await act(async () => {
      if (step === 'list') read.resolve({ ...managed, statTrackerConfigs: [] });
      else read.reject(Error('offline'));
    });
    expect(document.activeElement).toBe(input);
    expect(screen.getByText('Rates')).toBeTruthy();
    expect(screen.queryByText(/Stat config created|Reload to refresh/)).toBeNull();
  });

  it.each(['account', 'team', 'tab'])('keeps an older submission out of a replacement after changing %s', async (scope) => {
    const create = teamDetailServiceMocks.createStatTrackerConfigForApp;
    const old = createDeferred<string>();
    const current = createDeferred<string>();
    create.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const load = teamDetailServiceMocks.loadParentTeamDetail;
    load.mockImplementation(async (id) => ({ ...model, team: { ...model.team, id }, canManageTeam: true }));
    const path = '/teams/team-1?tab=more';
    const next = scope === 'team' ? '/teams/team-2?tab=more' : path;
    const viewFor = (session: AuthState) => (
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={session} />} />
        </Routes>
      </MemoryRouter>
    );
    const router = createMemoryRouter([{ path: '/teams/:teamId', element: <TeamDetail auth={auth} /> }], { initialEntries: [path] });
    const view = render(scope === 'account' ? viewFor(auth) : <RouterProvider router={router} />);
    async function submit() {
      fireEvent.click(await screen.findByRole('button', { name: 'Create config' }, { timeout: 5000 }));
      fireEvent.change(screen.getByLabelText('Preset library'), { target: { value: 'basketball' } });
      fireEvent.click(screen.getByText('Apply preset'));
      const button = screen.getByRole('button', { name: 'Create config' });
      fireEvent.click(button);
      return button as HTMLButtonElement;
    }
    await submit();
    if (scope === 'account') {
      view.rerender(viewFor({ ...auth, user: { ...auth.user!, uid: 'next' } }));
    } else {
      if (scope === 'tab') await act(async () => router.navigate('/teams/team-1'));
      await act(async () => router.navigate(next));
    }
    const button = await submit();
    const count = load.mock.calls.length;
    if (scope === 'account') {
      await act(async () => current.resolve('current'));
      expect(await screen.findByText('Stat config created.')).toBeTruthy();
      await act(async () => old.reject(Error('obsolete')));
      expect(screen.queryByText('obsolete')).toBeNull();
      expect(screen.getByText('Stat config created.')).toBeTruthy();
    } else {
      await act(async () => old.resolve('retired'));
      expect(button.disabled).toBe(true);
      expect(load).toHaveBeenCalledTimes(count);
      await act(async () => current.resolve('current'));
    }
    expect(await screen.findByText('Stat config created.')).toBeTruthy();
    expect(load).toHaveBeenLastCalledWith(scope === 'team' ? 'team-2' : 'team-1', expect.anything(), {
      includeDeferredData: false,
      savedConfigId: 'current'
    });
  });

  it('keeps a committed create retired without an ID or after a staff failure', async () => {
    renderSettings();
    const create = teamDetailServiceMocks.createStatTrackerConfigForApp;
    for (const id of ['', 'saved']) {
      fireEvent.click(await screen.findByRole('button', { name: 'Create config' }));
      fireEvent.change(screen.getByLabelText('Preset library'), { target: { value: 'basketball' } });
      fireEvent.click(screen.getByText('Apply preset'));
      create.mockResolvedValueOnce(id);
      if (id) teamDetailServiceMocks.loadTeamStaffPermissions.mockRejectedValueOnce(Error('offline'));
      const count = teamDetailServiceMocks.loadParentTeamDetail.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Create config' }));
      expect(await screen.findByText('Config saved. Reload to refresh the list.')).toBeTruthy();
      expect(screen.queryByLabelText('Preset library')).toBeNull();
      expect(teamDetailServiceMocks.loadParentTeamDetail).toHaveBeenCalledTimes(count + Number(Boolean(id)));
    }
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('lets staff create a stat config from a preset and edit an existing config in the app', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true,
      statTrackerConfigs: [
        {
          id: 'config-1',
          name: 'Soccer Standard',
          baseType: 'Soccer',
          isBasketball: false,
          columnCount: 5,
          columnNames: ['GOALS', 'SHOTS', 'SHOTS_ON_TARGET', 'ASSISTS', 'SAVES'],
          columns: ['GOALS', 'SHOTS', 'SHOTS_ON_TARGET', 'ASSISTS', 'SAVES'],
          statDefinitions: [
            {
              id: 'goals',
              label: 'GOALS',
              acronym: 'GOALS',
              type: 'base',
              group: 'Attack',
              scope: 'player',
              visibility: 'public',
              format: 'number',
              precision: 0,
              rankingOrder: 'desc',
              topStat: true
            },
            {
              id: 'shots',
              label: 'SHOTS',
              acronym: 'SHOTS',
              type: 'base',
              group: 'General',
              scope: 'player',
              visibility: 'public',
              format: 'number',
              precision: 0,
              rankingOrder: 'desc',
              topStat: false
            }
          ],
          assignedUpcomingGames: []
        }
      ]
    };
    teamDetailServiceMocks.loadParentTeamDetail
      .mockResolvedValueOnce({ ...managedModel, statTrackerConfigs: [] })
      .mockResolvedValueOnce(managedModel)
      .mockResolvedValueOnce(managedModel);

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Create config' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create config' }));
    fireEvent.change(screen.getByLabelText('Preset library'), { target: { value: 'basketball' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply preset' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create config' }));

    await waitFor(() =>
      expect(teamDetailServiceMocks.createStatTrackerConfigForApp).toHaveBeenCalledWith(
        'team-1',
        auth.user,
        expect.objectContaining({
          name: 'Basketball Standard',
          baseType: 'Basketball',
          columns: ['PTS', 'REB', 'AST', 'FGM', 'FGA', 'TO']
        })
      )
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const labelInputs = screen.getAllByPlaceholderText('PTS');
    fireEvent.change(labelInputs[0], { target: { value: 'Goals' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save config' }));

    await waitFor(() =>
      expect(teamDetailServiceMocks.updateStatTrackerConfigForApp).toHaveBeenCalledWith(
        'team-1',
        'config-1',
        auth.user,
        expect.objectContaining({
          name: 'Soccer Standard',
          baseType: 'Soccer',
          columns: ['Goals', 'SHOTS', 'SHOTS_ON_TARGET', 'ASSISTS', 'SAVES'],
          statDefinitions: expect.arrayContaining([expect.objectContaining({ id: 'goals', label: 'Goals', acronym: 'Goals' })])
        })
      )
    );
  });

  it('selects Softball manually and from a preset, then shows it on the saved card and in Edit', async () => {
    const managedModel = { ...model, canManageTeam: true };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.createStatTrackerConfigForApp.mockImplementationOnce(
      async (_teamId, _user, payload: StatTrackerConfigPayload) => {
        teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
          ...managedModel,
          statTrackerConfigs: [{
            ...payload,
            id: 'config-new',
            isBasketball: false,
            columnCount: payload.columns.length,
            columnNames: payload.columns,
            assignedUpcomingGames: []
          }]
        });
        return 'config-new';
      }
    );

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Create config' }));
    const baseSport = (screen.getByRole('combobox', { name: 'Base sport' }) as HTMLSelectElement);
    expect(baseSport.value).toBe('Custom');
    fireEvent.change(baseSport, { target: { value: 'Softball' } });
    expect(baseSport.value).toBe('Softball');
    fireEvent.change(baseSport, { target: { value: 'Baseball' } });
    expect(baseSport.value).toBe('Baseball');

    fireEvent.change(screen.getByLabelText('Preset library'), { target: { value: 'softball' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply preset' }));
    expect(baseSport.value).toBe('Softball');
    fireEvent.click(screen.getByRole('button', { name: 'Create config' }));

    expect(await screen.findByText('Stat config created.')).toBeTruthy();
    expect(teamDetailServiceMocks.createStatTrackerConfigForApp).toHaveBeenCalledWith(
      'team-1', auth.user, expect.objectContaining({ name: 'Softball Standard', baseType: 'Softball' })
    );
    expect(screen.getByText('Softball')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByRole('combobox', { name: 'Base sport' }) as HTMLSelectElement).value).toBe('Softball');
  });

  it('preserves the sport when renaming a legacy Softball config and saves an explicit sport change', async () => {
    const legacyConfig = {
      id: 'config-legacy',
      name: 'Legacy stats',
      baseType: 'Softball',
      isBasketball: false,
      columnCount: 2,
      columnNames: ['AB', 'H'],
      columns: ['AB', 'H'],
      statDefinitions: [],
      assignedUpcomingGames: []
    };
    const managedModel = { ...model, canManageTeam: true, statTrackerConfigs: [legacyConfig] };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.updateStatTrackerConfigForApp.mockImplementationOnce(
      async (_teamId, _id, _user, payload: StatTrackerConfigPayload) => {
        teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
          ...managedModel,
          statTrackerConfigs: [{ ...legacyConfig, ...payload }]
        });
      }
    );

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect((screen.getByRole('combobox', { name: 'Base sport' }) as HTMLSelectElement).value).toBe('Softball');
    fireEvent.change(screen.getByRole('textbox', { name: 'Config name' }), { target: { value: 'Renamed stats' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save config' }));

    expect(await screen.findByText('Stat config saved.')).toBeTruthy();
    expect(screen.getByText('Renamed stats')).toBeTruthy();
    expect(screen.getByText('Softball')).toBeTruthy();
    expect(teamDetailServiceMocks.updateStatTrackerConfigForApp).toHaveBeenNthCalledWith(
      1, 'team-1', 'config-legacy', auth.user,
      expect.objectContaining({ name: 'Renamed stats', baseType: 'Softball', columns: ['AB', 'H'] })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const baseSport = (screen.getByRole('combobox', { name: 'Base sport' }) as HTMLSelectElement);
    expect(baseSport.value).toBe('Softball');
    fireEvent.change(baseSport, { target: { value: 'Baseball' } });
    expect(baseSport.value).toBe('Baseball');
    fireEvent.click(screen.getByRole('button', { name: 'Save config' }));

    expect(await screen.findByText('Stat config saved.')).toBeTruthy();
    expect(teamDetailServiceMocks.updateStatTrackerConfigForApp).toHaveBeenNthCalledWith(
      2, 'team-1', 'config-legacy', auth.user,
      expect.objectContaining({ name: 'Renamed stats', baseType: 'Baseball', columns: ['AB', 'H'] })
    );
  });

  it('hides the registration provider card when the team has no registration source', async () => {
    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Team links')).toBeTruthy();
    expect(screen.queryByText('Registration provider')).toBeNull();
  });

  it('shows registration provider context and copies id values when a provider is configured', async () => {
    const { copyPublicText } = await import('../lib/publicActions');
    vi.mocked(copyPublicText).mockResolvedValue('copied');
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      team: {
        ...model.team,
        registrationProvider: [
          { label: 'Provider', value: 'LeagueApps' },
          { label: 'Provider team ID', value: 'provider-team-7', copyable: true }
        ]
      }
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=more']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Registration provider')).toBeTruthy();
    expect(screen.getByText('This team syncs registrations from an external provider.')).toBeTruthy();
    expect(screen.getByText('LeagueApps')).toBeTruthy();
    expect(screen.getByText('provider-team-7')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy Provider' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copy Provider team ID' }));

    await waitFor(() => expect(copyPublicText).toHaveBeenCalledWith('provider-team-7'));
    expect(await screen.findByText('Provider team ID copied.')).toBeTruthy();
  });

  it('loads roster invite summaries only once per roster visit when the result is empty', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamRosterParentInvites.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));

    await waitFor(() => expect(teamDetailServiceMocks.loadTeamRosterParentInvites).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'Manage invite' })).toBeTruthy();
    await waitFor(() => expect(teamDetailServiceMocks.loadTeamRosterParentInvites).toHaveBeenCalledTimes(1));
  });

  it('shows compact invite summaries and keeps only one roster editor expanded', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({
      ...model,
      canManageTeam: true,
      players: [
        { ...model.players[0], id: 'player-1', name: 'Pat Star' },
        { ...model.players[0], id: 'player-2', name: 'Sam Wing', number: '12', isLinked: false },
        { ...model.players[0], id: 'player-3', name: 'Alex Guard', number: '14', isLinked: false }
      ],
      inactivePlayers: []
    });
    teamDetailServiceMocks.loadTeamRosterParentInvites.mockResolvedValue([
      { playerId: 'player-1', status: 'accepted', acceptedParentCount: 1, pendingInviteCount: 0 },
      { playerId: 'player-2', status: 'pending', acceptedParentCount: 0, pendingInviteCount: 1 }
    ]);

    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Accepted')).toBeTruthy();
    expect(screen.getByText('Pending invite')).toBeTruthy();
    expect(screen.getByText('No parent linked')).toBeTruthy();
    expect(screen.queryAllByTestId('parent-invite-editor')).toHaveLength(0);
    expect(screen.queryByLabelText('Recipient email for Pat Star')).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Manage invite' })[0]);
    expect(screen.getByLabelText('Recipient email for Pat Star')).toBeTruthy();
    expect(screen.queryByLabelText('Recipient email for Sam Wing')).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Manage invite' })[0]);
    expect(screen.queryByLabelText('Recipient email for Pat Star')).toBeNull();
    const samEmailInput = screen.getByLabelText('Recipient email for Sam Wing');
    expect(samEmailInput).toHaveClass('min-w-0', 'max-w-full');
    expect(samEmailInput.closest('[data-testid="roster-player-row"]')).toHaveClass('min-w-0', 'overflow-hidden');
    expect(screen.getAllByTestId('parent-invite-editor')).toHaveLength(1);
  });

  it('shows parent and guardian contacts on managed roster rows', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true,
      players: [
        {
          ...model.players[0],
          parentContacts: [
            { userId: 'parent-1', name: 'Pat Parent', email: 'pat@example.com', phone: '555-0101', relation: 'Dad' },
            { name: 'Robin Guardian', email: 'robin@example.com', relation: 'Guardian', source: 'roster-csv' }
          ]
        }
      ]
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: /roster/i }));

    expect(await screen.findByText('Pat Parent')).toBeTruthy();
    expect(screen.getByText('pat@example.com')).toBeTruthy();
    expect(screen.getByText('555-0101')).toBeTruthy();
    expect(screen.getByText('Robin Guardian')).toBeTruthy();
  });

  it('offers verification and resend before an unverified manager can create a parent invite', async () => {
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue({ ...model, canManageTeam: true });
    const unverifiedAuth = { ...auth, user: { ...auth.user!, emailVerified: false } };
    render(
      <MemoryRouter initialEntries={['/teams/team-1?tab=roster']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={unverifiedAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Manage invite' }));
    expect(screen.getByRole('button', { name: 'Create invite' })).toBeDisabled();
    const roster = '/teams/team-1?tab=roster';
    expect(screen.getByRole('link', { name: 'Go to email verification' })).toHaveAttribute(
      'href',
      `/verify-pending?next=${encodeURIComponent(roster)}`
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resend verification email' }));
    expect(await screen.findByText(/Verification email queued/)).toBeTruthy();
    expect(resendVerificationEmail).toHaveBeenCalledWith(roster);
    expect(teamDetailServiceMocks.createRosterParentInviteForApp).not.toHaveBeenCalled();
  });

  it('sends the parent email and relation when creating an invite and refreshes summaries after success', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamRosterParentInvites
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { playerId: 'player-1', status: 'pending', acceptedParentCount: 0, pendingInviteCount: 1, latestPendingCode: 'ABCD1234' }
      ]);
    teamDetailServiceMocks.createRosterParentInviteForApp.mockResolvedValueOnce({
      code: 'ABCD1234',
      inviteUrl: 'https://allplays.ai/app/#/accept-invite?code=ABCD1234&type=parent',
      status: 'pending',
      email: 'parent@example.com',
      emailSent: true,
      existingUser: false,
      autoLinked: false,
      teamName: 'Bears',
      playerName: 'Pat Star'
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Manage invite' }));
    expect(await screen.findByRole('button', { name: 'Create invite' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Recipient email for Pat Star'), { target: { value: 'parent@example.com' } });
    fireEvent.change(screen.getByLabelText('Parent relation for Pat Star'), { target: { value: 'Guardian' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    await waitFor(() =>
      expect(teamDetailServiceMocks.createRosterParentInviteForApp).toHaveBeenCalledWith(
        'team-1',
        auth.user,
        expect.objectContaining({ id: 'player-1', number: '9' }),
        { email: 'parent@example.com', relation: 'Guardian' }
      )
    );
    await waitFor(() => expect(teamDetailServiceMocks.loadTeamRosterParentInvites).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Email queued for parent@example.com.')).toBeTruthy();
  });

  it('keeps a created parent invite visible when its email cannot be sent', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamRosterParentInvites
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { playerId: 'player-1', status: 'pending', acceptedParentCount: 0, pendingInviteCount: 1, latestPendingCode: 'ABCD1234' }
      ]);
    teamDetailServiceMocks.createRosterParentInviteForApp.mockResolvedValueOnce({
      code: 'ABCD1234',
      inviteUrl: 'https://allplays.ai/app/#/accept-invite?code=ABCD1234&type=parent',
      status: 'pending',
      email: 'parent@example.com',
      emailSent: false,
      existingUser: false,
      autoLinked: false,
      teamName: 'Bears',
      playerName: 'Pat Star'
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /roster/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Manage invite' }));
    expect(await screen.findByRole('button', { name: 'Create invite' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Recipient email for Pat Star'), { target: { value: 'parent@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    await waitFor(() => expect(teamDetailServiceMocks.loadTeamRosterParentInvites).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Copy and share this invite with parent@example.com.')).toBeTruthy();
    expect(screen.getByText('ABCD1234')).toBeTruthy();
  });

  it('removes legacy staff link-out and supports native admin invite sharing and removal', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true,
      canManageAdmins: true,
      staffPermissions: {
        staff: [
          { label: 'owner@example.com', role: 'Owner' },
          { label: 'coach@example.com', role: 'Admin' }
        ],
        pendingInvites: [],
        helperPermissions: [],
        scorekeepingMode: 'selected',
        scorekeeperGrantTargets: [],
        teamMediaManagerGrantTargets: [],
        videographerGrantTargets: [],
        hasAnyStaff: true
      }
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamStaffPermissions.mockResolvedValue(managedModel.staffPermissions);
    teamDetailServiceMocks.inviteTeamAdminForApp.mockResolvedValue({
      email: 'newcoach@example.com',
      status: 'fallback_code',
      code: 'CODE123',
      teamName: 'Bears',
      acceptInviteUrl: 'https://allplays.ai/app/#/accept-invite?code=CODE123&type=admin'
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    expect(screen.queryByRole('button', { name: 'Manage staff' })).toBeNull();
    fireEvent.change(await screen.findByLabelText('Admin email'), { target: { value: ' NewCoach@Example.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send invite' }));

    await waitFor(() =>
      expect(teamDetailServiceMocks.inviteTeamAdminForApp).toHaveBeenCalledWith('team-1', 'newcoach@example.com', auth.user)
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Share invite' }));
    const { sharePublicUrl } = await import('../lib/publicActions');
    expect(sharePublicUrl).toHaveBeenCalledWith({
      title: 'Bears staff invite',
      text: 'Join Bears staff on ALL PLAYS.',
      url: 'https://allplays.ai/app/#/accept-invite?code=CODE123&type=admin',
      clipboardText: 'https://allplays.ai/app/#/accept-invite?code=CODE123&type=admin'
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(teamDetailServiceMocks.revokeTeamAdminAccessForApp).toHaveBeenCalledWith('team-1', 'coach@example.com', auth.user)
    );
  });

  it('shows an error when an admin fallback invite has no code or link to share', async () => {
    const managedModel = {
      ...model,
      canManageTeam: true,
      canManageAdmins: true,
      staffPermissions: {
        staff: [{ label: 'owner@example.com', role: 'Owner' }],
        pendingInvites: [],
        helperPermissions: [],
        scorekeepingMode: 'selected',
        scorekeeperGrantTargets: [],
        teamMediaManagerGrantTargets: [],
        videographerGrantTargets: [],
        hasAnyStaff: true
      }
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamStaffPermissions.mockResolvedValue(managedModel.staffPermissions);
    teamDetailServiceMocks.inviteTeamAdminForApp.mockResolvedValue({
      email: 'newcoach@example.com',
      status: 'fallback_code',
      code: null,
      teamName: 'Bears',
      acceptInviteUrl: null
    });

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Team detail sections' })).getByRole('button', { name: 'More' }));
    fireEvent.change(await screen.findByLabelText('Admin email'), { target: { value: ' NewCoach@Example.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send invite' }));

    expect(await screen.findByText('Unable to create an admin invite code. Try again.')).toBeTruthy();
    expect(screen.queryByText('newcoach@example.com already has an account and was added as an admin.')).toBeNull();
    expect((screen.getByLabelText('Admin email') as HTMLInputElement).value).toBe('NewCoach@Example.com');
    expect(teamDetailServiceMocks.loadTeamStaffPermissions).not.toHaveBeenCalled();
  });

  it('shows staff permissions read-only for team managers who cannot manage admins', async () => {
    const managerAuth: AuthState = {
      ...auth,
      user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] } as any,
      roles: ['coach'],
      isParent: false,
      isCoach: true
    };
    const managedModel = {
      ...model,
      canManageTeam: true,
      canManageAdmins: false,
      staffPermissions: {
        staff: [
          { label: 'owner@example.com', role: 'Owner' },
          { label: 'coach@example.com', role: 'Admin' }
        ],
        pendingInvites: ['pending@example.com'],
        helperPermissions: [],
        scorekeepingMode: 'selected',
        scorekeeperGrantTargets: [],
        teamMediaManagerGrantTargets: [],
        videographerGrantTargets: [],
        hasAnyStaff: true
      }
    };
    teamDetailServiceMocks.loadParentTeamDetail.mockResolvedValue(managedModel);
    teamDetailServiceMocks.loadTeamStaffPermissions.mockResolvedValue(managedModel.staffPermissions);

    render(
      <MemoryRouter initialEntries={['/teams/team-1']}>
        <Routes>
          <Route path="/teams/:teamId" element={<TeamDetail auth={managerAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Bears' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    expect(await screen.findByText('Only the team owner or a platform admin can add or remove team admins.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send invite' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});
