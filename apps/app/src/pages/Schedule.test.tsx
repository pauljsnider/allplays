// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Schedule, getGenericEventDetailPath } from './Schedule';
import type { ParentScheduleEvent } from '../lib/scheduleLogic';
import type { ParentScheduleLoadResult } from '../lib/scheduleService';
import type { AuthState } from '../lib/types';

const inventory = (options: Array<{ id: string; name: string }>) => ({ options, sport: null, capped: false });

const scheduleServiceMocks = vi.hoisted(() => ({
  addTeamCalendarUrl: vi.fn(),
  createScheduledGameForApp: vi.fn(),
  createScheduledPracticeForApp: vi.fn(),
  createScheduledTournamentBlockForApp: vi.fn(),
  createScheduleImportGame: vi.fn(),
  createScheduleImportPractice: vi.fn(),
  finalizeScheduleImportBatch: vi.fn(),
  hydrateParentScheduleRsvps: vi.fn(async (schedule: unknown, _user?: unknown, _options?: unknown) => schedule),
  loadParentSchedule: vi.fn(),
  loadParentScheduleScope: vi.fn(),
  loadScheduleStatTrackerConfigsForApp: vi.fn(async (_team, _user, request?) => request ? inventory([]) : []),
  removeTeamCalendarUrl: vi.fn(),
  submitParentScheduleRsvp: vi.fn(),
  submitParentScheduleRsvpForChildren: vi.fn()
}));

const appDataCacheMocks = vi.hoisted(() => ({
  getCachedAppData: vi.fn<() => unknown>(() => null),
  getParentScheduleSummaryCacheKey: vi.fn(() => 'parent-schedule:test-user'),
  loadCachedAppData: vi.fn(async (
    _key: string,
    loader: () => Promise<ParentScheduleLoadResult>,
    _options?: { ttlMs?: number; force?: boolean; shouldCache?: (value: ParentScheduleLoadResult) => boolean }
  ) => loader())
}));

const uxTimingMocks = vi.hoisted(() => ({
  end: vi.fn(),
  cancel: vi.fn(),
  recordFirstMeaningfulRender: vi.fn()
}));

const initialLoadTelemetryMocks = vi.hoisted(() => ({
  end: vi.fn(),
  cancel: vi.fn()
}));

const shellLayoutMocks = vi.hoisted(() => ({
  isDesktopWeb: false
}));

const staffToolsLoaderMocks = vi.hoisted(() => ({
  load: vi.fn(() => import('../components/schedule/ScheduleStaffTools'))
}));

const publicActionMocks = vi.hoisted(() => ({
  exportCalendarIcsFile: vi.fn(),
  openPublicUrl: vi.fn()
}));

vi.mock('../lib/scheduleService', () => scheduleServiceMocks);
vi.mock('../lib/appDataCache', () => appDataCacheMocks);
vi.mock('../lib/telemetry', () => ({
  recordAppWorkflowTiming: vi.fn(),
  startAppInitialLoadTimer: vi.fn(() => initialLoadTelemetryMocks)
}));
vi.mock('../lib/performanceInstrumentation', () => ({
  getPerformancePlatform: vi.fn(() => 'web'),
  now: vi.fn(() => 0),
  startPerformanceSpan: vi.fn(() => ({ startedAt: 0, end: vi.fn() })),
  recordCompletedPerformanceSpan: vi.fn()
}));
vi.mock('../lib/uxTiming', () => ({
  recordFirstMeaningfulRender: uxTimingMocks.recordFirstMeaningfulRender,
  startScreenMountTimer: vi.fn(() => ({ end: uxTimingMocks.end, cancel: uxTimingMocks.cancel })),
  startWarmResumeTimer: vi.fn(() => ({ end: vi.fn() })),
  startUxTimer: vi.fn(() => ({ end: vi.fn(), cancel: vi.fn() }))
}));
vi.mock('../lib/useShellLayout', () => ({
  useShellLayout: () => ({ isDesktopWeb: shellLayoutMocks.isDesktopWeb })
}));
vi.mock('../components/schedule/loadScheduleStaffTools', () => ({
  loadScheduleStaffTools: staffToolsLoaderMocks.load
}));
vi.mock('../lib/publicActions', () => publicActionMocks);

const auth: AuthState = {
  user: {
    uid: 'test-user',
    email: 'parent@example.com',
    displayName: 'Pat Parent',
    roles: ['parent'],
    parentOf: []
  } as AuthState['user'],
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

function renderSchedule(initialEntry = '/schedule') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/schedule" element={<Schedule auth={auth} />} />
      </Routes>
    </MemoryRouter>
  );
}

function ScheduleNavigationHarness() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate('/schedule')}>Go root schedule</button>
      <button type="button" onClick={() => navigate('/schedule?scope=family')}>Go family schedule</button>
      <Schedule auth={auth} />
    </>
  );
}

function RouteProbe() {
  const location = useLocation();
  return <div data-testid="route-probe">{location.pathname}{location.search}</div>;
}

function buildScheduleEvent(index: number, overrides: Partial<ParentScheduleEvent> = {}): ParentScheduleEvent {
  const event: ParentScheduleEvent = {
    eventKey: `team-1::event-${index}::player-1::2100-06-${String(index).padStart(2, '0')}T18:00:00.000Z::game`,
    id: `event-${index}`,
    teamId: 'team-1',
    teamName: 'Bears',
    type: 'game' as const,
    date: new Date(`2100-06-${String(index).padStart(2, '0')}T18:00:00.000Z`),
    location: 'Main Gym',
    opponent: 'Rivals',
    title: null,
    childId: 'player-1',
    childName: 'Pat',
    isDbGame: true,
    isCancelled: false,
    isLinkedParentChild: true,
    myRsvp: 'not_responded' as const,
    myRsvpNoteHydrated: true,
    assignments: [],
    openAssignmentCount: 0,
    ...overrides
  };

  const assignments = Array.isArray(event.assignments) ? event.assignments : [];
  return {
    ...event,
    openAssignmentCount: typeof overrides.openAssignmentCount === 'number'
      ? overrides.openAssignmentCount
      : assignments.filter((assignment: any) => assignment?.claimable && !assignment?.claim && !assignment?.value).length
  };
}

function buildPracticePacketEvent(index: number, overrides: Partial<ParentScheduleEvent> = {}): ParentScheduleEvent {
  const date = new Date(Date.UTC(2100, 5, index, 18, 0, 0));
  return buildScheduleEvent(index, {
    eventKey: `team-1::practice-${index}::player-1::${date.toISOString()}::practice`,
    id: `practice-${index}`,
    type: 'practice',
    isDbGame: false,
    date,
    opponent: null,
    title: `Practice Packet ${index}`,
    practiceHomePacketSummary: `${index} drills`,
    practicePacketCompletions: [],
    ...overrides
  });
}

function buildStaffScheduleResult() {
  return {
    children: [
      { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
    ],
    events: [
      buildScheduleEvent(1, {
        isTeamStaff: true
      })
    ]
  };
}

function buildMultiTeamStaffScheduleResult() {
  return {
    children: [
      { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
      { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Wolves' }
    ],
    events: [
      buildScheduleEvent(1, {
        isTeamStaff: true
      }),
      buildScheduleEvent(2, {
        eventKey: 'team-2::event-2::player-2::2100-06-02T18:00:00.000Z::practice',
        id: 'event-2',
        teamId: 'team-2',
        teamName: 'Wolves',
        type: 'practice',
        childId: 'player-2',
        childName: 'Sam',
        isDbGame: false,
        isTeamStaff: true,
        title: 'Practice'
      })
    ]
  };
}

function buildScopedScheduleResult(teamId: string, teamName: string, index: number) {
  const playerId = `${teamId}-player`;
  return {
    children: [{ playerId, playerName: `${teamName} Player`, teamId, teamName }],
    events: [buildScheduleEvent(index, {
      eventKey: `${teamId}::event-${index}::${playerId}::2100-06-${String(index).padStart(2, '0')}T18:00:00.000Z::game`,
      id: `event-${index}`,
      teamId,
      teamName,
      childId: playerId,
      childName: `${teamName} Player`
    })]
  };
}

function buildMixedTeamScheduleResult() {
  return {
    children: [
      { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
      { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Wolves' },
      { playerId: 'player-3', playerName: 'Jordan', teamId: 'team-3', teamName: 'Hawks' }
    ],
    events: [
      buildScheduleEvent(1, {
        isTeamStaff: true
      }),
      buildScheduleEvent(2, {
        eventKey: 'team-2::event-2::player-2::2100-06-02T18:00:00.000Z::practice',
        id: 'event-2',
        teamId: 'team-2',
        teamName: 'Wolves',
        type: 'practice',
        childId: 'player-2',
        childName: 'Sam',
        isDbGame: false,
        isTeamStaff: true,
        title: 'Practice'
      }),
      buildScheduleEvent(3, {
        eventKey: 'team-3::event-3::player-3::2100-06-03T18:00:00.000Z::game',
        id: 'event-3',
        teamId: 'team-3',
        teamName: 'Hawks',
        childId: 'player-3',
        childName: 'Jordan',
        isTeamStaff: false,
        opponent: 'Comets'
      })
    ]
  };
}

function resolveAppSourcePath(relativePath: string) {
  const cwd = process.cwd();
  const appRoot = cwd.endsWith('/apps/app') || cwd.endsWith('\\apps\\app')
    ? cwd
    : resolve(cwd, 'apps/app');
  return resolve(appRoot, relativePath);
}

describe('Schedule', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (schedule: unknown) => schedule);
    appDataCacheMocks.getCachedAppData.mockReturnValue(null);
    appDataCacheMocks.loadCachedAppData.mockImplementation(async (
      _key: string,
      loader: () => Promise<ParentScheduleLoadResult>
    ) => loader());
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValue({
      profile: {},
      children: [],
      staffTeams: [],
      isPartial: true
    });
    shellLayoutMocks.isDesktopWeb = false;
    publicActionMocks.exportCalendarIcsFile.mockResolvedValue('downloaded');
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('waits for the first schedule load to finish before recording first meaningful render', async () => {
    let resolveSchedule!: (value: { children: Array<{ playerId: string; playerName: string; teamId: string; teamName: string }>; events: [] }) => void;
    scheduleServiceMocks.loadParentSchedule.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSchedule = resolve;
    }));

    renderSchedule();

    expect(uxTimingMocks.recordFirstMeaningfulRender).not.toHaveBeenCalled();

    await waitFor(() => expect(typeof resolveSchedule).toBe('function'));
    resolveSchedule({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: []
    });

    expect(await screen.findByText('No events in this filter')).toBeTruthy();
    await waitFor(() => {
      expect(uxTimingMocks.recordFirstMeaningfulRender).toHaveBeenCalledWith('schedule');
    });
  });

  it('renders partial rows and filters while loading, then reconciles to the final schedule', async () => {
    let emitPartial!: (result: {
      children: Array<{ playerId: string; playerName: string; teamId: string; teamName: string }>;
      events: ParentScheduleEvent[];
      isPartial?: boolean;
    }) => void;
    let resolveSchedule!: (value: {
      children: Array<{ playerId: string; playerName: string; teamId: string; teamName: string }>;
      events: ParentScheduleEvent[];
      isPartial?: boolean;
    }) => void;
    scheduleServiceMocks.loadParentSchedule.mockImplementationOnce((_user: unknown, options: {
      onPartial: typeof emitPartial;
    }) => {
      emitPartial = options.onPartial;
      return new Promise((resolve) => {
        resolveSchedule = resolve;
      });
    });

    renderSchedule();

    expect(screen.getByRole('status', { name: 'Loading schedule' })).toBeTruthy();
    await waitFor(() => expect(typeof emitPartial).toBe('function'));

    act(() => {
      emitPartial({
        children: buildScopedScheduleResult('team-1', 'Bears', 1).children,
        events: [],
        isPartial: true
      });
    });

    expect(screen.getByRole('status', { name: 'Loading schedule' })).toBeTruthy();
    expect(screen.queryByText('No events in this filter')).toBeNull();

    act(() => {
      emitPartial({
        ...buildScopedScheduleResult('team-1', 'Bears', 1),
        isPartial: true
      });
    });

    expect((await screen.findAllByText('vs. Rivals')).length).toBeGreaterThan(0);
    expect(screen.getByRole('status', { name: 'Loading remaining schedule' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading schedule' })).toBeNull();
    expect(screen.queryByText('No events in this filter')).toBeNull();
    expect((screen.getByLabelText('Team filter') as HTMLSelectElement).textContent).toContain('Bears');
    expect(screen.getByRole('button', { name: 'Refresh schedule' })).toBeDisabled();

    act(() => {
      const finalResult = buildScopedScheduleResult('team-2', 'Wolves', 2);
      resolveSchedule({
        ...finalResult,
        events: finalResult.events.map((event) => ({ ...event, opponent: 'Comets' })),
        isPartial: false
      });
    });

    expect((await screen.findAllByText('vs. Comets')).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading remaining schedule' })).toBeNull();
      expect(screen.queryAllByText('vs. Rivals')).toHaveLength(0);
    });
    expect((screen.getByLabelText('Team filter') as HTMLSelectElement).textContent).toContain('Wolves');
    expect((screen.getByLabelText('Team filter') as HTMLSelectElement).textContent).not.toContain('Bears');
    expect(screen.getByRole('button', { name: 'Refresh schedule' })).not.toBeDisabled();
  });

  it.each([
    new TypeError('Failed to fetch'),
    new Error('Schedule unavailable.')
  ])('shows network-specific schedule copy after the initial load fails', async (loadError) => {
    scheduleServiceMocks.loadParentSchedule.mockRejectedValue(loadError);

    renderSchedule();

    expect(screen.getByRole('status', { name: 'Loading schedule' })).toBeTruthy();
    expect(screen.queryByText('No events in this filter')).toBeNull();
    expect(await screen.findByText('Unable to load schedule while offline. Check your connection and try again.')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading schedule' })).toBeNull();
    });
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledWith(auth.user, expect.objectContaining({
      hydrateDetails: false,
      expandStaffPlayers: false
    }));
  });

  it('passes the full schedule cache contract into the summary loader', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [],
      isPartial: true
    });

    renderSchedule();

    expect(await screen.findByText('No events in this filter')).toBeTruthy();
    expect(appDataCacheMocks.loadCachedAppData).toHaveBeenCalledWith(
      'parent-schedule:test-user',
      expect.any(Function),
      expect.objectContaining({
        ttlMs: 60 * 1000 * 5,
        force: true,
        shouldCache: expect.any(Function)
      })
    );
    const options = appDataCacheMocks.loadCachedAppData.mock.calls[0]?.[2] as {
      ttlMs: number;
      force: boolean;
      shouldCache: (value: { isPartial?: boolean }) => boolean;
    };
    expect(options.ttlMs).toBe(60 * 1000 * 5);
    expect(options.force).toBe(true);
    expect(options.shouldCache({ isPartial: true })).toBe(false);
    expect(options.shouldCache({ isPartial: false })).toBe(true);
  });

  it.each(['entry', 'quick tab return'] as const)(
    'shows a legacy-finished game in Recent Results instead of All Upcoming on %s',
    async (trigger) => {
      const now = new Date(2026, 11, 25, 12);
      vi.setSystemTime(now);
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const upcomingDate = new Date(now.getTime() + 60 * 60_000);
      const legacyGame = buildScheduleEvent(1, { date: upcomingDate, opponent: 'Legacy Opponent', status: 'scheduled' });
      const unfinishedGame = buildScheduleEvent(2, { date: upcomingDate, opponent: 'Upcoming Opponent', status: 'scheduled' });
      const appResult = buildScheduleEvent(3, {
        date: now, opponent: 'App Opponent', status: 'completed', liveStatus: 'completed', homeScore: 3, awayScore: 1
      });
      const cachedSchedule = {
        children: buildStaffScheduleResult().children,
        events: [legacyGame, unfinishedGame, appResult]
      };
      const completedSchedule = {
        ...cachedSchedule,
        events: [{ ...legacyGame, status: 'completed', homeScore: 0, awayScore: 2 }, unfinishedGame, appResult]
      };
      let serverSchedule: typeof cachedSchedule = trigger === 'entry' ? completedSchedule : cachedSchedule;
      appDataCacheMocks.loadCachedAppData.mockImplementation(async (_key, loader, options) =>
        trigger === 'entry' && !options?.force ? cachedSchedule : loader()
      );
      scheduleServiceMocks.loadParentSchedule.mockImplementation(async () => serverSchedule);

      try {
        renderSchedule('/schedule?view=list&range=all&filter=upcoming-all');
        const mobileHeading = { selector: '.schedule-event-row-mobile h2' };
        await screen.findByText('vs. Upcoming Opponent', mobileHeading);

        if (trigger === 'quick tab return') {
          expect(screen.getByText('vs. Legacy Opponent', mobileHeading)).toBeTruthy();
          visibility.mockReturnValue('hidden');
          fireEvent(document, new Event('visibilitychange'));
          expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
          serverSchedule = completedSchedule;
          vi.setSystemTime(now.getTime() + 10_000);
          visibility.mockReturnValue('visible');
          fireEvent(document, new Event('visibilitychange'));
        }

        await waitFor(() => expect(screen.queryByText('vs. Legacy Opponent', mobileHeading)).toBeNull());
        expect(screen.getByText('vs. Upcoming Opponent', mobileHeading)).toBeTruthy();

        fireEvent.change(screen.getAllByLabelText('Schedule filter')[0], { target: { value: 'recent-results' } });
        expect(await screen.findByText('vs. Legacy Opponent', mobileHeading)).toBeTruthy();
        expect(screen.getAllByText('0-2')).toHaveLength(1);
        expect(screen.getByText('vs. App Opponent', mobileHeading)).toBeTruthy();
        expect(screen.getByText('3-1')).toBeTruthy();
        expect(screen.queryByText('vs. Upcoming Opponent', mobileHeading)).toBeNull();
        expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(trigger === 'entry' ? 1 : 2);
      } finally {
        scheduleServiceMocks.loadParentSchedule.mockReset();
        vi.useRealTimers();
        visibility.mockRestore();
      }
    }
  );

  it('reuses a complete staff scope when loading a fresh schedule summary', async () => {
    const parentScope = {
      profile: {},
      children: [],
      staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }],
      isPartial: false
    };
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce(parentScope);
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [],
      events: [],
      staffTeams: parentScope.staffTeams
    });

    renderSchedule();

    expect(await screen.findByText('No events in this filter')).toBeTruthy();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledWith(auth.user, expect.objectContaining({
      hydrateDetails: false,
      expandStaffPlayers: false,
      parentScope
    }));
  });

  it('bypasses the last complete scope when an explicit refresh discovers an additional team in a partial scope', async () => {
    const cachedSchedule = buildScopedScheduleResult('team-1', 'Bears', 1);
    const newTeamSchedule = buildScopedScheduleResult('team-2', 'Vipers', 2);
    newTeamSchedule.events[0].opponent = 'Vipers opponent';
    const cachedScope = {
      profile: {},
      children: cachedSchedule.children,
      staffTeams: [],
      isPartial: false
    };
    const partialScope = {
      ...cachedScope,
      children: [...cachedScope.children, ...newTeamSchedule.children],
      isPartial: true
    };
    scheduleServiceMocks.loadParentScheduleScope
      .mockResolvedValueOnce(cachedScope)
      .mockResolvedValueOnce(partialScope);
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(cachedSchedule)
      .mockImplementationOnce(async (_user, options) => {
        // Model the schedule service's cached scope fallback when scope is omitted.
        return options.force && !options.parentScope
          ? { children: partialScope.children, events: [...cachedSchedule.events, ...newTeamSchedule.events] }
          : cachedSchedule;
      });

    renderSchedule();
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh schedule' }));

    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2));
    expect(scheduleServiceMocks.loadParentScheduleScope).toHaveBeenLastCalledWith(auth.user, { force: true });
    const refreshOptions = scheduleServiceMocks.loadParentSchedule.mock.calls[1][1];
    expect(refreshOptions.force).toBe(true);
    expect(refreshOptions).not.toHaveProperty('parentScope');
    expect((await screen.findAllByText(/Vipers opponent/)).length).toBeGreaterThan(0);
  });

  it('progressively applies RSVP hydration after the fast schedule shell loads', async () => {
    const hydratedEvent = buildScheduleEvent(1);
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [hydratedEvent]
    });
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementationOnce(async (schedule: any, _user: unknown, options: any) => {
      schedule.events[0].myRsvp = 'going';
      options.onProgress([...schedule.events]);
      return schedule;
    });

    renderSchedule();

    expect((await screen.findAllByText('Going')).length).toBeGreaterThan(0);
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledWith(
      expect.objectContaining({ events: [expect.objectContaining({ id: 'event-1' })] }),
      auth.user,
      expect.objectContaining({ onProgress: expect.any(Function) })
    );
  });

  it.each([
    ['all unanswered', 'not_responded', 'not_responded', 11],
    ['first ten answered', 'going', 'not_responded', 1],
    ['all answered', 'going', 'going', 0]
  ] as const)('shows a partial RSVP count until all 11 games are checked (%s)', async (_, firstResponse, lastResponse, expectedCount) => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: Array.from({ length: 11 }, (_, index) => buildScheduleEvent(index + 1, {
        myRsvpNoteHydrated: false
      }))
    });
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (schedule: any) => ({
      ...schedule,
      events: schedule.events.map((event: ParentScheduleEvent) => ({
        ...event,
        myRsvp: event.id === 'event-11' ? lastResponse : firstResponse,
        myRsvpNoteHydrated: true
      }))
    }));

    renderSchedule();
    fireEvent.click(await screen.findByRole('button', { name: 'Filters and views' }));
    const metric = screen.getByRole('button', { name: 'Show rsvp · this view' });
    const summary = screen.getByText(/11 events ·/);
    const insights = screen.getByText('Ride asks').parentElement!.parentElement!;

    await waitFor(() => {
      expect(within(summary).getByText('Partial')).toBeTruthy();
      expect(within(metric).getByText('Partial')).toBeTruthy();
      expect(metric).toHaveAccessibleDescription('RSVP count incomplete');
      expect(within(insights).getByText('Partial')).toBeTruthy();
    });
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1);
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[0]![0] as ParentScheduleLoadResult).events).toHaveLength(10);
    expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));
    await waitFor(() => {
      expect(summary).toHaveTextContent(`11 events · ${expectedCount} RSVP needed in this view · 0 packets`);
      expect(within(metric).getByText(String(expectedCount))).toBeTruthy();
      expect(within(insights).getByText('RSVP').parentElement).toHaveTextContent(`${expectedCount}RSVP`);
    });
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2);
  });

  it('hydrates a newly visible game beyond the initial RSVP window when filtered to Games', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    const game = buildScheduleEvent(11, { myRsvpNoteHydrated: false });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [
        ...Array.from({ length: 10 }, (_, index) => buildPracticePacketEvent(index + 1, {
          isDbGame: true,
          myRsvp: 'going'
        })),
        game
      ]
    });
    let finishGameRead!: () => void;
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (schedule: any) => {
      if (!schedule.events.some((event: ParentScheduleEvent) => event.eventKey === game.eventKey)) {
        return schedule;
      }
      return new Promise((resolve) => {
        finishGameRead = () => resolve({
          ...schedule,
          events: [{ ...game, myRsvpNoteHydrated: true }]
        });
      });
    });

    renderSchedule();
    expect(within(await screen.findByText(/11 events ·/)).getByText('Partial')).toBeTruthy();
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'June 2100 11, 1 event' }));
    expect(within(screen.getByText(/11 events ·/)).getByText('Partial')).toBeTruthy();
    const dayPicker = screen.getByRole('dialog');
    expect(within(dayPicker).getByText('vs. Rivals')).toBeTruthy();
    expect(within(dayPicker).queryByText('RSVP needed')).toBeNull();
    fireEvent.click(within(dayPicker).getByRole('button', { name: 'Close calendar events' }));
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Show games' }));

    expect(await screen.findByText('1 event · … RSVP needed in this view · 0 packets')).toBeTruthy();
    expect(screen.queryByText('Set availability')).toBeNull();
    expect(screen.queryByRole('button', { name: /Show \d+ more/ })).toBeNull();
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenLastCalledWith(
      expect.objectContaining({ events: [game] }),
      auth.user,
      expect.anything()
    );

    act(() => finishGameRead());
    expect(await screen.findByText('1 event · 1 RSVP needed in this view · 0 packets')).toBeTruthy();
    expect(screen.getAllByText('Set availability').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show events' }));
    expect(await screen.findByText('11 events · 1 RSVP needed in this view · 10 packets')).toBeTruthy();
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2);
  });

  it('hydrates offscreen bulk RSVP groups before opening review', async () => {
    const schedule = {
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: Array.from({ length: 12 }, (_, index) => buildScheduleEvent(index + 1, {
        id: `event-${index + 1}`,
        eventKey: `team-1::event-${index + 1}::player-1`,
        date: new Date(Date.UTC(2100, 5, index + 1, 18, 0)),
        myRsvpNoteHydrated: index < 10
      }))
    };
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (hydrationSchedule: any) => {
      return {
        ...hydrationSchedule,
        events: hydrationSchedule.events.map((event: ParentScheduleEvent) => ({
          ...event,
          myRsvpNoteHydrated: true
        }))
      };
    });

    renderSchedule();

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1));
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[0]?.[0] as any).events).toHaveLength(10);
    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));

    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    expect(within(dialog).getByText('12 selected')).toBeTruthy();
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2);
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[1]?.[0] as any).events).toHaveLength(2);
  });

  it('rehydrates bulk RSVP scope when schedule candidates change after completion', async () => {
    const children = [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }];
    const initialEvents = Array.from({ length: 10 }, (_, index) => buildScheduleEvent(index + 1));
    const refreshedEvents = [
      ...initialEvents,
      buildScheduleEvent(11, { myRsvpNoteHydrated: false })
    ];
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce({ children, events: initialEvents })
      .mockResolvedValueOnce({ children, events: refreshedEvents });
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (hydrationSchedule: any) => ({
      ...hydrationSchedule,
      events: hydrationSchedule.events.map((event: ParentScheduleEvent) => ({
        ...event,
        myRsvpNoteHydrated: true
      }))
    }));

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    const firstDialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    fireEvent.click(within(firstDialog).getByRole('button', { name: 'Close' }));
    const completedHydrationCount = scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Refresh schedule' }));
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Review RSVPs' }));

    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    expect(within(dialog).getByText('11 selected')).toBeTruthy();
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls.length).toBeGreaterThan(completedHydrationCount);
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls.some(
      ([hydrationSchedule]) => (hydrationSchedule as any).events.some(
        (event: ParentScheduleEvent) => event.id === 'event-11'
      )
    )).toBe(true);
  });

  it('does not reuse completed bulk hydration after a same-event-keys refresh', async () => {
    const children = [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }];
    const buildEvents = () => Array.from({ length: 12 }, (_, index) => buildScheduleEvent(index + 1, {
      myRsvpNoteHydrated: index < 10
    }));
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce({ children, events: buildEvents() })
      .mockResolvedValueOnce({ children, events: buildEvents() });
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (hydrationSchedule: any) => ({
      ...hydrationSchedule,
      events: hydrationSchedule.events.map((event: ParentScheduleEvent) => ({
        ...event,
        myRsvpNoteHydrated: true
      }))
    }));

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    const firstDialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    fireEvent.click(within(firstDialog).getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh schedule' }));
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled());
    const refreshHydrationCount = scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Review RSVPs' }));

    const refreshedDialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    expect(within(refreshedDialog).getByText('12 selected')).toBeTruthy();
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls.length).toBeGreaterThan(refreshHydrationCount);
    const lastHydrationCall = scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[
      scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls.length - 1
    ];
    expect((lastHydrationCall?.[0] as any).events).toHaveLength(2);
  });

  it('revalidates the current candidate scope when full hydration finishes', async () => {
    const teamOneEvents = Array.from({ length: 12 }, (_, index) => buildScheduleEvent(index + 1, {
      myRsvpNoteHydrated: index < 10
    }));
    const teamTwoEvents = [1, 2].map((index) => buildScheduleEvent(index + 12, {
      eventKey: `team-2::event-${index}::player-2`,
      id: `team-2-event-${index}`,
      teamId: 'team-2',
      teamName: 'Hawks',
      childId: 'player-2',
      childName: 'Sam',
      myRsvpNoteHydrated: false
    }));
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Hawks' }
      ],
      events: [...teamOneEvents, ...teamTwoEvents]
    });
    const pendingHydrations: Array<{
      events: ParentScheduleEvent[];
      resolve: (value: any) => void;
    }> = [];
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (hydrationSchedule: any) => {
      if (scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls.length === 1) {
        return {
          ...hydrationSchedule,
          events: hydrationSchedule.events.map((event: ParentScheduleEvent) => ({
            ...event,
            myRsvpNoteHydrated: true
          }))
        };
      }
      return new Promise((resolve) => {
        pendingHydrations.push({ events: hydrationSchedule.events, resolve });
      });
    });

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    await waitFor(() => expect(pendingHydrations.some(({ events }) => events.length === 4)).toBe(true));
    fireEvent.change(screen.getByLabelText('Team filter'), { target: { value: 'team-2' } });
    await waitFor(() => expect(pendingHydrations.some(
      ({ events }) => events.length === 2 && events.every((event) => event.teamId === 'team-2')
    )).toBe(true));

    const staleHydration = pendingHydrations.find(({ events }) => events.length === 4)!;
    act(() => staleHydration.resolve({
      children: [],
      events: staleHydration.events.map((event) => ({ ...event, myRsvpNoteHydrated: true }))
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull());

    const currentHydration = pendingHydrations.find(
      ({ events }) => events.length === 2 && events.every((event) => event.teamId === 'team-2')
    )!;
    act(() => currentHydration.resolve({
      children: [],
      events: currentHydration.events.map((event) => ({ ...event, myRsvpNoteHydrated: true }))
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull());
  });

  it('waits for full scoped hydration before opening a bulk RSVP query flow', async () => {
    const schedule = {
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: Array.from({ length: 12 }, (_, index) => buildScheduleEvent(index + 1, {
        id: `event-${index + 1}`,
        eventKey: `team-1::event-${index + 1}::player-1`,
        date: new Date(Date.UTC(2100, 5, index + 1, 18, 0)),
        myRsvpNoteHydrated: index < 10
      }))
    };
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementation(async (hydrationSchedule: any) => {
      hydrationSchedule.events.forEach((event: ParentScheduleEvent) => {
        event.myRsvpNoteHydrated = true;
      });
      return hydrationSchedule;
    });

    renderSchedule('/schedule?bulkRsvp=1');

    expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    expect(within(dialog).getByText('12 selected')).toBeTruthy();
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2);
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[1]?.[0] as any).events).toHaveLength(2);
  });

  it('hydrates RSVP rows again when a team filter moves beyond the global bulk limit', async () => {
    const teamOneEvents = Array.from({ length: 50 }, (_, index) => buildScheduleEvent((index % 28) + 1, {
      id: `team-1-event-${index + 1}`,
      eventKey: `team-1::event-${index + 1}::player-1`,
      date: new Date(Date.UTC(2100, 5, 1, 18, index)),
      myRsvpNoteHydrated: false
    }));
    const teamTwoEvents = [1, 2].map((index) => buildScheduleEvent(index, {
      id: `team-2-event-${index}`,
      eventKey: `team-2::event-${index}::player-2`,
      teamId: 'team-2',
      teamName: 'Hawks',
      childId: 'player-2',
      childName: 'Sam',
      date: new Date(Date.UTC(2100, 6, 1, 18, index)),
      myRsvpNoteHydrated: false
    }));
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Hawks' }
      ],
      events: [...teamOneEvents, ...teamTwoEvents]
    });

    renderSchedule();

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1));
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[0]?.[0] as any).events).toHaveLength(10);
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[0]?.[0] as any).events.every(
      (event: ParentScheduleEvent) => event.teamId === 'team-1'
    )).toBe(true);

    fireEvent.change(screen.getByLabelText('Team filter'), { target: { value: 'team-2' } });

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2));
    const scopedEvents = (scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[1]?.[0] as any).events;
    expect(scopedEvents).toHaveLength(2);
    expect(scopedEvents.every((event: ParentScheduleEvent) => event.teamId === 'team-2')).toBe(true);
  });

  it('hydrates the same team event separately when switching between children', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1),
        buildScheduleEvent(1, {
          eventKey: 'team-1::event-1::player-2',
          childId: 'player-2',
          childName: 'Sam'
        })
      ]
    });
    const hydrateForPlayer = async (schedule: any) => {
      schedule.events[0].myRsvp = schedule.events[0].childId === 'player-1' ? 'going' : 'not_going';
      return schedule;
    };
    scheduleServiceMocks.hydrateParentScheduleRsvps
      .mockImplementationOnce(hydrateForPlayer)
      .mockImplementationOnce(hydrateForPlayer);

    renderSchedule('/schedule?playerId=player-1');

    expect((await screen.findAllByText('Going')).length).toBeGreaterThan(0);
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[0]?.[0] as any).events).toEqual([
      expect.objectContaining({ childId: 'player-1' })
    ]);

    fireEvent.change(screen.getByLabelText('Player filter'), { target: { value: 'player-2' } });

    expect((await screen.findAllByText("Can't go")).length).toBeGreaterThan(0);
    expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2);
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[1]?.[0] as any).events).toEqual([
      expect.objectContaining({ childId: 'player-2' })
    ]);
  });

  it('reserves initial RSVP groups when Show more is clicked before hydration resolves', async () => {
    const schedule = {
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: Array.from({ length: 20 }, (_, index) => buildScheduleEvent(index + 1, {
        id: `event-${index + 1}`,
        eventKey: `team-1::event-${index + 1}::player-1`,
        date: new Date(Date.UTC(2100, 5, index + 1, 18, 0))
      }))
    };
    const hydrationResolvers: Array<() => void> = [];
    const deferHydration = (hydrationSchedule: unknown, _user?: unknown, _options?: unknown) => (
      new Promise<unknown>((resolve) => hydrationResolvers.push(() => resolve(hydrationSchedule)))
    );
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    scheduleServiceMocks.hydrateParentScheduleRsvps
      .mockImplementationOnce(deferHydration)
      .mockImplementationOnce(deferHydration);

    renderSchedule();

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1));
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[0]?.[0] as any).events).toHaveLength(10);

    fireEvent.click(await screen.findByRole('button', { name: 'Show 10 more' }));

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2));
    const deltaEvents = (scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[1]?.[0] as any).events;
    expect(deltaEvents).toHaveLength(10);
    expect(deltaEvents.map((event: ParentScheduleEvent) => event.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `event-${index + 11}`)
    );

    hydrationResolvers[1]!();
    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeDisabled();
    hydrationResolvers[0]!();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled());
  });

  it('reserves initial RSVP groups when packet Show more is clicked before hydration resolves', async () => {
    const schedule = {
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: Array.from({ length: 20 }, (_, index) => buildPracticePacketEvent(index + 1, { isDbGame: true }))
    };
    const hydrationResolvers: Array<() => void> = [];
    const deferHydration = (hydrationSchedule: unknown, _user?: unknown, _options?: unknown) => (
      new Promise<unknown>((resolve) => hydrationResolvers.push(() => resolve(hydrationSchedule)))
    );
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    scheduleServiceMocks.hydrateParentScheduleRsvps
      .mockImplementationOnce(deferHydration)
      .mockImplementationOnce(deferHydration);

    renderSchedule('/schedule?view=packets');

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Show 10 more' }));

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2));
    const deltaEvents = (scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[1]?.[0] as any).events;
    expect(deltaEvents).toHaveLength(10);
    expect(deltaEvents.map((event: ParentScheduleEvent) => event.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `practice-${index + 11}`)
    );

    hydrationResolvers[1]!();
    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeDisabled();
    hydrationResolvers[0]!();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled());
  });

  it('releases RSVP group reservations after hydration fails', async () => {
    const schedule = {
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: Array.from({ length: 20 }, (_, index) => buildScheduleEvent(index + 1, {
        id: `event-${index + 1}`,
        eventKey: `team-1::event-${index + 1}::player-1`,
        date: new Date(Date.UTC(2100, 5, index + 1, 18, 0))
      }))
    };
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockRejectedValueOnce(new Error('RSVP read failed'));

    renderSchedule();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled());
    fireEvent.click(await screen.findByRole('button', { name: 'Show 10 more' }));

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2));
    expect((scheduleServiceMocks.hydrateParentScheduleRsvps.mock.calls[1]?.[0] as any).events).toHaveLength(20);
  });

  it.each(['success', 'failure'])('ignores late RSVP hydration %s from a superseded team scope', async (outcome) => {
    const teamOneEvent = buildScheduleEvent(1, { id: 'team-1-event', eventKey: 'team-1::team-1-event::player-1' });
    const teamTwoEvent = buildScheduleEvent(2, {
      id: 'team-2-event',
      eventKey: 'team-2::team-2-event::player-2',
      teamId: 'team-2',
      teamName: 'Hawks',
      childId: 'player-2',
      childName: 'Sam'
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Hawks' }
      ],
      events: [teamOneEvent, teamTwoEvent]
    });
    let resolveInitial!: (schedule: any) => void;
    let rejectInitial!: (error: Error) => void;
    let resolveFiltered!: (schedule: any) => void;
    scheduleServiceMocks.hydrateParentScheduleRsvps
      .mockImplementationOnce(() => new Promise((resolve, reject) => { resolveInitial = resolve; rejectInitial = reject; }))
      .mockImplementationOnce((schedule: any) => new Promise((resolve) => {
        schedule.events[0].myRsvp = 'going';
        resolveFiltered = () => resolve(schedule);
      }));

    renderSchedule();
    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Team filter'), { target: { value: 'team-2' } });
    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2));

    resolveFiltered({ children: [], events: [teamTwoEvent] });
    expect((await screen.findAllByText('Going')).length).toBeGreaterThan(0);
    await act(async () => {
      if (outcome === 'failure') {
        rejectInitial(new Error('Late RSVP read failure'));
      } else {
        resolveInitial({ children: [], events: [teamOneEvent, {
          ...teamTwoEvent, myRsvp: 'not_responded', myRsvpNoteHydrated: false
        }] });
      }
    });
    expect(screen.getByText('1 event · 0 RSVP needed in this view · 0 packets')).toBeTruthy();

    expect(screen.getAllByText('Going').length).toBeGreaterThan(0);
  });

  it('isolates deferred RSVP hydration across logout and same-user login', async () => {
    const buildResult = () => ({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [buildScheduleEvent(1), buildScheduleEvent(2)]
    });
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(buildResult())
      .mockResolvedValueOnce(buildResult());
    const pendingHydrations: Array<{
      schedule: { events: ParentScheduleEvent[] };
      onProgress?: (events: ParentScheduleEvent[]) => void;
      resolve: (schedule: unknown) => void;
    }> = [];
    const deferHydration = (schedule: any, _user: unknown, options: any) => (
      new Promise((resolve) => pendingHydrations.push({
        schedule,
        onProgress: options.onProgress,
        resolve
      }))
    );
    scheduleServiceMocks.hydrateParentScheduleRsvps
      .mockImplementationOnce(deferHydration)
      .mockImplementationOnce(deferHydration);
    const loggedOutAuth: AuthState = {
      ...auth,
      user: null,
      roles: [],
      isParent: false
    };
    const renderTree = (currentAuth: AuthState) => (
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={currentAuth} />} />
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(renderTree(auth));

    await waitFor(() => expect(pendingHydrations).toHaveLength(1));
    rerender(renderTree(loggedOutAuth));
    await waitFor(() => expect(screen.queryAllByText('vs. Rivals')).toHaveLength(0));

    rerender(renderTree(auth));
    await waitFor(() => expect(pendingHydrations).toHaveLength(2));
    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeDisabled();

    await act(async () => {
      pendingHydrations[0]!.schedule.events[0]!.myRsvp = 'going';
      pendingHydrations[0]!.onProgress?.(pendingHydrations[0]!.schedule.events);
      pendingHydrations[0]!.resolve(pendingHydrations[0]!.schedule);
    });

    expect(screen.queryAllByText('Going')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();

    await act(async () => {
      pendingHydrations[1]!.schedule.events[0]!.myRsvp = 'not_going';
      pendingHydrations[1]!.onProgress?.(pendingHydrations[1]!.schedule.events);
      pendingHydrations[1]!.resolve(pendingHydrations[1]!.schedule);
    });

    expect((await screen.findAllByText("Can't go")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled());
  });

  it('waits for RSVP hydration before preselecting only unanswered bulk events', async () => {
    const schedule = {
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [buildScheduleEvent(1), buildScheduleEvent(2)]
    };
    let finishHydration!: (value: typeof schedule) => void;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementationOnce(() => new Promise((resolve) => {
      finishHydration = resolve;
    }));

    renderSchedule();

    const checkingButton = await screen.findByRole('button', { name: 'Checking…' });
    expect(checkingButton).toBeDisabled();
    expect(screen.getByText('Checking your current responses before selecting events.')).toBeTruthy();

    schedule.events[0].myRsvp = 'going';
    finishHydration(schedule);
    const reviewButton = await screen.findByRole('button', { name: 'Review RSVPs' });
    await waitFor(() => expect(reviewButton).toBeEnabled());
    fireEvent.click(reviewButton);
    expect(within(await screen.findByRole('dialog', { name: 'Respond to multiple events' })).getByText('1 selected')).toBeTruthy();
  });

  it('submits one response across multiple upcoming games and practices', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [
        buildScheduleEvent(1, { myRsvpNote: 'Arriving late' }),
        buildScheduleEvent(2, { type: 'practice', title: 'Team practice', opponent: null, myRsvpNote: 'Needs a ride' }),
        buildScheduleEvent(3, { myRsvp: 'maybe' })
      ]
    });
    scheduleServiceMocks.submitParentScheduleRsvp.mockResolvedValue(null);
    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    expect(within(dialog).getByText('2 selected')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Going' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledTimes(2);
    });
    expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledWith(expect.objectContaining({ id: 'event-1' }), auth.user, 'going', 'Arriving late');
    expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledWith(expect.objectContaining({ id: 'event-2' }), auth.user, 'going', 'Needs a ride');
    expect(await screen.findByText('2 RSVPs saved as going.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull();
  });

  it('does not warn about untouched private notes until bulk review attempts to read them', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [
        ...Array.from({ length: 10 }, (_, index) => buildScheduleEvent(index + 1)),
        buildScheduleEvent(11, { myRsvpNote: null, myRsvpNoteHydrated: false })
      ]
    });
    scheduleServiceMocks.submitParentScheduleRsvp.mockResolvedValue(null);
    renderSchedule();

    const reviewButton = await screen.findByRole('button', { name: 'Review RSVPs' });
    await waitFor(() => expect(reviewButton).toBeEnabled());
    expect(screen.queryByText('1 RSVP is waiting for private note data. Refresh before updating it.')).toBeNull();

    fireEvent.click(reviewButton);
    expect(await screen.findByText('1 RSVP is waiting for private note data. Refresh before updating it.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull());
    expect(scheduleServiceMocks.submitParentScheduleRsvp).not.toHaveBeenCalled();
  });

  it.each(['incomplete', 'rejected'])('warns about an %s private note read with no bulk launcher', async (failure) => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [buildScheduleEvent(1, { myRsvpNoteHydrated: false })]
    });
    if (failure === 'rejected') {
      scheduleServiceMocks.hydrateParentScheduleRsvps.mockRejectedValueOnce(new Error('RSVP read failed'));
    }

    renderSchedule();

    expect(await screen.findByText('1 RSVP is waiting for private note data. Refresh before updating it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review RSVPs' })).toBeNull();
    expect(within(screen.getByText(/1 event ·/)).getByText('Partial')).toBeTruthy();
    expect(screen.queryByText('RSVP needed')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filters and views' }));
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(screen.getByText('Compact schedule')).toBeTruthy();
    expect(screen.queryByText('RSVP needed')).toBeNull();
  });

  it.each([false, true])('uses the grouped sibling readiness (%s) in the calendar picker', async (myRsvpNoteHydrated) => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, { myRsvp: 'going' }),
        buildScheduleEvent(1, {
          eventKey: 'team-1::event-1::player-2::2100-06-01T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Sam',
          myRsvpNoteHydrated
        })
      ]
    });

    renderSchedule();
    if (myRsvpNoteHydrated) {
      await screen.findByText('1 event · 1 RSVP needed in this view · 0 packets');
    } else {
      expect(await within(await screen.findByText(/1 event ·/)).findByText('Partial')).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'June 2100 1, 1 event' }));
    const dayPicker = screen.getByRole('dialog');
    expect(within(dayPicker).getByText('Pat, Sam · Bears')).toBeTruthy();
    expect(within(dayPicker).queryAllByText('RSVP needed')).toHaveLength(myRsvpNoteHydrated ? 1 : 0);
  });

  it('uses one family RSVP write for siblings selected on the same event', async () => {
    const firstChild = buildScheduleEvent(1, { myRsvpNote: 'Both need a ride' });
    const secondChild = buildScheduleEvent(1, {
      eventKey: 'team-1::event-1::player-2::2100-06-01T18:00:00.000Z::game',
      childId: 'player-2',
      childName: 'Sam',
      myRsvpNote: 'Both need a ride'
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [firstChild, secondChild]
    });
    scheduleServiceMocks.submitParentScheduleRsvpForChildren.mockResolvedValue(null);

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Respond to multiple events' })).getByRole('button', { name: 'Maybe' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.submitParentScheduleRsvpForChildren).toHaveBeenCalledWith(
        [expect.objectContaining({ childId: 'player-1' }), expect.objectContaining({ childId: 'player-2' })],
        auth.user,
        'maybe',
        'Both need a ride'
      );
    });
    expect(scheduleServiceMocks.submitParentScheduleRsvp).not.toHaveBeenCalled();
  });

  it('uses per-child RSVP writes when only some siblings are selected', async () => {
    const firstChild = buildScheduleEvent(1);
    const secondChild = buildScheduleEvent(1, {
      eventKey: 'team-1::event-1::player-2::2100-06-01T18:00:00.000Z::game',
      childId: 'player-2',
      childName: 'Sam'
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [firstChild, secondChild]
    });
    scheduleServiceMocks.submitParentScheduleRsvp.mockResolvedValue(null);
    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    fireEvent.click(within(dialog).getByLabelText(/^Select Sam /));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Maybe' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledWith(
        expect.objectContaining({ childId: 'player-1' }),
        auth.user,
        'maybe',
        ''
      );
    });
    expect(scheduleServiceMocks.submitParentScheduleRsvpForChildren).not.toHaveBeenCalled();
  });

  it('preserves an existing single-child RSVP note during a bulk status change', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [
        buildScheduleEvent(1, { myRsvp: 'maybe', myRsvpNote: 'Arriving after halftime' }),
        buildScheduleEvent(2)
      ]
    });
    scheduleServiceMocks.submitParentScheduleRsvp.mockResolvedValue(null);

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    fireEvent.click(within(dialog).getAllByLabelText(/^Select Pat /)[0]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Going' }));

    await waitFor(() => expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledWith(
      expect.objectContaining({ childId: 'player-1' }),
      auth.user,
      'going',
      'Arriving after halftime'
    ));
  });

  it('uses per-child writes to preserve different sibling RSVP notes', async () => {
    const firstChild = buildScheduleEvent(1, { myRsvp: 'maybe', myRsvpNote: 'Arriving late' });
    const secondChild = buildScheduleEvent(1, {
      eventKey: 'team-1::event-1::player-2::2100-06-01T18:00:00.000Z::game',
      childId: 'player-2',
      childName: 'Sam',
      myRsvp: 'maybe',
      myRsvpNote: 'Needs a ride'
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [firstChild, secondChild]
    });
    scheduleServiceMocks.submitParentScheduleRsvp.mockResolvedValue(null);

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    fireEvent.click(within(dialog).getByLabelText(/^Select Pat /));
    fireEvent.click(within(dialog).getByLabelText(/^Select Sam /));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Going' }));

    await waitFor(() => expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledTimes(2));
    expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledWith(
      expect.objectContaining({ childId: 'player-1' }),
      auth.user,
      'going',
      'Arriving late'
    );
    expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledWith(
      expect.objectContaining({ childId: 'player-2' }),
      auth.user,
      'going',
      'Needs a ride'
    );
    expect(scheduleServiceMocks.submitParentScheduleRsvpForChildren).not.toHaveBeenCalled();
  });

  it('rolls back only failed bulk RSVP rows and keeps them selected for retry', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [buildScheduleEvent(1), buildScheduleEvent(2)]
    });
    scheduleServiceMocks.submitParentScheduleRsvp
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('offline'));

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: 'Review RSVPs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    fireEvent.click(within(dialog).getByRole('button', { name: "Can't go" }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('1 RSVP was not saved');
    expect(within(dialog).getByText('1 selected')).toBeTruthy();
    expect(await screen.findByText('1 saved; 1 RSVP needs another try.')).toBeTruthy();
  });

  it('opens multi RSVP once only after authoritative RSVP and private-note hydration completes', async () => {
    const schedule = {
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [
        buildScheduleEvent(1, { myRsvpNoteHydrated: false }),
        buildScheduleEvent(2, { myRsvpNoteHydrated: false })
      ]
    };
    let reportHydrationProgress!: (events: ParentScheduleEvent[]) => void;
    let finishHydration!: (value: typeof schedule) => void;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    scheduleServiceMocks.hydrateParentScheduleRsvps.mockImplementationOnce((_schedule: unknown, _user?: unknown, _options?: unknown) => {
      const options = _options as { onProgress: (events: ParentScheduleEvent[]) => void };
      reportHydrationProgress = options.onProgress;
      return new Promise<typeof schedule>((resolve) => {
        finishHydration = resolve;
      });
    });

    renderSchedule('/schedule?bulkRsvp=1');

    await waitFor(() => expect(typeof reportHydrationProgress).toBe('function'));
    expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull();

    const hydratedSchedule = {
      ...schedule,
      events: schedule.events.map((event, index) => ({
        ...event,
        myRsvp: index === 0 ? 'going' as const : 'not_responded' as const,
        myRsvpNote: index === 0 ? 'Arriving late' : null,
        myRsvpNoteHydrated: true
      }))
    };
    act(() => reportHydrationProgress(hydratedSchedule.events));
    expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull();

    act(() => finishHydration(hydratedSchedule));
    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    expect(within(dialog).getByText('1 selected')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));

    act(() => reportHydrationProgress(hydratedSchedule.events.map((event) => ({ ...event }))));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull());
  });

  it.each([
    ['/schedule?teamId=team-2&bulkRsvp=1', { Sam: 2, Jordan: 1, Pat: 0 }],
    ['/schedule?playerId=player-2&bulkRsvp=1', { Sam: 2, Jordan: 0, Pat: 0 }]
  ])('constrains query-opened bulk RSVP rows for scoped Home links at %s', async (route, expectedRows) => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Hawks' },
        { playerId: 'player-3', playerName: 'Jordan', teamId: 'team-2', teamName: 'Hawks' }
      ],
      events: [
        buildScheduleEvent(1),
        buildScheduleEvent(2, {
          eventKey: 'team-2::event-2::player-2',
          teamId: 'team-2',
          teamName: 'Hawks',
          childId: 'player-2',
          childName: 'Sam'
        }),
        buildScheduleEvent(3, {
          eventKey: 'team-2::event-3::player-2',
          teamId: 'team-2',
          teamName: 'Hawks',
          childId: 'player-2',
          childName: 'Sam'
        }),
        buildScheduleEvent(4, {
          eventKey: 'team-2::event-4::player-3',
          teamId: 'team-2',
          teamName: 'Hawks',
          childId: 'player-3',
          childName: 'Jordan'
        })
      ]
    });

    renderSchedule(route);

    const dialog = await screen.findByRole('dialog', { name: 'Respond to multiple events' });
    Object.entries(expectedRows).forEach(([playerName, expectedCount]) => {
      expect(within(dialog).queryAllByLabelText(new RegExp(`^Select ${playerName} `))).toHaveLength(expectedCount);
    });
  });

  it('does not open query-requested bulk RSVP when fewer than two eligible rows remain', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1),
        buildScheduleEvent(2, {
          eventKey: 'team-1::event-2::player-2',
          childId: 'player-2',
          childName: 'Sam'
        })
      ]
    });

    renderSchedule('/schedule?playerId=player-1&bulkRsvp=1');

    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading schedule' })).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Player filter'), { target: { value: '' } });
    await waitFor(() => expect(scheduleServiceMocks.hydrateParentScheduleRsvps).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled());
    expect(screen.queryByRole('dialog', { name: 'Respond to multiple events' })).toBeNull();
  });

  it.each(['offline', 'reduced scope', 'permission denied'] as const)(
    'handles a cached Schedule remount when the fresh read fails with %s',
    async (failure) => {
      const cache = await vi.importActual<typeof import('../lib/appDataCache')>('../lib/appDataCache');
      const cacheKey = 'parent-schedule:test-user';
      cache.clearAppDataCache(cacheKey);
      appDataCacheMocks.getCachedAppData.mockImplementation(() => cache.getCachedAppData(cacheKey));
      appDataCacheMocks.loadCachedAppData.mockImplementation((key, loader, options) =>
        cache.loadCachedAppData(key, loader, { ...options, persist: false })
      );
      const children = [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
      ];
      const firstScope = { children, staffTeams: [], profile: {}, isPartial: false };
      scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce(firstScope);
      if (failure === 'reduced scope') {
        scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({ ...firstScope, children: [children[1]] });
      } else {
        scheduleServiceMocks.loadParentScheduleScope.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      }
      scheduleServiceMocks.loadParentSchedule
        .mockResolvedValueOnce({
          children,
          events: [
            buildScheduleEvent(1, { opponent: 'Former' }),
            buildScheduleEvent(2, {
              eventKey: 'team-1::event-2::player-2', childId: 'player-2', childName: 'Sam', opponent: 'Current'
            })
          ]
        })
        .mockRejectedValueOnce(failure === 'permission denied'
          ? new Error('Permission denied')
          : new TypeError('Failed to fetch'));

      try {
        const first = renderSchedule('/schedule?scope=family');
        expect(await screen.findAllByText('vs. Former')).not.toHaveLength(0);
        first.unmount();

        renderSchedule('/schedule?scope=family');
        expect(await screen.findByText(failure === 'permission denied'
          ? 'You do not have permission to load this schedule.'
          : 'Unable to refresh schedule while offline. Showing the last loaded schedule.')).toBeTruthy();
        expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
        expect(screen.queryAllByText('vs. Current').length > 0).toBe(failure !== 'permission denied');
        expect(screen.queryAllByText('vs. Former').length > 0).toBe(failure === 'offline');
      } finally {
        cache.clearAppDataCache(cacheKey);
      }
    }
  );

  it.each([false, true])('removes a revoked sibling after a failed refresh even with team staff access %s', async (staff) => {
    const children = [
      { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
      { playerId: 'player-2', playerName: 'Sam', teamId: 'team-1', teamName: 'Bears' }
    ];
    const staffTeams = staff ? [{ teamId: 'team-1', teamName: 'Bears' }] : [];
    scheduleServiceMocks.loadParentScheduleScope
      .mockResolvedValueOnce({ children, staffTeams, profile: {}, isPartial: false })
      .mockResolvedValueOnce({ children: [children[1]], staffTeams, profile: {}, isPartial: false });
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce({
        children, staffTeams,
        events: [
          buildScheduleEvent(1, { opponent: 'Former', isTeamStaff: staff }),
          buildScheduleEvent(2, {
            eventKey: 'team-1::event-2::player-2', childId: 'player-2', childName: 'Sam',
            opponent: 'Current', isTeamStaff: staff
          })
        ]
      })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    renderSchedule('/schedule?scope=family');
    expect((await screen.findAllByText('vs. Former')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh schedule' }));
    expect(await screen.findByText('Unable to refresh schedule while offline. Showing the last loaded schedule.')).toBeTruthy();
    expect(screen.getAllByText('vs. Current').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('vs. Former')).toHaveLength(0);
    expect(screen.queryByRole('option', { name: 'Pat' })).toBeNull();
  });

  it('keeps team and player filters after an empty schedule refresh fails', async () => {
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce({
        children: [
          { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
        ],
        events: []
      })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    renderSchedule();

    expect(await screen.findByText('No events in this filter')).toBeTruthy();
    const teamFilter = screen.getByLabelText('Team filter') as HTMLSelectElement;
    const playerFilter = screen.getByLabelText('Player filter') as HTMLSelectElement;
    expect(teamFilter.innerHTML).toContain('Bears');
    expect(playerFilter.innerHTML).toContain('Pat');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh schedule' }));

    expect(await screen.findByText('Unable to refresh schedule while offline. Showing the last loaded schedule.')).toBeTruthy();
    expect(teamFilter.innerHTML).toContain('Bears');
    expect(playerFilter.innerHTML).toContain('Pat');
  });

  it('emits initial schedule load telemetry for success and failure paths', async () => {
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce({
        children: [
          { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
        ],
        events: []
      })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const { rerender } = render(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('No events in this filter')).toBeTruthy();
    await waitFor(() => {
      expect(initialLoadTelemetryMocks.end).toHaveBeenCalledWith(expect.objectContaining({
        children: 1,
        eventRows: 0,
        groupedEvents: 0
      }));
    });

    initialLoadTelemetryMocks.end.mockClear();
    rerender(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route
            path="/schedule"
            element={<Schedule auth={{
              ...auth,
              user: { ...auth.user!, uid: 'next-user' } as AuthState['user']
            }} />}
          />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Unable to load schedule while offline. Check your connection and try again.')).toBeTruthy();
    await waitFor(() => {
      expect(initialLoadTelemetryMocks.end).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({
          name: 'AppServiceError',
          type: 'network'
        })
      }));
    });
  });

  it('clears zero-event staff teams when the schedule is replaced without staff team data', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [{ teamId: 'team-empty', teamName: 'Empty FC' }],
      isPartial: false
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [],
      events: [],
      staffTeams: [{ teamId: 'team-empty', teamName: 'Empty FC' }]
    });

    const { rerender } = render(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('button', { name: /manage schedule/i })).toBeTruthy();

    rerender(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route
            path="/schedule"
            element={<Schedule auth={{
              ...auth,
              user: null,
              isParent: false,
              roles: []
            }} />}
          />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /manage schedule/i })).toBeNull();
    });
  });

  it('shows a zero-event staff team in the schedule team filter', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [{
        playerId: 'player-1',
        playerName: 'Madison Snider',
        teamId: 'team-parent',
        teamName: 'Jr KC Current'
      }],
      staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }],
      isPartial: false
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{
        playerId: 'player-1',
        playerName: 'Madison Snider',
        teamId: 'team-parent',
        teamName: 'Jr KC Current'
      }],
      events: [buildScheduleEvent(1, {
        teamId: 'team-parent',
        teamName: 'Jr KC Current'
      })],
      staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }]
    });

    renderSchedule('/schedule?scope=staff&teamId=team-owned');

    const teamFilter = await screen.findByLabelText('Team filter');
    expect(within(teamFilter).queryByRole('option', { name: 'Jr KC Current' })).toBeNull();
    expect(within(teamFilter).getByRole('option', { name: 'Vipers' })).toBeTruthy();
    expect((teamFilter as HTMLSelectElement).value).toBe('team-owned');
    expect(screen.queryByLabelText('Player filter')).toBeNull();
    expect(await screen.findByText(/Add games and recurring practices, manage attendance, or connect calendar feeds for Vipers/)).toBeTruthy();
  });

  it('keeps staff selectors, copied agendas, and calendar exports inside staff scope', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    const familyEvent = buildPracticePacketEvent(1, {
      teamId: 'team-family',
      teamName: 'Family Falcons',
      childId: 'player-family',
      childName: 'Avery',
      title: 'Family-only practice',
      isLinkedParentChild: true,
      isTeamStaff: false
    });
    const staffEvent = buildScheduleEvent(2, {
      teamId: 'team-staff',
      teamName: 'Staff Sharks',
      childId: '',
      childName: '',
      opponent: 'Staff-only opponent',
      isLinkedParentChild: false,
      isTeamStaff: true
    });
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [{
        playerId: 'player-family',
        playerName: 'Avery',
        teamId: 'team-family',
        teamName: 'Family Falcons'
      }],
      staffTeams: [{ teamId: 'team-staff', teamName: 'Staff Sharks' }],
      isPartial: false
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{
        playerId: 'player-family',
        playerName: 'Avery',
        teamId: 'team-family',
        teamName: 'Family Falcons'
      }],
      events: [familyEvent, staffEvent],
      staffTeams: [{ teamId: 'team-staff', teamName: 'Staff Sharks' }]
    });
    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite }
    });
    renderSchedule('/schedule?scope=staff');

    const teamFilter = await screen.findByLabelText('Team');
    expect(within(teamFilter).getByRole('option', { name: 'Staff Sharks' })).toBeTruthy();
    expect(within(teamFilter).queryByRole('option', { name: 'Family Falcons' })).toBeNull();
    expect(screen.queryByLabelText('Player')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Upcoming Practices' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy agenda' }));
    await waitFor(() => expect(clipboardWrite).toHaveBeenCalledTimes(1));
    expect(clipboardWrite.mock.calls[0][0]).toContain('Staff-only opponent');
    expect(clipboardWrite.mock.calls[0][0]).not.toContain('Family-only practice');

    fireEvent.click(screen.getByRole('button', { name: '.ics' }));
    await waitFor(() => {
      expect(publicActionMocks.exportCalendarIcsFile).toHaveBeenCalledWith(
        'team-schedule.ics',
        expect.stringContaining('Staff-only opponent')
      );
    });
    expect(publicActionMocks.exportCalendarIcsFile.mock.calls[0][1]).not.toContain('Family-only practice');
  });

  it('includes coached teams in the family agenda without personal RSVP prompts (#5316)', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    const familyEvent = buildPracticePacketEvent(1, {
      teamId: 'team-family',
      teamName: 'Family Falcons',
      childId: 'player-family',
      childName: 'Avery',
      title: 'Family-only practice',
      isDbGame: true,
      isLinkedParentChild: true,
      isTeamStaff: false
    });
    const staffEvent = buildScheduleEvent(2, {
      teamId: 'team-staff',
      teamName: 'Staff Sharks',
      childId: 'staff-team-team-staff',
      childName: 'Staff Sharks',
      opponent: 'Staff-only opponent',
      isLinkedParentChild: false,
      isTeamStaff: true
    });
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [{
        playerId: 'player-family',
        playerName: 'Avery',
        teamId: 'team-family',
        teamName: 'Family Falcons'
      }],
      staffTeams: [{ teamId: 'team-staff', teamName: 'Staff Sharks' }],
      isPartial: false
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{
        playerId: 'player-family',
        playerName: 'Avery',
        teamId: 'team-family',
        teamName: 'Family Falcons'
      }],
      events: [familyEvent, staffEvent],
      staffTeams: [{ teamId: 'team-staff', teamName: 'Staff Sharks' }]
    });
    renderSchedule();

    expect((await screen.findAllByText('Family-only practice')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('vs. Staff-only opponent')).length).toBeGreaterThan(0);

    const rsvpMetric = screen.getByRole('button', { name: 'Show rsvp · this view' });
    expect(within(rsvpMetric).getByText('1')).toBeTruthy();
    expect(screen.getByText('RSVP needed for Avery')).toBeTruthy();
    expect(screen.queryByText('RSVP needed for Staff Sharks')).toBeNull();
    const staffCard = screen.getAllByText('vs. Staff-only opponent').map((title) => title.closest('article')).find(Boolean);
    expect(staffCard).toBeTruthy();
    expect(staffCard?.textContent).not.toMatch(/RSVP needed|Availability needed|Set availability/i);

    const teamFilter = await screen.findByLabelText('Team');
    expect(within(teamFilter).getByRole('option', { name: 'Family Falcons' })).toBeTruthy();
    expect(within(teamFilter).getByRole('option', { name: 'Staff Sharks' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'June 2100 2, 1 event' }));
    const staffDay = screen.getByRole('dialog');
    expect(within(staffDay).getByText('vs. Staff-only opponent')).toBeTruthy();
    expect(within(staffDay).queryByText('RSVP needed')).toBeNull();
    fireEvent.click(within(staffDay).getByRole('button', { name: 'Close calendar events' }));

    fireEvent.click(rsvpMetric);
    expect(screen.getAllByText('Family-only practice').length).toBeGreaterThan(0);
    expect(screen.queryByText('vs. Staff-only opponent')).toBeNull();
  });

  it('exports family, team, and player schedules with native-aware result and failure states', async () => {
    const schedule = buildMixedTeamScheduleResult();
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    publicActionMocks.exportCalendarIcsFile.mockResolvedValueOnce('shared');

    renderSchedule();

    await screen.findByText('For Pat · Bears');
    fireEvent.click(screen.getByRole('button', { name: 'Export calendar' }));

    await waitFor(() => {
      expect(publicActionMocks.exportCalendarIcsFile).toHaveBeenCalledWith(
        'family-schedule.ics',
        expect.stringContaining('Rivals')
      );
      expect(screen.getByText('Calendar file ready to share.')).toBeTruthy();
    });
    expect(publicActionMocks.exportCalendarIcsFile.mock.calls[0][1]).toContain('Practice');

    publicActionMocks.exportCalendarIcsFile.mockResolvedValueOnce('downloaded');
    fireEvent.change(screen.getByLabelText('Team filter'), { target: { value: 'team-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Export calendar' }));

    await waitFor(() => {
      expect(publicActionMocks.exportCalendarIcsFile).toHaveBeenLastCalledWith(
        'family-schedule.ics',
        expect.stringContaining('Practice')
      );
      expect(screen.getByText('Calendar download started.')).toBeTruthy();
    });
    expect(publicActionMocks.exportCalendarIcsFile.mock.calls[1][1]).not.toContain('Rivals');

    publicActionMocks.exportCalendarIcsFile.mockRejectedValueOnce(new Error('Sharing failed. Check device sharing permissions and try again.'));
    fireEvent.change(screen.getByLabelText('Team filter'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Player filter'), { target: { value: 'player-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Export calendar' }));

    await waitFor(() => {
      expect(publicActionMocks.exportCalendarIcsFile).toHaveBeenLastCalledWith(
        'pat-schedule.ics',
        expect.stringContaining('Rivals')
      );
      expect(screen.getByText('Sharing failed. Check device sharing permissions and try again.')).toBeTruthy();
    });
    expect(screen.queryByText('Calendar file ready to share.')).toBeNull();
    expect(screen.queryByText('Calendar download started.')).toBeNull();
  });

  it('prevents overlapping calendar exports while one is pending', async () => {
    const schedule = buildMixedTeamScheduleResult();
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(schedule);
    let resolveExport!: (result: 'downloaded') => void;
    publicActionMocks.exportCalendarIcsFile.mockImplementationOnce(() => new Promise((resolve) => {
      resolveExport = resolve;
    }));

    renderSchedule();

    await screen.findByText('For Pat · Bears');
    const exportButton = screen.getByRole('button', { name: 'Export calendar' });
    fireEvent.click(exportButton);

    await waitFor(() => expect(exportButton).toBeDisabled());
    fireEvent.click(exportButton);
    expect(publicActionMocks.exportCalendarIcsFile).toHaveBeenCalledTimes(1);

    resolveExport('downloaded');
    await waitFor(() => {
      expect(exportButton).not.toBeDisabled();
      expect(screen.getByText('Calendar download started.')).toBeTruthy();
    });
  });

  it('keeps explicitly non-linked same-team rows out of family views and copied agendas', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    const linkedEvent = buildScheduleEvent(1, {
      opponent: 'Linked Lions',
      childId: 'player-1',
      childName: 'Pat',
      isLinkedParentChild: true,
      isTeamStaff: true
    });
    const unrelatedPlayerEvent = buildScheduleEvent(2, {
      eventKey: 'team-1::event-2::player-2::2100-06-02T18:00:00.000Z::game',
      opponent: 'Unrelated Unicorns',
      childId: 'player-2',
      childName: 'Sam',
      isLinkedParentChild: false,
      isTeamStaff: true
    });
    const legacyUnmarkedEvent = buildScheduleEvent(3, {
      opponent: 'Legacy Leopards',
      childId: '',
      childName: '',
      isLinkedParentChild: undefined,
      isTeamStaff: true
    });
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [{
        playerId: 'player-1',
        playerName: 'Pat',
        teamId: 'team-1',
        teamName: 'Bears'
      }],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
      isPartial: false
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{
        playerId: 'player-1',
        playerName: 'Pat',
        teamId: 'team-1',
        teamName: 'Bears'
      }],
      events: [linkedEvent, unrelatedPlayerEvent, legacyUnmarkedEvent],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }]
    });
    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite }
    });

    renderSchedule('/schedule?scope=family&view=calendar');

    expect((await screen.findAllByText('vs. Linked Lions')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('vs. Legacy Leopards').length).toBeGreaterThan(0);
    expect(screen.queryByText('vs. Unrelated Unicorns')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copy agenda' }));
    await waitFor(() => expect(clipboardWrite).toHaveBeenCalledTimes(1));
    expect(clipboardWrite.mock.calls[0][0]).toContain('Linked Lions');
    expect(clipboardWrite.mock.calls[0][0]).toContain('Legacy Leopards');
    expect(clipboardWrite.mock.calls[0][0]).not.toContain('Unrelated Unicorns');
  });

  it('uses fresh staff scope when the cached event summary predates a newly created team', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [
        { teamId: 'team-parent', teamName: 'Jr KC Current' },
        { teamId: 'team-owned', teamName: 'Vipers' }
      ],
      isPartial: false
    });
    appDataCacheMocks.loadCachedAppData.mockResolvedValueOnce({
      children: [{
        playerId: 'player-1',
        playerName: 'Madison Snider',
        teamId: 'team-parent',
        teamName: 'Jr KC Current'
      }],
      events: [buildScheduleEvent(1, {
        teamId: 'team-parent',
        teamName: 'Jr KC Current',
        isTeamStaff: true
      })],
      staffTeams: [{ teamId: 'team-parent', teamName: 'Jr KC Current' }]
    });

    renderSchedule('/schedule?scope=staff&teamId=team-owned');

    expect((await screen.findByLabelText('Team filter') as HTMLSelectElement).value).toBe('team-owned');
    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));

    expect((await screen.findByLabelText('Team to manage') as HTMLSelectElement).value).toBe('team-owned');
    expect(await screen.findByRole('heading', { name: 'Add game for Vipers' })).toBeTruthy();
  });

  it('preserves cached staff access when the fresh scope read is incomplete', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [],
      isPartial: true
    });
    appDataCacheMocks.loadCachedAppData.mockResolvedValueOnce({
      children: [],
      events: [],
      staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }]
    });

    renderSchedule('/schedule?scope=staff&teamId=team-owned');

    expect((await screen.findByLabelText('Team filter') as HTMLSelectElement).value).toBe('team-owned');
    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    expect(await screen.findByRole('heading', { name: 'Add game for Vipers' })).toBeTruthy();
  });

  it('preserves cached parent events when linked child validation is incomplete', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [],
      isPartial: true
    });
    appDataCacheMocks.loadCachedAppData.mockResolvedValueOnce({
      children: [{
        playerId: 'player-1',
        playerName: 'Madison Snider',
        teamId: 'team-parent',
        teamName: 'Jr KC Current'
      }],
      events: [buildScheduleEvent(1, {
        teamId: 'team-parent',
        teamName: 'Jr KC Current',
        isTeamStaff: false
      })],
      staffTeams: []
    });

    renderSchedule('/schedule?teamId=team-parent');

    const teamFilter = await screen.findByLabelText('Team filter');
    expect(within(teamFilter).getByRole('option', { name: 'Jr KC Current' })).toBeTruthy();
    expect((teamFilter as HTMLSelectElement).value).toBe('team-parent');
    expect(await screen.findByText('Next up')).toBeTruthy();
  });

  it('removes cached events, filters, and management access when fresh scope revokes the team', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [],
      isPartial: false
    });
    appDataCacheMocks.loadCachedAppData.mockResolvedValueOnce({
      children: [],
      events: [buildScheduleEvent(1, {
        teamId: 'team-owned',
        teamName: 'Vipers',
        isTeamStaff: true
      })],
      staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }]
    });

    renderSchedule('/schedule?scope=staff&teamId=team-owned');

    const teamFilter = await screen.findByLabelText('Team filter');
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /manage schedule/i })).toBeNull();
      expect(within(teamFilter).queryByRole('option', { name: 'Vipers' })).toBeNull();
      expect((teamFilter as HTMLSelectElement).value).toBe('');
    });
  });

  it('ignores a delayed staff-scope response from the previous account', async () => {
    let resolvePreviousScope!: (scope: {
      profile: Record<string, unknown>;
      children: [];
      staffTeams: Array<{ teamId: string; teamName: string }>;
      isPartial: false;
    }) => void;
    scheduleServiceMocks.loadParentScheduleScope
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolvePreviousScope = resolve;
      }));
    appDataCacheMocks.loadCachedAppData
      .mockResolvedValue({ children: [], events: [], staffTeams: [] });

    const previousAuth = {
      ...auth,
      user: { ...auth.user!, uid: 'previous-user' } as AuthState['user']
    };
    const nextAuth = {
      ...auth,
      user: { ...auth.user!, uid: 'next-user' } as AuthState['user']
    };
    const { rerender } = render(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={previousAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    rerender(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={nextAuth} />} />
        </Routes>
      </MemoryRouter>
    );
    resolvePreviousScope({
      profile: {},
      children: [],
      staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }],
      isPartial: false
    });

    const teamFilter = await screen.findByLabelText('Team filter');
    await waitFor(() => {
      expect(within(teamFilter).queryByRole('option', { name: 'Vipers' })).toBeNull();
    });
  });

  it('ignores an older schedule result that finishes after a newer refresh', async () => {
    let resolveOlderSchedule!: (result: ReturnType<typeof buildScopedScheduleResult>) => void;
    scheduleServiceMocks.loadParentSchedule
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveOlderSchedule = resolve;
      }))
      .mockResolvedValueOnce(buildScopedScheduleResult('team-new', 'Vipers', 2));

    renderSchedule();

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
    });
    const resumeAt = Date.now() + (6 * 60 * 1000);
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(resumeAt);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    dateNow.mockRestore();

    const teamFilter = await screen.findByLabelText('Team filter');
    expect(await within(teamFilter).findByRole('option', { name: 'Vipers' })).toBeTruthy();

    await act(async () => {
      resolveOlderSchedule(buildScopedScheduleResult('team-old', 'Bears', 1));
    });

    await waitFor(() => {
      expect(within(teamFilter).queryByRole('option', { name: 'Bears' })).toBeNull();
      expect(within(teamFilter).getByRole('option', { name: 'Vipers' })).toBeTruthy();
    });
  });

  it('ignores a delayed schedule result from the previous account', async () => {
    let resolvePreviousSchedule!: (result: ReturnType<typeof buildScopedScheduleResult>) => void;
    scheduleServiceMocks.loadParentSchedule
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolvePreviousSchedule = resolve;
      }))
      .mockResolvedValueOnce(buildScopedScheduleResult('team-next', 'Vipers', 2));
    const previousAuth = {
      ...auth,
      user: { ...auth.user!, uid: 'previous-user' } as AuthState['user']
    };
    const nextAuth = {
      ...auth,
      user: { ...auth.user!, uid: 'next-user' } as AuthState['user']
    };
    const { rerender } = render(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={previousAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
    });
    rerender(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={nextAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    const teamFilter = await screen.findByLabelText('Team filter');
    expect(await within(teamFilter).findByRole('option', { name: 'Vipers' })).toBeTruthy();

    await act(async () => {
      resolvePreviousSchedule(buildScopedScheduleResult('team-old', 'Bears', 1));
    });

    await waitFor(() => {
      expect(within(teamFilter).queryByRole('option', { name: 'Bears' })).toBeNull();
      expect(within(teamFilter).getByRole('option', { name: 'Vipers' })).toBeTruthy();
    });
  });

  it('ignores an older overlapping staff-scope refresh for the same account', async () => {
    let resolveOlderScope!: (scope: {
      profile: Record<string, unknown>;
      children: [];
      staffTeams: Array<{ teamId: string; teamName: string }>;
      isPartial: false;
    }) => void;
    scheduleServiceMocks.loadParentScheduleScope
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveOlderScope = resolve;
      }))
      .mockResolvedValueOnce({
        profile: {},
        children: [],
        staffTeams: [{ teamId: 'team-new', teamName: 'Vipers' }],
        isPartial: false
      });
    appDataCacheMocks.loadCachedAppData
      .mockResolvedValue({ children: [], events: [], staffTeams: [] });

    renderSchedule('/schedule?scope=staff');

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh schedule' }));
    const teamFilter = await screen.findByLabelText('Team filter');
    expect(await within(teamFilter).findByRole('option', { name: 'Vipers' })).toBeTruthy();

    resolveOlderScope({
      profile: {},
      children: [],
      staffTeams: [{ teamId: 'team-old', teamName: 'Bears' }],
      isPartial: false
    });

    await waitFor(() => {
      expect(within(teamFilter).queryByRole('option', { name: 'Bears' })).toBeNull();
      expect(within(teamFilter).getByRole('option', { name: 'Vipers' })).toBeTruthy();
    });
  });

  it('retains staff choices with empty events during pending rediscovery, then honors authoritative removal', async () => {
    const child = { teamId: 'team-parent', teamName: 'Parent Team', playerId: 'child', playerName: 'Child' };
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {}, children: [child], staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }], isPartial: true
    });
    let finishDiscovery!: (value: any) => void;
    scheduleServiceMocks.loadParentSchedule.mockImplementationOnce((_user: unknown, options: any) => {
      // Model the service contract: only explicitly opted-in callers receive this early payload.
      if (options.previewParentChildren) options.onPartial({ children: [child], events: [], staffTeams: [], isPartial: true });
      return new Promise((resolve) => { finishDiscovery = resolve; });
    });
    renderSchedule('/schedule?scope=staff');
    const teamFilter = await screen.findByLabelText('Team filter');
    expect(await within(teamFilter).findByRole('option', { name: 'Vipers' })).toBeTruthy();
    await waitFor(() => expect(finishDiscovery).toBeTypeOf('function'));
    expect(scheduleServiceMocks.loadParentSchedule.mock.calls[0][1].previewParentChildren).not.toBe(true);
    expect(screen.getByRole('button', { name: /manage schedule/i })).toBeTruthy();
    await act(async () => finishDiscovery({ children: [child], events: [], staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }], isPartial: false }));
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({ profile: {}, children: [child], staffTeams: [], isPartial: false });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({ children: [child], events: [], staffTeams: [], isPartial: false });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh schedule' }));
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Vipers' })).toBeNull());
    expect(screen.queryByRole('button', { name: /manage schedule/i })).toBeNull();
  });

  it('keeps a verified in-app-created staff team from a partial scope response in the filter and editor', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [{ teamId: 'team-owned', teamName: 'Vipers' }],
      isPartial: true
    });
    appDataCacheMocks.loadCachedAppData.mockResolvedValueOnce({
      children: [],
      events: [buildScheduleEvent(1, {
        teamId: 'team-parent',
        teamName: 'Jr KC Current',
        isTeamStaff: true
      })],
      staffTeams: [{ teamId: 'team-parent', teamName: 'Jr KC Current' }]
    });

    renderSchedule('/schedule?scope=staff&teamId=team-owned');

    const teamFilter = await screen.findByLabelText('Team filter');
    expect(await within(teamFilter).findByRole('option', { name: 'Vipers' })).toBeTruthy();
    expect((teamFilter as HTMLSelectElement).value).toBe('team-owned');

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));

    expect(await screen.findByRole('heading', { name: 'Add game for Vipers' })).toBeTruthy();
    expect((screen.getByLabelText('Team to manage') as HTMLSelectElement).value).toBe('team-owned');
  });

  it('routes generic staff card opens to the game hub helper on mobile', () => {
    expect(getGenericEventDetailPath(buildScheduleEvent(1, {
      isTeamStaff: true,
      myRsvp: 'not_responded'
    }) as any, true)).toBe('/schedule/team-1/event-1?childId=player-1&section=game');
    expect(getGenericEventDetailPath(buildScheduleEvent(1, {
      isTeamStaff: false,
      myRsvp: 'not_responded'
    }) as any, true)).toBe('/schedule/team-1/event-1?childId=player-1&section=availability');
    expect(getGenericEventDetailPath(buildScheduleEvent(1, {
      isTeamStaff: false,
      myRsvp: 'going',
      assignments: [{ role: 'Snack bar', value: '', claimable: true }]
    }) as any, true)).toBe('/schedule/team-1/event-1?childId=player-1&section=assignments');
    expect(getGenericEventDetailPath(buildScheduleEvent(1, {
      isTeamStaff: false,
      myRsvp: 'going',
      assignments: [],
      rideshareSummary: { requests: 1, offerCount: 0, pending: 0, confirmed: 0, seatsLeft: 0, isFull: false }
    }) as any, true)).toBe('/schedule/team-1/event-1?childId=player-1&section=rideshare');
    expect(getGenericEventDetailPath(buildScheduleEvent(1, {
      id: 'practice-1',
      type: 'practice',
      isDbGame: false,
      practiceHomePacketSummary: '2 drills',
      isTeamStaff: true
    }) as any, true)).toBe('/schedule/team-1/practice-1?childId=player-1&section=game');
  });

  it('opens the game hub from mobile staff schedule cards', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());

    const { container } = render(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={auth} />} />
          <Route path="/schedule/:teamId/:eventId" element={<RouteProbe />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('Next up');

    const nextUpLink = container.querySelector('.schedule-next-card');
    expect(nextUpLink?.getAttribute('href')).toBe('/schedule/team-1/event-1?childId=player-1&section=game');

    fireEvent.click(nextUpLink as HTMLAnchorElement);

    await waitFor(() => {
      expect(screen.getByTestId('route-probe').textContent).toBe('/schedule/team-1/event-1?childId=player-1&section=game');
    });
  });

  it('routes desktop parent queue links through generic assignment and rideshare detail paths', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, {
          myRsvp: 'going',
          assignments: [{ role: 'Snack bar', value: '', claimable: true }]
        }),
        buildScheduleEvent(2, {
          eventKey: 'team-1::event-2::player-1::2100-06-02T18:00:00.000Z::game',
          id: 'event-2',
          date: new Date('2100-06-02T18:00:00.000Z'),
          myRsvp: 'going',
          assignments: [],
          rideshareSummary: { requests: 1, offerCount: 0, pending: 0, confirmed: 0, seatsLeft: 0, isFull: false }
        })
      ]
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/schedule']}>
        <Routes>
          <Route path="/schedule" element={<Schedule auth={auth} />} />
          <Route path="/schedule/:teamId/:eventId" element={<RouteProbe />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('Parent queue');

    const queueLinks = Array.from(container.querySelectorAll('.schedule-action-queue a')).map((link) => link.getAttribute('href'));

    expect(queueLinks).toContain('/schedule/team-1/event-1?childId=player-1&section=assignments');
    expect(queueLinks).toContain('/schedule/team-1/event-2?childId=player-1&section=rideshare');
  });

  it('shows a five-item mobile action queue with task-specific child links', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1),
        buildPracticePacketEvent(2, { myRsvp: 'going' }),
        buildScheduleEvent(3, {
          myRsvp: 'going',
          isTeamStaff: true,
          assignments: [{ role: 'Snack bar', value: '', claimable: true }]
        }),
        buildScheduleEvent(4, {
          myRsvp: 'going',
          rideshareSummary: { requests: 1, offerCount: 0, pending: 0, confirmed: 0, seatsLeft: 0, isFull: false }
        }),
        buildScheduleEvent(5),
        buildScheduleEvent(6, {
          myRsvp: 'going',
          assignments: [{ role: 'Drinks', value: '', claimable: true }]
        })
      ]
    });

    const { container } = renderSchedule();

    expect(await screen.findByText('Needs attention')).toBeTruthy();
    const queueLinks = Array.from(container.querySelectorAll('.schedule-action-queue-mobile a'));
    expect(queueLinks).toHaveLength(5);
    expect(queueLinks.map((link) => link.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining('RSVP needed for Pat'),
      expect.stringContaining('Packet ready: 2 drills'),
      expect.stringContaining('1 open assignment'),
      expect.stringContaining('1 ride request')
    ]));
    expect(queueLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/schedule/team-1/event-1?childId=player-1&section=availability',
      '/schedule/team-1/practice-2?childId=player-1&section=game',
      '/schedule/team-1/event-3?childId=player-1&section=game',
      '/schedule/team-1/event-4?childId=player-1&section=rideshare',
      '/schedule/team-1/event-5?childId=player-1&section=availability'
    ]);
  });

  it('omits the mobile action queue when the active filter has no actions', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [buildScheduleEvent(1, { myRsvp: 'going' })]
    });

    const { container } = renderSchedule();

    expect((await screen.findAllByText('vs. Rivals')).length).toBeGreaterThan(0);
    expect(container.querySelector('.schedule-action-queue-mobile')).toBeNull();
    expect(screen.queryByText('Needs attention')).toBeNull();
  });

  it('keeps the desktop parent queue backed by actions beyond the current list window', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: Array.from({ length: 22 }, (_, index) => buildScheduleEvent(index + 1, {
        myRsvp: 'going',
        assignments: index === 21 ? [{ role: 'Snack bar', value: '', claimable: true }] : []
      }))
    });

    renderSchedule();

    expect(await screen.findByText('Showing 10 of 22 events')).toBeTruthy();
    expect(screen.getByText('1 open assignment')).toBeTruthy();
  });

  it('keeps the mobile action queue backed by actions beyond the current list window', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: Array.from({ length: 22 }, (_, index) => buildScheduleEvent(index + 1, {
        myRsvp: 'going',
        assignments: index === 21 ? [{ role: 'Snack bar', value: '', claimable: true }] : []
      }))
    });

    const { container } = renderSchedule();

    expect(await screen.findByText('Showing 10 of 22 events')).toBeTruthy();
    expect(container.querySelector('.schedule-action-queue-mobile')?.textContent).toContain('1 open assignment');
  });

  it('counts only actionable packets in non-packet schedule summaries', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildPracticePacketEvent(1, {
          practicePacketCompletions: [{ childId: 'player-1', status: 'completed' }]
        })
      ]
    });

    renderSchedule();

    expect(await screen.findByText('1 event · 0 RSVP needed in this view · 0 packets')).toBeTruthy();
  });

  it('counts staff team schedule availability in the RSVP summary when the card needs action', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
      isPartial: false
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [],
      events: [
        buildScheduleEvent(1, {
          eventKey: 'team-1::event-1::staff-team-team-1::2100-06-01T18:00:00.000Z::game',
          childId: 'staff-team-team-1',
          childName: 'Bears',
          isStaffTeamScope: true,
          isLinkedParentChild: false,
          isTeamStaff: true,
          myRsvp: 'not_responded',
          myRsvpNoteHydrated: false
        })
      ]
    });

    renderSchedule('/schedule?scope=staff');

    expect(await screen.findByText('1 event · 1 RSVP needed in this view · 0 packets')).toBeTruthy();
    expect(screen.getAllByText('Availability needed').length).toBeGreaterThan(0);
    expect(screen.getAllByText('RSVP needed').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'June 2100 1, 1 event' }));
    expect(within(screen.getByRole('dialog')).getByText('RSVP needed')).toBeTruthy();
  });

  it('shows an exact zero for an unchecked game that is locked and for an empty filter', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [{ playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }],
      events: [buildScheduleEvent(1, { availabilityLocked: true, myRsvpNoteHydrated: false })]
    });

    renderSchedule();
    expect(await screen.findByText('1 event · 0 RSVP needed in this view · 0 packets')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show practices' }));
    expect(await screen.findByText('0 events · 0 RSVP needed in this view · 0 packets')).toBeTruthy();
  });

  it('excludes locked staff team schedule availability from the RSVP summary', async () => {
    scheduleServiceMocks.loadParentScheduleScope.mockResolvedValueOnce({
      profile: {},
      children: [],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
      isPartial: false
    });
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [],
      events: [
        buildScheduleEvent(1, {
          eventKey: 'team-1::event-1::staff-team-team-1::2100-06-01T18:00:00.000Z::game',
          childId: 'staff-team-team-1',
          childName: 'Bears',
          isStaffTeamScope: true,
          isLinkedParentChild: false,
          isTeamStaff: true,
          myRsvp: 'not_responded',
          availabilityLocked: true
        })
      ]
    });

    renderSchedule('/schedule?scope=staff');

    expect(await screen.findByText('1 event · 0 RSVP needed in this view · 0 packets')).toBeTruthy();
    expect(screen.queryByText('Availability needed')).toBeNull();
  });

  it('reuses cached open assignment counts across schedule summaries and view changes', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    const assignments = [
      { role: 'Snack bar', claimable: true, value: '' },
      { role: 'Bench help', claimable: true, claim: { claimedByUserId: 'parent-2' } },
      { role: 'Water', claimable: true, value: 'Filled' }
    ];
    const assignmentFilterSpy = vi.spyOn(assignments, 'filter');

    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, {
          myRsvp: 'going',
          assignments,
          openAssignmentCount: 1,
          rideshareSummary: { requests: 2, offerCount: 0, pending: 0, confirmed: 0, seatsLeft: 0, isFull: false }
        })
      ]
    });

    const { container } = renderSchedule();

    await waitFor(() => {
      expect(screen.getAllByText('1 task open').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('1 open assignment')).toBeTruthy();
    expect(screen.getAllByText('2 ride requests').length).toBeGreaterThan(0);
    expect(assignmentFilterSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Filters and views' }));
    expect(container.querySelector('.schedule-control-panel')?.textContent || '').toContain('1Tasks');

    fireEvent.click(screen.getAllByRole('button', { name: 'Calendar' })[0]!);
    fireEvent.click(screen.getAllByRole('button', { name: 'List' })[0]!);

    await waitFor(() => {
      expect(screen.getAllByText('1 task open').length).toBeGreaterThan(0);
    });
    expect(assignmentFilterSpy).not.toHaveBeenCalled();
  });

  it('shows assignment and rideshare indicators on mobile schedule rows', async () => {
    shellLayoutMocks.isDesktopWeb = false;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, {
          myRsvp: 'going',
          openAssignmentCount: 1,
          rideshareSummary: { requests: 0, offerCount: 1, pending: 0, confirmed: 0, seatsLeft: 4, isFull: false }
        })
      ]
    });

    const { container } = renderSchedule();

    const mobileRow = await waitFor(() => {
      const row = container.querySelector('.schedule-event-row-detail');
      expect(row).toBeTruthy();
      return row as HTMLAnchorElement;
    });

    expect(mobileRow.textContent).toContain('1 task open');
    expect(mobileRow.textContent).toContain('4 seats open');
  });

  it('shows the remaining event count when only one more event is hidden', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: Array.from({ length: 21 }, (_, index) => buildScheduleEvent(index + 1, {
        opponent: `Rivals ${index + 1}`
      }))
    });

    renderSchedule();

    expect(await screen.findByText('Showing 10 of 21 events')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 10 more' })).toBeTruthy();
    expect(screen.getAllByText('vs. Rivals 10').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('vs. Rivals 11')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Show 10 more' }));

    expect((await screen.findAllByText('vs. Rivals 20')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Show 1 more' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));

    expect((await screen.findAllByText('vs. Rivals 21')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Show 1 more' })).toBeNull();
  });

  it('resets expanded rows and hides the coach AI manager when switching to family scope', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
      events: Array.from({ length: 16 }, (_, index) => buildScheduleEvent(index + 1, {
        isTeamStaff: true,
        opponent: `Rivals ${index + 1}`
      }))
    });

    render(
      <MemoryRouter initialEntries={['/schedule?scope=staff']}>
        <Routes>
          <Route path="/schedule" element={<ScheduleNavigationHarness />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Showing 10 of 16 events')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Manage schedule with AI' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show 6 more' }));
    await waitFor(() => {
      expect(screen.queryByText('Showing 10 of 16 events')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Go family schedule' }));

    expect(await screen.findByText('Showing 10 of 16 events')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Manage schedule with AI' })).toBeNull();
  });

  it('paginates practice packet rows while keeping the all-packet summary count', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: Array.from({ length: 21 }, (_, index) => buildPracticePacketEvent(index + 1))
    });

    renderSchedule('/schedule?view=packets');

    expect(await screen.findByText('21 practice packets need review')).toBeTruthy();
    expect(screen.getByText('Showing 10 of 21 packets')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 10 more' })).toBeTruthy();
    expect(screen.getByText('Practice Packet 10')).toBeTruthy();
    expect(screen.queryByText('Practice Packet 11')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show 10 more' }));

    expect(await screen.findByText('Practice Packet 20')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 1 more' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));

    expect(await screen.findByText('Practice Packet 21')).toBeTruthy();
    expect(screen.getByText('21 practice packets need review')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show 1 more' })).toBeNull();
  });

  it('does not show packet pagination when only non-packet past events are hidden', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        ...Array.from({ length: 5 }, (_, index) => buildPracticePacketEvent(index + 1, {
          date: new Date(Date.UTC(2025, 5, index + 1, 18, 0, 0))
        })),
        ...Array.from({ length: 25 }, (_, index) => buildScheduleEvent(index + 6, {
          date: new Date(Date.UTC(2025, 5, index + 6, 18, 0, 0))
        }))
      ]
    });

    renderSchedule('/schedule?filter=past-all&view=packets');

    expect(await screen.findByText('Practice Packet 5')).toBeTruthy();
    expect(screen.getByText('All visible packets are handled')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText('Showing 5 of 5 packets')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Show 10 more' })).toBeNull();
    });
  });

  it('applies schedule team and view query params on direct links', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Wolves' }
      ],
      events: [
        buildScheduleEvent(1, {
          eventKey: 'team-1::event-1::player-1::2100-06-01T18:00:00.000Z::game',
          teamId: 'team-1',
          teamName: 'Bears',
          opponent: 'Bears Opponent'
        }),
        buildScheduleEvent(2, {
          eventKey: 'team-2::event-2::player-2::2100-06-02T18:00:00.000Z::game',
          teamId: 'team-2',
          teamName: 'Wolves',
          childId: 'player-2',
          childName: 'Sam',
          opponent: 'Wolves Opponent'
        })
      ]
    });

    renderSchedule('/schedule?teamId=team-2&view=packets');

    await screen.findByText('No practice packets in this filter');
    expect((screen.getByLabelText('Team filter') as HTMLSelectElement).value).toBe('team-2');
    expect(screen.getByRole('link', { name: 'Packets' }).getAttribute('aria-current')).toBe('page');
  });

  it('clears URL-scoped team and player filters when schedule query params disappear', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
        { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Wolves' }
      ],
      events: [
        buildScheduleEvent(1, {
          eventKey: 'team-1::event-1::player-1::2100-06-01T18:00:00.000Z::game',
          teamId: 'team-1',
          teamName: 'Bears'
        }),
        buildScheduleEvent(2, {
          eventKey: 'team-2::event-2::player-2::2100-06-02T18:00:00.000Z::game',
          teamId: 'team-2',
          teamName: 'Wolves',
          childId: 'player-2',
          childName: 'Sam'
        })
      ]
    });

    render(
      <MemoryRouter initialEntries={['/schedule?teamId=team-2&playerId=player-2']}>
        <Routes>
          <Route path="/schedule" element={<ScheduleNavigationHarness />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect((screen.getByLabelText('Team filter') as HTMLSelectElement).value).toBe('team-2');
      expect((screen.getByLabelText('Player filter') as HTMLSelectElement).value).toBe('player-2');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Go root schedule' }));

    await waitFor(() => {
      expect((screen.getByLabelText('Team filter') as HTMLSelectElement).value).toBe('');
      expect((screen.getByLabelText('Player filter') as HTMLSelectElement).value).toBe('');
    });
  });

  it('uses schedule metric buttons to switch filters and packet view', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1),
        buildScheduleEvent(2, {
          eventKey: 'team-1::practice-2::player-1::2100-06-02T18:00:00.000Z::practice',
          id: 'practice-2',
          type: 'practice',
          isDbGame: false,
          title: 'Skills practice',
          opponent: null,
          myRsvp: 'going'
        }),
        buildPracticePacketEvent(3, {
          myRsvp: 'going'
        })
      ]
    });

    renderSchedule();

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('status', { name: 'Loading schedule' })).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Show games' }));
    expect((screen.getAllByLabelText('Schedule filter')[0] as HTMLSelectElement).value).toBe('upcoming-games');
    expect(screen.getByRole('button', { name: 'Show games' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Show rsvp · this view' }));
    expect((screen.getAllByLabelText('Schedule filter')[0] as HTMLSelectElement).value).toBe('availability');
    expect(screen.getByRole('button', { name: 'Show rsvp · this view' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Show packets' }));
    expect(screen.getByRole('button', { name: 'Show packets' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('link', { name: 'Packets' }).getAttribute('aria-current')).toBe('page');
  });

  it('labels calendar-only imports without contradicting the RSVP-needed metric', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [buildScheduleEvent(1, {
        isDbGame: false,
        isImported: true,
        sourceType: 'calendar',
        sourceLabel: 'Imported calendar',
        myRsvp: 'not_responded'
      })]
    });

    renderSchedule();

    expect((await screen.findAllByText('Calendar only')).length).toBeGreaterThan(0);
    expect(screen.getByText('Imported')).toBeTruthy();
    expect(screen.queryByText('RSVP needed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show rsvp · this view' }).textContent).toContain('0');
  });

  it('renders web-created tournament game metadata and the create tournament flow', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, {
          isTeamStaff: true,
          competitionType: 'tournament',
          tournament: {
            divisionName: '10U Gold',
            bracketName: 'Gold Bracket',
            roundName: 'Semifinal',
            poolName: 'Pool A',
            slotAssignments: {
              home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
              away: { sourceType: 'game_result', gameId: 'R1G2', outcome: 'winner' }
            },
            standings: {
              poolName: '10U Gold / Pool A',
              rows: [
                { rank: 1, teamName: 'Tigers', wins: 2, losses: 0, points: 6 },
                { rank: 2, teamName: 'Lions', record: '1-1', points: 3 }
              ],
              isOverridden: true
            }
          }
        })
      ]
    });

    renderSchedule();

    expect((await screen.findAllByText('10U Gold / Gold Bracket / Semifinal')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Pool: Pool A/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('10U Gold / Pool A standings').length).toBeGreaterThan(0);
    expect(screen.getAllByText('#1 Tigers (2-0, 6 pts)').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));

    expect(await screen.findByRole('heading', { name: 'Start a new tournament block' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New tournament block' }));
    expect(await screen.findByRole('heading', { name: 'Add tournament for Bears' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /create tournament/i })).toBeTruthy();
  });

  it('adds and removes tournament game rows while preserving the remaining row', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'New tournament block' }));
    expect(await screen.findByRole('heading', { name: 'Add tournament for Bears' })).toBeTruthy();

    expect(screen.getByText('Game 1')).toBeTruthy();
    expect(screen.queryByText('Game 2')).toBeNull();
    expect(screen.getByRole('button', { name: /add another game/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /remove/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /add another game/i }));
    expect(screen.getByText('Game 2')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Game 2 opponent'), { target: { value: 'Lions' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove game 1' }));

    expect(screen.queryByText('Game 2')).toBeNull();
    expect((screen.getByLabelText('Game 1 opponent') as HTMLInputElement).value).toBe('Lions');
    expect(screen.queryByRole('button', { name: /remove game/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^create tournament$/i }));

    expect((await screen.findAllByText('Tournament division is required.')).length).toBeGreaterThan(0);
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
  });

  const reviewTournament = () => fireEvent.click(screen.getByRole('button', { name: /^Create tournament$/ }));
  const tournamentConfirmation = () => screen.queryByRole('button', { name: 'Create tournament anyway' });
  const editTournament = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  async function fillTournament(starts: string[]) {
    fireEvent.click(await screen.findByRole('button', { name: 'New tournament block' }));
    editTournament('Tournament division', '10U Gold');
    editTournament('Tournament bracket', 'Gold Bracket');
    editTournament('Tournament round', 'Semifinal');
    starts.forEach((start, index) => {
      const game = index + 1;
      if (index) fireEvent.click(screen.getByRole('button', { name: 'Add another game' }));
      editTournament(`Game ${game} opponent`, `Opponent ${game}`);
      editTournament(`Game ${game} starts`, start);
      editTournament(`Game ${game} ends`, '2026-06-25T20:00');
    });
  }

  const pastTournamentStart = '2026-06-23T18:30';
  const futureTournamentStart = '2026-06-25T18:30';
  const tournamentNow = '2026-06-24T18:30';

  async function openTournamentTools() {
    vi.setSystemTime(new Date(tournamentNow));
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    renderSchedule();
    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
  }

  it('reviews every past tournament row and only saves the full block on separate confirmation', async () => {
    await openTournamentTools();
    const starts = [pastTournamentStart, futureTournamentStart, pastTournamentStart];
    await fillTournament(starts);
    let finishSave!: () => void;
    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());

    reviewTournament();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
    reviewTournament();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Tournament created and schedule refreshed.')).toBeNull();
    const localStart = new Date(pastTournamentStart).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    expect(screen.getByRole('alert').textContent).toContain(`Game 1 (${localStart}); Game 3 (${localStart})`);
    expect(screen.getByDisplayValue('Opponent 2')).toBeTruthy();

    const confirm = tournamentConfirmation()!;
    act(() => {
      confirm.click();
      confirm.click();
    });
    expect((screen.getByRole('button', { name: 'Creating tournament' }) as HTMLButtonElement).disabled).toBe(true);
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledWith('team-1', expect.objectContaining({
      games: starts.map((startDate, index) => expect.objectContaining({
        startDate: new Date(startDate), opponent: `Opponent ${index + 1}`
      }))
    }), auth.user);
    await act(async () => finishSave());
    expect(await screen.findByText('Tournament created and schedule refreshed.')).toBeTruthy();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'New tournament block' }));
    expect((screen.getByLabelText('Tournament division') as HTMLInputElement).value).toBe('');
  });

  it('validates invalid tournament rows before presenting any past-start warning', async () => {
    await openTournamentTools();
    await fillTournament([pastTournamentStart, futureTournamentStart]);
    for (const [start, error] of [
      ['', 'Game start time is required.'],
      ['2026-06-25T20:00', 'Game end time must be after the start time.']
    ]) {
      editTournament('Game 2 starts', start);
      reviewTournament();
      expect(screen.getAllByText(error).length).toBeGreaterThan(0);
      expect(tournamentConfirmation()).toBeNull();
      expect(screen.getByDisplayValue('Opponent 1')).toBeTruthy();
    }
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
  });

  it('discards tournament consent on edits and permits corrected future-only starts immediately', async () => {
    await openTournamentTools();
    await fillTournament([pastTournamentStart, futureTournamentStart]);
    reviewTournament();
    for (const change of [
      () => editTournament('Game 2 starts', '2026-06-25T19:00'),
      () => editTournament('Game 1 opponent', 'Edited opponent'),
      () => { fireEvent.click(screen.getByRole('button', { name: 'Add another game' })); fireEvent.click(screen.getByRole('button', { name: 'Remove game 3' })); },
      () => { editTournament('Game 1 starts', futureTournamentStart); editTournament('Game 1 starts', pastTournamentStart); }
    ]) {
      expect(tournamentConfirmation()).toBeTruthy();
      change();
      expect(tournamentConfirmation()).toBeNull();
      reviewTournament();
      expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
    }
    editTournament('Game 1 starts', futureTournamentStart);
    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockResolvedValueOnce(['game-1', 'game-2']);
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    reviewTournament();
    expect(await screen.findByText('Tournament created and schedule refreshed.')).toBeTruthy();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp.mock.calls[0][1].games[0].opponent).toBe('Edited opponent');
  });

  it.each([0, 1])('resamples tournament starts on confirmation (%i ms past the boundary)', async (offset) => {
    await openTournamentTools();
    await fillTournament([pastTournamentStart, futureTournamentStart]);
    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockResolvedValueOnce(['game-1', 'game-2']);
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    reviewTournament();
    vi.setSystemTime(new Date(futureTournamentStart).getTime() + offset);
    fireEvent.click(tournamentConfirmation()!);
    if (offset) {
      expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toMatch(/Game 1.*Game 2/);
      fireEvent.click(tournamentConfirmation()!);
    }
    expect(await screen.findByText('Tournament created and schedule refreshed.')).toBeTruthy();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledTimes(1);
  });

  it('requires fresh consent on a tournament retry and keeps the service error visible during review', async () => {
    await openTournamentTools();
    await fillTournament([pastTournamentStart]);
    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockRejectedValueOnce(new Error('Tournament save denied.'));
    reviewTournament();
    fireEvent.click(tournamentConfirmation()!);
    expect(await screen.findByText('Tournament save denied.')).toBeTruthy();
    expect(tournamentConfirmation()).toBeNull();
    expect(screen.getByDisplayValue('Opponent 1')).toBeTruthy();
    reviewTournament();
    expect(screen.getByText('Tournament save denied.')).toBeTruthy();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);

    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockResolvedValueOnce(['game-1']);
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    fireEvent.click(tournamentConfirmation()!);
    expect(await screen.findByText('Tournament created and schedule refreshed.')).toBeTruthy();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledTimes(2);
  });

  it('retires the tournament confirmation when canceling, closing, or pressing Escape', async () => {
    await openTournamentTools();
    for (const close of [
      () => fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ })),
      () => fireEvent.click(screen.getByRole('button', { name: 'Close tournament shell' })),
      () => fireEvent.keyDown(screen.getByRole('dialog', { name: 'Create tournament block' }), { key: 'Escape' })
    ]) {
      await fillTournament([pastTournamentStart]);
      expect(tournamentConfirmation()).toBeNull();
      reviewTournament();
      expect(tournamentConfirmation()).toBeTruthy();
      close();
      expect(screen.queryByRole('dialog', { name: 'Create tournament block' })).toBeNull();
    }
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
  });

  async function renderScopedTournamentTools() {
    vi.setSystemTime(new Date(tournamentNow));
    const { ScheduleStaffTools } = await import('../components/schedule/ScheduleStaffTools');
    const teams = [
      { teamId: 'team-1', teamName: 'Bears', playerCount: 0, eventCount: 0, calendarUrls: [] },
      { teamId: 'team-2', teamName: 'Wolves', playerCount: 0, eventCount: 0, calendarUrls: [] }
    ];
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onStatusMessage = vi.fn();
    const onClearError = vi.fn();
    const tools = (teamId: string, currentAuth: AuthState, open: boolean) => (
      <ScheduleStaffTools {...{ open, onRefresh, onStatusMessage, onClearError }}
        auth={currentAuth} selectedTeamId={teamId} manageableTeamOptions={teams} />
    );
    const view = render(tools('team-1', auth, true));
    return {
      setScope: (teamId: string, currentAuth = auth, open = true) => view.rerender(tools(teamId, currentAuth, open)),
      onRefresh,
      onStatusMessage
    };
  }

  const otherTournamentUser = { ...auth, user: { ...auth.user!, uid: 'other-user' } };

  it('retires tournament consent when the staff section, team, or account changes', async () => {
    const { setScope } = await renderScopedTournamentTools();
    for (const switchScope of [
      () => { setScope('team-1', auth, false); setScope('team-1'); },
      () => { setScope('team-2'); setScope('team-1'); },
      () => setScope('team-1', otherTournamentUser)
    ]) {
      await fillTournament([pastTournamentStart]);
      reviewTournament();
      expect(tournamentConfirmation()).toBeTruthy();
      switchScope();
      expect(screen.queryByRole('dialog', { name: 'Create tournament block' })).toBeNull();
    }
    await fillTournament([pastTournamentStart]);
    reviewTournament();
    expect(tournamentConfirmation()).toBeTruthy();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
  });

  it.each(['save success', 'save failure', 'refresh'])('ignores retired tournament %s after team or account changes', async (phase) => {
    const { setScope, onRefresh, onStatusMessage } = await renderScopedTournamentTools();
    let settle!: () => void;
    const pending = new Promise<void>((resolve, reject) => {
      settle = phase === 'save failure' ? () => reject(new Error('Retired tournament error')) : resolve;
    });
    const save = scheduleServiceMocks.createScheduledTournamentBlockForApp;
    if (phase === 'refresh') {
      save.mockResolvedValueOnce(['game-1']);
      onRefresh.mockReturnValueOnce(pending);
    } else {
      save.mockReturnValueOnce(pending);
    }
    await fillTournament([pastTournamentStart]);
    reviewTournament();
    fireEvent.click(tournamentConfirmation()!);
    expect(save).toHaveBeenCalledTimes(1);
    if (phase === 'refresh') {
      await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
      expect((screen.getByRole('button', { name: 'New tournament block' }) as HTMLButtonElement).disabled).toBe(true);
      setScope('team-2');
    } else {
      setScope('team-1', otherTournamentUser);
    }

    await fillTournament([pastTournamentStart]);
    reviewTournament();
    await act(async () => settle());
    expect(tournamentConfirmation()).toBeTruthy();
    expect(screen.queryByText('Retired tournament error')).toBeNull();
    expect(onStatusMessage).not.toHaveBeenCalledWith('Tournament created and schedule refreshed.');
    expect(onRefresh).toHaveBeenCalledTimes(phase === 'refresh' ? 1 : 0);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('shows tournament game field errors without losing entered values', async () => {
    vi.setSystemTime(new Date('2026-06-24T18:30'));
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(buildStaffScheduleResult())
      .mockResolvedValueOnce(buildStaffScheduleResult());
    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockResolvedValueOnce(['game-1']);

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'New tournament block' }));
    expect(await screen.findByRole('heading', { name: 'Add tournament for Bears' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tournament division'), { target: { value: '10U Gold' } });
    fireEvent.change(screen.getByLabelText('Tournament bracket'), { target: { value: 'Gold Bracket' } });
    fireEvent.change(screen.getByLabelText('Tournament round'), { target: { value: 'Semifinal' } });
    fireEvent.change(screen.getByLabelText('Tournament pool'), { target: { value: 'Pool A' } });
    fireEvent.change(screen.getByLabelText('Game 1 location'), { target: { value: 'Main Gym' } });
    fireEvent.change(screen.getByLabelText('Game 1 notes'), { target: { value: 'Bring dark jerseys' } });
    fireEvent.change(screen.getByLabelText('Game 1 opponent'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Game 1 starts'), { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: /^create tournament$/i }));

    expect((await screen.findAllByText('Game opponent is required.')).length).toBeGreaterThan(0);
    expect(screen.getByText('Game start time is required.')).toBeTruthy();
    expect(screen.getByDisplayValue('10U Gold')).toBeTruthy();
    expect(screen.getByDisplayValue('Pool A')).toBeTruthy();
    expect(screen.getByDisplayValue('Main Gym')).toBeTruthy();
    expect(screen.getByDisplayValue('Bring dark jerseys')).toBeTruthy();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Game 1 opponent'), { target: { value: 'Tigers' } });
    fireEvent.change(screen.getByLabelText('Game 1 starts'), { target: { value: '2026-06-24T18:30' } });
    fireEvent.change(screen.getByLabelText('Game 1 ends'), { target: { value: '2026-06-24T20:00' } });
    editTournament('Game 1 arrival', '2026-06-24T18:00');
    fireEvent.click(screen.getByRole('button', { name: /^create tournament$/i }));

    await waitFor(() => {
      expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledWith('team-1', expect.objectContaining({
        divisionName: '10U Gold',
        poolName: 'Pool A',
        games: [expect.objectContaining({
          opponent: 'Tigers',
          location: 'Main Gym',
          notes: 'Bring dark jerseys'
        })]
      }), auth.user);
    });
  });

  it('validates, submits, and reloads every game in a multi-game tournament block', async () => {
    vi.setSystemTime(new Date('2026-06-24T18:30'));
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(buildStaffScheduleResult())
      .mockResolvedValueOnce({
        children: buildStaffScheduleResult().children,
        events: [
          buildScheduleEvent(2, {
            isTeamStaff: true,
            opponent: 'Tigers',
            competitionType: 'tournament',
            tournament: { divisionName: '10U Gold', bracketName: 'Gold Bracket', roundName: 'Semifinal', poolName: 'Pool A' }
          }),
          buildScheduleEvent(3, {
            isTeamStaff: true,
            opponent: 'Lions',
            competitionType: 'tournament',
            tournament: { divisionName: '10U Gold', bracketName: 'Gold Bracket', roundName: 'Semifinal', poolName: 'Pool A' }
          })
        ]
      });
    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockResolvedValueOnce(['game-1', 'game-2']);

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'New tournament block' }));
    expect(await screen.findByRole('heading', { name: 'Add tournament for Bears' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tournament division'), { target: { value: '10U Gold' } });
    fireEvent.change(screen.getByLabelText('Tournament bracket'), { target: { value: 'Gold Bracket' } });
    fireEvent.change(screen.getByLabelText('Tournament round'), { target: { value: 'Semifinal' } });
    fireEvent.change(screen.getByLabelText('Tournament pool'), { target: { value: 'Pool A' } });
    fireEvent.change(screen.getByLabelText('Game 1 opponent'), { target: { value: 'Tigers' } });
    fireEvent.change(screen.getByLabelText('Game 1 location'), { target: { value: 'Main Gym' } });
    fireEvent.change(screen.getByLabelText('Game 1 starts'), { target: { value: '2026-06-24T18:30' } });
    fireEvent.change(screen.getByLabelText('Game 1 ends'), { target: { value: '2026-06-24T20:00' } });
    fireEvent.click(screen.getByRole('button', { name: /add another game/i }));

    fireEvent.click(screen.getByRole('button', { name: /^create tournament$/i }));
    expect((await screen.findAllByText('Game opponent is required.')).length).toBeGreaterThan(0);
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Game 1 opponent') as HTMLInputElement).value).toBe('Tigers');

    fireEvent.change(screen.getByLabelText('Game 2 opponent'), { target: { value: 'Lions' } });
    const firstLocation = screen.getByLabelText('Game 1 location');
    const secondLocation = screen.getByLabelText('Game 2 location');
    const hint = (field: HTMLElement) => document.getElementById(field.getAttribute('aria-describedby') || '');
    const setLocation = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

    expect(hint(firstLocation)).toBeNull();
    expect(hint(secondLocation)).toBeNull();
    setLocation(firstLocation, 'Legacy East');
    setLocation(secondLocation, 'Dad’s');
    expect(hint(firstLocation)?.textContent).toBe(
      'Add a venue type such as Gym or a street address to show Forecast. You can still save this location.'
    );
    expect(hint(secondLocation)?.textContent).toBe(
      'Add a venue or street address to show Directions and Forecast. You can still save this location.'
    );
    expect(hint(firstLocation)?.id).not.toBe(hint(secondLocation)?.id);
    setLocation(secondLocation, 'Blue Valley Rec');
    expect(hint(secondLocation)?.textContent).toBe(hint(firstLocation)?.textContent);
    setLocation(firstLocation, 'Main Gym');
    expect(hint(firstLocation)).toBeNull();
    fireEvent.change(screen.getByLabelText('Game 2 starts'), { target: { value: '2026-06-25T18:30' } });
    fireEvent.change(screen.getByLabelText('Game 2 ends'), { target: { value: '2026-06-25T20:00' } });

    fireEvent.click(screen.getByRole('button', { name: /^create tournament$/i }));

    await waitFor(() => {
      expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledWith('team-1', expect.objectContaining({
        divisionName: '10U Gold',
        bracketName: 'Gold Bracket',
        roundName: 'Semifinal',
        poolName: 'Pool A',
        games: [
          expect.objectContaining({ opponent: 'Tigers', location: 'Main Gym' }),
          expect.objectContaining({ opponent: 'Lions', location: 'Blue Valley Rec' })
        ]
      }), auth.user);
    });

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
    });
    expect((await screen.findAllByText('10U Gold / Gold Bracket / Semifinal')).length).toBeGreaterThan(0);
    expect(await screen.findByText('Tournament created and schedule refreshed.')).toBeTruthy();
    expect((await screen.findAllByText('vs. Tigers')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('vs. Lions')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: 'Add tournament for Bears' })).toBeNull();
  });

  it('shows tournament save errors without refreshing or clearing the attempted block', async () => {
    vi.setSystemTime(new Date('2026-06-24T18:30'));
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    scheduleServiceMocks.createScheduledTournamentBlockForApp.mockRejectedValueOnce(new Error('Tournament save denied.'));

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'New tournament block' }));
    expect(await screen.findByRole('heading', { name: 'Add tournament for Bears' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tournament division'), { target: { value: '10U Gold' } });
    fireEvent.change(screen.getByLabelText('Tournament bracket'), { target: { value: 'Gold Bracket' } });
    fireEvent.change(screen.getByLabelText('Tournament round'), { target: { value: 'Semifinal' } });
    fireEvent.change(screen.getByLabelText('Tournament pool'), { target: { value: 'Pool A' } });
    fireEvent.change(screen.getByLabelText('Game 1 opponent'), { target: { value: 'Tigers' } });
    fireEvent.change(screen.getByLabelText('Game 1 location'), { target: { value: 'Main Gym' } });
    fireEvent.change(screen.getByLabelText('Game 1 starts'), { target: { value: '2026-06-24T18:30' } });
    fireEvent.click(screen.getByRole('button', { name: /^create tournament$/i }));

    expect(await screen.findByText('Tournament save denied.')).toBeTruthy();
    expect(screen.getByDisplayValue('10U Gold')).toBeTruthy();
    expect(screen.getByDisplayValue('Gold Bracket')).toBeTruthy();
    expect(screen.getByDisplayValue('Semifinal')).toBeTruthy();
    expect(screen.getByDisplayValue('Pool A')).toBeTruthy();
    expect(screen.getByDisplayValue('Tigers')).toBeTruthy();
    expect(screen.getByDisplayValue('Main Gym')).toBeTruthy();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
  });

  it.each(['list', 'compact', 'calendar', 'packets'])('renders the %s view for a read-only parent without loading staff tools', async (view) => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, {
          isTeamStaff: false
        })
      ]
    });

    renderSchedule(`/schedule?view=${view}`);

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('status', { name: 'Loading schedule' })).toBeNull();
    });
    expect(screen.queryByRole('button', { name: /manage schedule/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New tournament block' })).toBeNull();
    expect(staffToolsLoaderMocks.load).not.toHaveBeenCalled();
  });

  it('opens the tournament shell from a staff action and cancels without creating data', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    expect(await screen.findByRole('heading', { name: 'Start a new tournament block' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add tournament for Bears' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New tournament block' }));

    expect(await screen.findByRole('heading', { name: 'Add tournament for Bears' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tournament division'), { target: { value: '10U Gold' } });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('heading', { name: 'Start a new tournament block' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add tournament for Bears' })).toBeNull();
    expect(screen.queryByDisplayValue('10U Gold')).toBeNull();
    expect(scheduleServiceMocks.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
  });

  it('does not label scheduled games with default 0-0 scores as final results', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, {
          status: 'scheduled',
          liveStatus: 'scheduled',
          homeScore: 0,
          awayScore: 0
        })
      ]
    });

    renderSchedule();

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('status', { name: 'Loading schedule' })).toBeNull();
    });
    expect(screen.queryByText('Final 0-0')).toBeNull();
    expect(screen.queryByText('0-0')).toBeNull();
  });

  it('shows saved scores for past games even before status flips to completed', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce({
      children: [
        { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
      ],
      events: [
        buildScheduleEvent(1, {
          date: new Date(Date.now() - (4 * 60 * 60 * 1000)),
          status: 'scheduled',
          liveStatus: 'scheduled',
          homeScore: 21,
          awayScore: 14
        })
      ]
    });

    renderSchedule('/schedule?filter=recent-results');

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('status', { name: 'Loading schedule' })).toBeNull();
    });
    expect(screen.getByText('21-14')).toBeTruthy();
  });

  it('requests older past-event pages for every linked team, even without events in the default window', async () => {
    const seededPastEvent = buildScheduleEvent(1, {
      eventKey: 'team-1::event-1::player-1::past::game',
      date: new Date(Date.now() - (30 * 24 * 60 * 60 * 1000))
    });
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce({
        children: [
          { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' },
          { playerId: 'player-2', playerName: 'Sam', teamId: 'team-2', teamName: 'Wolves' }
        ],
        events: [seededPastEvent]
      })
      .mockResolvedValueOnce({
        children: [],
        events: []
      });

    renderSchedule();

    expect(await screen.findByText('No events in this filter')).toBeTruthy();
    fireEvent.change(screen.getAllByLabelText('Schedule filter')[0], { target: { value: 'past-all' } });

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
    });

    const secondCall = scheduleServiceMocks.loadParentSchedule.mock.calls[1];
    const scheduleRangeByTeam = secondCall[1]?.scheduleRangeByTeam;
    expect(scheduleRangeByTeam).toBeTruthy();
    expect(Object.keys(scheduleRangeByTeam).sort()).toEqual(['team-1', 'team-2']);
    expect(scheduleRangeByTeam['team-1'].endDate.getTime()).toBe(seededPastEvent.date.getTime() - 1);
    expect(scheduleRangeByTeam['team-2'].endDate.getTime()).toBeGreaterThan(Date.now() - (410 * 24 * 60 * 60 * 1000));
    expect(scheduleRangeByTeam['team-2'].endDate.getTime()).toBeLessThan(Date.now() - (390 * 24 * 60 * 60 * 1000));
  });

  it('shows permission-specific copy when a loaded schedule refresh is denied', async () => {
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce({
        children: [
          { playerId: 'player-1', playerName: 'Pat', teamId: 'team-1', teamName: 'Bears' }
        ],
        events: []
      })
      .mockRejectedValueOnce(new Error('Permission denied for schedule refresh'));

    renderSchedule();

    expect(await screen.findByText('No events in this filter')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh schedule' }));

    expect(await screen.findByText('Unable to refresh schedule because access was denied. Showing the last loaded schedule.')).toBeTruthy();
  });

  it('keeps a dedicated labeled close control alongside the text close action in the calendar picker', () => {
    const source = readFileSync(resolveAppSourcePath('src/pages/Schedule.tsx'), 'utf8');

    expect(source).toContain('aria-label="Close calendar events"');
    expect(source).toContain('>\n              Close\n            </button>');
  });

  it('keeps list pagination props in sync with the parent schedule view', () => {
    const source = readFileSync(resolveAppSourcePath('src/pages/Schedule.tsx'), 'utf8');

    expect(source).toContain('function ScheduleList({ events, totalCount, visibleCount, pageSize, canShowMore, loadingMore, preferGameHubForStaff, onShowMore, scope, auth, onDeleted }');
    expect(source).toContain('function CompactScheduleList({ events, totalCount, visibleCount, pageSize, canShowMore, loadingMore, preferGameHubForStaff, onShowMore, scope }');
    expect(source).toContain("{loadingMore ? 'Loading more…' : `Show ${Math.min(pageSize, remainingCount || pageSize)} more`}");
  });

  it('keeps Schedule read loading paths on the shared async operation helper', () => {
    const source = readFileSync(resolveAppSourcePath('src/pages/Schedule.tsx'), 'utf8');

    expect(source).toContain('loading: scheduleReadLoading');
    expect(source).toContain('run: runScheduleRead');
    expect(source).toContain('loading: loadingPastHistory');
    expect(source).toContain('run: runPastHistoryRead');
    expect(source).toContain('return runScheduleRead(');
    expect(source).toContain('const loaded = await runPastHistoryRead(');
    expect(source).not.toContain('const [loadingPastHistory, setLoadingPastHistory]');
  });

  it('keeps staff management implementation behind the deferred component boundary', () => {
    const scheduleSource = readFileSync(resolveAppSourcePath('src/pages/Schedule.tsx'), 'utf8');
    const staffToolsSource = readFileSync(resolveAppSourcePath('src/components/schedule/ScheduleStaffTools.tsx'), 'utf8');

    expect(scheduleSource).toContain('void loadScheduleStaffTools()');
    expect(scheduleSource).toContain('.catch(() =>');
    expect(scheduleSource).not.toContain("from '../components/schedule/ScheduleStaffTools'");
    expect(scheduleSource).not.toContain('createScheduledGameForApp');
    expect(scheduleSource).not.toContain('createScheduledPracticeForApp');
    expect(scheduleSource).not.toContain('function ScheduleGameCreatePanel');
    expect(scheduleSource).not.toContain('function ScheduleTournamentCreatePanel');
    expect(scheduleSource).not.toContain('function SchedulePracticeCreatePanel');
    expect(scheduleSource).not.toContain('function ScheduleAiImportPanel');
    expect(scheduleSource).not.toContain('function ScheduleCsvImportPanel');
    expect(scheduleSource).not.toContain('function CalendarSourcePanel');
    expect(staffToolsSource).toContain('function ScheduleGameCreatePanel');
    expect(staffToolsSource).toContain('function CalendarSourcePanel');
  });

  it('shows a graceful fallback when schedule staff tools fail to load', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    staffToolsLoaderMocks.load.mockRejectedValueOnce(new Error('Chunk load failed'));

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load schedule tools');
    expect(screen.queryByText('Loading schedule tools…')).toBeNull();
  });

  it('retries schedule staff tools after a transient load failure', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    const RecoveredScheduleTools = () => <div>Recovered schedule tools</div>;
    staffToolsLoaderMocks.load
      .mockRejectedValueOnce(new Error('Temporary schedule tools failure'))
      .mockResolvedValueOnce({
        default: RecoveredScheduleTools,
        ScheduleStaffTools: RecoveredScheduleTools
      });

    renderSchedule();

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry schedule tools' }));

    expect(await screen.findByText('Recovered schedule tools')).toBeTruthy();
    expect(staffToolsLoaderMocks.load).toHaveBeenCalledTimes(2);
  });

  it('defers tracker config loading on mobile until staff tools are opened and caches the result', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockResolvedValueOnce(inventory([
      { id: 'config-1', name: 'Varsity Tracker' }
    ]));

    renderSchedule();

    expect(await screen.findByRole('button', { name: /manage schedule/i })).toBeTruthy();
    expect(scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp).not.toHaveBeenCalled();
    expect(staffToolsLoaderMocks.load).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));

    await waitFor(() => {
      expect(staffToolsLoaderMocks.load).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledWith('team-1', auth.user, { purpose: 'single-create', isCurrent: expect.any(Function), includeNameWindow: true });
    });
    expect((await screen.findAllByRole('option', { name: 'Varsity Tracker' })).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));
    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));

    await waitFor(() => {
      expect(screen.getAllByRole('option', { name: 'Varsity Tracker' }).length).toBeGreaterThan(0);
    });
    expect(staffToolsLoaderMocks.load).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledTimes(1);
  });

  it('shows Manage schedule for multi-team staff and opens to a team selector before tools', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildMultiTeamStaffScheduleResult());

    renderSchedule();

    expect(await screen.findByRole('button', { name: /manage schedule/i })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add game for Bears' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));

    expect(await screen.findByRole('heading', { name: 'Choose the team to manage' })).toBeTruthy();
    expect(screen.getByLabelText('Team to manage')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add game for Bears' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Add practice for Bears' })).toBeNull();
  });

  it('uses the Manage schedule team selector to reveal and submit team-specific staff tools', async () => {
    scheduleServiceMocks.loadParentSchedule
      .mockResolvedValueOnce(buildMultiTeamStaffScheduleResult())
      .mockResolvedValueOnce(buildMultiTeamStaffScheduleResult());
    scheduleServiceMocks.createScheduledGameForApp.mockResolvedValueOnce('game-2');

    renderSchedule('/schedule?teamId=team-1');

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    expect(await screen.findByRole('heading', { name: 'Add game for Bears' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Team to manage'), { target: { value: 'team-2' } });

    expect(await screen.findByRole('heading', { name: 'Add game for Wolves' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New tournament block' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Add external calendar' })).toBeTruthy();

    fireEvent.change(screen.getAllByLabelText('Opponent')[0], { target: { value: 'Falcons' } });
    fireEvent.change(screen.getAllByLabelText('Location')[0], { target: { value: 'West Gym' } });
    fireEvent.click(screen.getByRole('button', { name: /^create game$/i }));

    await waitFor(() => {
      expect(scheduleServiceMocks.createScheduledGameForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.createScheduledGameForApp).toHaveBeenCalledWith('team-2', expect.objectContaining({
        opponent: 'Falcons',
        location: 'West Gym'
      }), auth.user);
    });
    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('heading', { name: 'Add game for Wolves' })).toBeTruthy();
    });
  });

  it('ignores stale tracker configs when staff switch teams before loading finishes', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildMultiTeamStaffScheduleResult());
    const configResolvers = new Map<string, (configs: ReturnType<typeof inventory>) => void>();
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockImplementation((teamId: string) => new Promise((resolve) => {
      configResolvers.set(teamId, resolve);
    }));

    renderSchedule();

    await screen.findByRole('button', { name: /manage schedule/i });
    fireEvent.change(screen.getByLabelText('Team filter'), { target: { value: 'team-1' } });
    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));
    await waitFor(() => expect(configResolvers.has('team-1')).toBe(true));

    fireEvent.change(screen.getByLabelText('Team filter'), { target: { value: 'team-2' } });
    await waitFor(() => expect(configResolvers.has('team-2')).toBe(true));

    configResolvers.get('team-2')?.(inventory([{ id: 'config-2', name: 'Wolves Tracker' }]));
    expect((await screen.findAllByRole('option', { name: 'Wolves Tracker' })).length).toBeGreaterThan(0);

    configResolvers.get('team-1')?.(inventory([{ id: 'config-1', name: 'Bears Tracker' }]));
    await waitFor(() => expect(screen.queryAllByRole('option', { name: 'Bears Tracker' })).toHaveLength(0));
    expect(screen.getAllByRole('option', { name: 'Wolves Tracker' }).length).toBeGreaterThan(0);
  });

  it('lets staff team selection override a non-manageable page team filter', async () => {
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildMixedTeamScheduleResult());

    renderSchedule('/schedule?teamId=team-3');

    fireEvent.click(await screen.findByRole('button', { name: /manage schedule/i }));
    expect(await screen.findByRole('heading', { name: 'Choose the team to manage' })).toBeTruthy();
    expect((screen.getByLabelText('Team filter') as HTMLSelectElement).value).toBe('team-3');

    fireEvent.change(screen.getByLabelText('Team to manage'), { target: { value: 'team-2' } });

    expect(await screen.findByRole('heading', { name: 'Add game for Wolves' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Add external calendar' })).toBeTruthy();
  });

  it('hides desktop staff schedule tools until Manage schedule is opened', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());

    renderSchedule();

    expect(await screen.findByRole('button', { name: /manage schedule/i })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add game for Bears' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Add external calendar' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));

    expect(await screen.findByRole('heading', { name: 'Add game for Bears' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Add external calendar' })).toBeTruthy();
  });

  it('loads desktop tracker configs when Manage schedule exposes inline game creation', async () => {
    shellLayoutMocks.isDesktopWeb = true;
    scheduleServiceMocks.loadParentSchedule.mockResolvedValueOnce(buildStaffScheduleResult());
    let resolveConfigLoad: ((configs: ReturnType<typeof inventory>) => void) | null = null;
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockImplementationOnce(() => new Promise((resolve) => {
      resolveConfigLoad = resolve;
    }));

    renderSchedule();

    expect(await screen.findByRole('button', { name: /manage schedule/i })).toBeTruthy();
    expect(scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /manage schedule/i }));

    expect(await screen.findByRole('heading', { name: 'Add game for Bears' })).toBeTruthy();

    await waitFor(() => {
      expect(scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledWith('team-1', auth.user, { purpose: 'single-create', isCurrent: expect.any(Function), includeNameWindow: true });
    });
    expect(screen.getByLabelText('Tracker config')).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Loading tracker configs' })).toBeTruthy();

    if (!resolveConfigLoad) {
      throw new Error('Expected the tracker config request to start when Manage schedule opened.');
    }
    (resolveConfigLoad as (configs: ReturnType<typeof inventory>) => void)(inventory([
      { id: 'config-1', name: 'Basketball Standard' }
    ]));

    expect((await screen.findAllByRole('option', { name: 'Basketball Standard' })).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Tracker config')).not.toBeDisabled();
  });

  it('refreshes events on entry and quick resume without forcing staff discovery until explicit refresh', async () => {
    const cachedSummary = {
      children: [],
      events: [],
      staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }]
    };
    appDataCacheMocks.getCachedAppData.mockReturnValue(cachedSummary as any);
    appDataCacheMocks.loadCachedAppData.mockImplementation(async (_key, loader, options) => (
      options?.force ? loader() : cachedSummary
    ));
    scheduleServiceMocks.loadParentSchedule.mockResolvedValue(cachedSummary);

    renderSchedule('/schedule?scope=staff');

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentScheduleScope).toHaveBeenCalledTimes(1);
    });
    expect(scheduleServiceMocks.loadParentScheduleScope).toHaveBeenLastCalledWith(auth.user, { force: false });
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(1));
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenLastCalledWith(auth.user, expect.objectContaining({ force: false }));

    // Foreground resume refreshes events even within the staff cache TTL.
    const resumeAt = Date.now() + 10_000;
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(resumeAt);
    try {
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    } finally {
      dateNow.mockRestore();
    }

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentScheduleScope).toHaveBeenCalledTimes(2);
    });
    expect(scheduleServiceMocks.loadParentScheduleScope).toHaveBeenLastCalledWith(auth.user, { force: false });
    expect(appDataCacheMocks.loadCachedAppData).toHaveBeenLastCalledWith(
      'parent-schedule:test-user',
      expect.any(Function),
      expect.objectContaining({ force: true })
    );
    await waitFor(() => expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(2));
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenLastCalledWith(auth.user, expect.objectContaining({ force: false }));

    // Explicit Refresh schedule forces both staff discovery and event reads.
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh schedule' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentScheduleScope).toHaveBeenCalledTimes(3);
      expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenCalledTimes(3);
    });
    expect(scheduleServiceMocks.loadParentScheduleScope).toHaveBeenLastCalledWith(auth.user, { force: true });
    expect(scheduleServiceMocks.loadParentSchedule).toHaveBeenLastCalledWith(auth.user, expect.objectContaining({ force: true }));
    expect(appDataCacheMocks.loadCachedAppData).toHaveBeenLastCalledWith(
      'parent-schedule:test-user',
      expect.any(Function),
      expect.objectContaining({ force: true })
    );
  });
});
