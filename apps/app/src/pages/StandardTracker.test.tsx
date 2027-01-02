// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStandardTrackerSessionKey } from '../lib/standardTrackerSession';
import { setLivePlaysAppUid } from '../lib/livePlaysScope';
import type { openStandardLivePlays } from '../lib/adapters/legacyLivePlaysHost';
import type { AuthState } from '../lib/types';

const preview = vi.hoisted(() => ({ enabled: false, open: vi.fn(), project: vi.fn() }));
vi.mock('../lib/standardLivePlaysFlag', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/standardLivePlaysFlag')>()),
  get STANDARD_LIVE_PLAYS_ENABLED() { return preview.enabled; }
}));
vi.mock('../lib/adapters/legacyLivePlaysHost', () => ({ openStandardLivePlays: preview.open }));
vi.mock('../lib/adapters/liveVolleyballView', () => ({ projectVolleyballView: preview.project }));

const scheduleServiceMocks = vi.hoisted(() => ({
  loadHomeScoringPlayers: vi.fn(),
  loadOpponentScoringPlayers: vi.fn(),
  loadOpponentStatsForGame: vi.fn(),
  loadParentScheduleEventDetail: vi.fn(),
  loadScorekeeperStatTrackerConfigsForApp: vi.fn(),
  adjustGameScore: vi.fn(),
  resolveLiveGameClockSnapshot: (game: { liveClockMs: number; liveClockRunning: boolean; liveClockUpdatedAt: Date }) => ({
    effectiveClockMs: game.liveClockMs + (game.liveClockRunning ? Date.now() - game.liveClockUpdatedAt.getTime() : 0)
  })
}));

const statTrackingMocks = vi.hoisted(() => {
  let lastService: any = null;

  function normalizeScore(score: any) {
    return {
      homeScore: Math.max(0, Number(score?.homeScore || 0)),
      awayScore: Math.max(0, Number(score?.awayScore || 0))
    };
  }

  function normalizeStatKey(value: unknown) {
    return String(value || '').trim().toLowerCase();
  }

  function isScoringStatKey(statKey: string) {
    return statKey === 'pts' || statKey === 'points' || statKey === 'goals' || statKey === 'goal';
  }

  type TrackerOptions = Parameters<typeof import('../lib/statTrackingService').createDefaultStatTrackingService>[0];
  const createDefaultStatTrackingService = vi.fn((options: TrackerOptions): unknown => {
    let currentScore = normalizeScore(options.initialScore);
    const log = [...(options.initialEventLog ?? [])];
    const service = {
      recordEvent: vi.fn(async (_teamId: string, _gameId: string, input: any, user: any) => {
        const statKey = normalizeStatKey(input?.undoData?.statKey);
        const value = Number(input?.undoData?.value || 0);
        const scoreBefore = { ...currentScore };
        const scoreAfter = { ...currentScore };
        if (isScoringStatKey(statKey)) {
          if (input?.teamSide === 'away') scoreAfter.awayScore += value;
          else scoreAfter.homeScore += value;
        }
        const entry = {
          eventId: `event-${log.length + 1}`,
          event: {
            text: input?.text || '',
            gameTime: input?.clock || '',
            period: input?.period || '',
            timestamp: input?.timestamp || 0,
            type: 'stat' as const,
            playerId: input?.undoData?.playerId || '',
            statKey,
            value,
            isOpponent: input?.undoData?.isOpponent === true,
            createdBy: user?.uid || ''
          },
          scoreBefore,
          scoreAfter,
          aggregateStatKey: statKey,
          aggregateDelta: value,
          aggregatePlayerId: input?.undoData?.playerId || null,
          isOpponent: input?.undoData?.isOpponent === true,
          opponentStatsEntryId: null,
          opponentStatsEntryBefore: null,
          opponentStatsEntryAfter: null,
          playerName: input?.playerName || 'Player',
          playerNumber: input?.playerNumber || ''
        };
        currentScore = scoreAfter;
        log.push(entry);
        return entry;
      }),
      undoLastEvent: vi.fn(async () => {
        const entry = log.pop() || null;
        if (entry) currentScore = { ...entry.scoreBefore };
        return entry;
      }),
      getEventLog: vi.fn(() => log.map((entry) => ({ ...entry, event: { ...entry.event } }))),
      getCurrentScore: vi.fn(() => ({ ...currentScore }))
    };
    lastService = service;
    return service;
  });

  return {
    createDefaultStatTrackingService,
    getLastService: () => lastService
  };
});

const countStatEvents = vi.hoisted(() => vi.fn<(teamId: string, gameId: string) => Promise<number>>());
vi.mock('../lib/adapters/legacyStatTrackingDb', () => ({ countStatEvents, splitPlayerStatsByVisibility: (_config: unknown, stats: unknown) => ({ publicStats: stats, privateStats: {} }) }));

vi.mock('../lib/scheduleService', () => scheduleServiceMocks);
vi.mock('../lib/statTrackingService', () => ({
  createDefaultStatTrackingService: statTrackingMocks.createDefaultStatTrackingService
}));

import { StandardTracker } from './StandardTracker';

const auth: AuthState = {
  user: {
    uid: 'coach-1',
    email: 'coach@example.com',
    displayName: 'Coach Carter'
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

const parentAuth: AuthState = {
  ...auth,
  roles: ['parent'],
  isParent: true,
  isCoach: false
};

function buildEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'game-1',
    teamId: 'team-1',
    teamName: 'Bears',
    type: 'game',
    isDbGame: true,
    isCancelled: false,
    canUpdateScore: true,
    statTrackerConfigId: 'cfg-soccer',
    opponent: 'Wolves',
    homeScore: 1,
    awayScore: 0,
    isHome: true,
    liveClockPeriod: 'H1',
    ...overrides
  } as any;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function configureDefaultMocks() {
  scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
    events: [buildEvent()],
    children: []
  });
  scheduleServiceMocks.loadScorekeeperStatTrackerConfigsForApp.mockResolvedValue([
    {
      id: 'cfg-soccer',
      name: 'Soccer standard',
      baseType: 'Soccer',
      columns: ['GOALS', 'SHOTS'],
      statDefinitions: [
        { id: 'goals', label: 'GOALS' },
        { id: 'shots', label: 'SHOTS' }
      ]
    }
  ]);
  scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([
    { id: 'p1', name: 'Avery Smith', number: '12', points: 0, fouls: 0, stats: { goals: 0, shots: 2 } },
    { id: 'p2', name: 'Blake Jones', number: '7', points: 0, fouls: 0, stats: { goals: 1, shots: 0 } }
  ]);
  scheduleServiceMocks.loadOpponentScoringPlayers.mockResolvedValue([]);
  scheduleServiceMocks.loadOpponentStatsForGame.mockResolvedValue({});
}

function renderTracker(authOverride = auth) {
  return render(
    <MemoryRouter initialEntries={['/schedule/team-1/game-1/track']}>
      <Routes>
        <Route path="/schedule/:teamId/:eventId/track" element={<StandardTracker auth={authOverride} />} />
      </Routes>
    </MemoryRouter>
  );
}

function installTestLocalStorage() {
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        values.set(key, String(value));
      }),
      removeItem: vi.fn((key: string) => {
        values.delete(key);
      }),
      clear: vi.fn(() => {
        values.clear();
      })
    }
  });
}

describe('StandardTracker', () => {
  beforeEach(() => {
    preview.enabled = false;
    setLivePlaysAppUid(null);
    vi.restoreAllMocks();
    vi.clearAllMocks();
    countStatEvents.mockReset().mockResolvedValue(0);
    installTestLocalStorage();
    configureDefaultMocks();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it('keeps a preview inspect-only before opening, while open, and after Back', async () => {
    preview.enabled = true;
    setLivePlaysAppUid(auth.user!.uid);
    const handle = { reload: vi.fn(), close: vi.fn() };
    preview.open.mockImplementation(({ scope, emit }) => {
      emit({ kind: 'unavailable', scope, revision: 1 });
      return handle;
    });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ opponentTeamId: 'linked', livePlaysSportHint: 'volleyball', livePlaysManagerHint: true })]
    });
    scheduleServiceMocks.loadOpponentScoringPlayers.mockResolvedValue([
      { id: 'p2', name: 'Taylor Guard', number: '9', stats: {} }
    ]);
    renderTracker();
    const launch = await screen.findByRole('button', { name: 'Live plays' });
    const buttons = screen.getAllByRole('button', { name: /add one|Undo last/ });
    expect(buttons.length).toBeGreaterThan(2);
    for (const button of buttons) expect(button).toBeDisabled();
    for (const name of ['Avery Smith', 'Taylor Guard']) {
      const field = screen.getByRole('textbox', { name: new RegExp('Notes.*' + name) });
      const log = screen.getByRole('button', { name: new RegExp('Log.*' + name) });
      fireEvent.change(field, { target: { value: 'Observation for ' + name } });
      fireEvent.click(log);
      const remove = screen.getByRole('button', { name: new RegExp('Remove note.*' + name) });
      expect(remove).toBeEnabled();
      fireEvent.click(remove);
      expect(screen.queryByText('Observation for ' + name)).not.toBeInTheDocument();
      fireEvent.click(log);
    }
    fireEvent.click(launch);
    expect(screen.queryByRole('button', { name: /Remove note/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Live plays' })).toHaveFocus();
    expect(await screen.findByText('Live situation unavailable.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /add one/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(handle.reload).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Back to stats' }));
    expect(handle.close).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Live plays' })).toHaveFocus();
    expect(screen.getByText('Stats are read-only. Return to Game hub.')).toBeVisible();
    for (const name of ['Avery Smith', 'Taylor Guard']) {
      expect(screen.getByRole('textbox', { name: new RegExp('Notes.*' + name) })).toHaveValue('Observation for ' + name);
      const remove = screen.getByRole('button', { name: new RegExp('Remove note.*' + name) });
      expect(remove).toBeEnabled();
      fireEvent.click(remove);
      expect(screen.queryByText('Observation for ' + name)).not.toBeInTheDocument();
    }
    for (const button of buttons) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(statTrackingMocks.getLastService().recordEvent).not.toHaveBeenCalled();
    expect(statTrackingMocks.getLastService().undoLastEvent).not.toHaveBeenCalled();
    // The shared telemetry storage-availability probe immediately removes its test key.
    expect(vi.mocked(window.localStorage.setItem).mock.calls.filter(
      ([key, value]) => key !== '__allplays_storage_test__' || value !== '1'
    )).toEqual([]);
    expect(countStatEvents).toHaveBeenCalledTimes(1);
  });

  it('ticks only an admitted running preview clock between reader deliveries', async () => {
    type ClockSample = {
      game: { liveClockRunning: { kind: 'value'; value: boolean } };
      clock: { liveClockMs: number; liveClockRunning: boolean; liveClockUpdatedAt: Date };
      expiresAt: number;
    };
    preview.project.mockImplementation(({ clock }: ClockSample, resolveClock) => ({
      home: 0, away: 0, yourTeam: 'Home', set: 'Set 1', serve: 'Home', plays: [],
      elapsed: resolveClock(clock).effectiveClockMs
    }));
    try {
      preview.enabled = true;
      setLivePlaysAppUid(auth.user!.uid);
      scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
        events: [buildEvent({ livePlaysSportHint: 'volleyball', livePlaysManagerHint: true })]
      });
      let deliver!: (running: boolean, elapsed: number, expiresAt?: number) => void;
      let revision = 0;
      preview.open.mockImplementation(({ scope, emit }: Parameters<typeof openStandardLivePlays>[0]) => {
        deliver = (running, elapsed, expiresAt = Infinity) => {
          const evidence: ClockSample = {
            game: { liveClockRunning: { kind: 'value', value: running } },
            clock: { liveClockMs: elapsed, liveClockRunning: running, liveClockUpdatedAt: new Date() },
            expiresAt
          };
          // Substitute a confirmed projection input at the reader boundary.
          emit({ scope, kind: 'evidence', revision: ++revision,
            evidence: evidence as unknown as Extract<Parameters<typeof emit>[0], { kind: 'evidence' }>['evidence'] });
        };
        deliver(true, 31_000);
        return { close: vi.fn(), reload: vi.fn() };
      });

      renderTracker();
      const launch = await screen.findByRole('button', { name: 'Live plays' });
      vi.useFakeTimers();
      await act(async () => {
        fireEvent.click(launch);
        await vi.dynamicImportSettled();
      });
      expect(screen.getByText(/00:31/)).toBeVisible();
      act(() => vi.advanceTimersByTime(2_000));
      expect(screen.getByText(/00:33/)).toBeVisible();
      expect(revision).toBe(1);

      act(() => deliver(false, 33_000));
      preview.project.mockClear();
      act(() => vi.advanceTimersByTime(3_000));
      expect(screen.getByText(/00:33/)).toBeVisible();
      expect(preview.project).not.toHaveBeenCalled();

      act(() => deliver(true, 33_000, Date.now() + 2_000));
      act(() => vi.advanceTimersByTime(1_000));
      expect(screen.getByText(/00:34/)).toBeVisible();
      act(() => vi.advanceTimersByTime(1_000));
      expect(screen.queryByText(/00:3[4-5]/)).not.toBeInTheDocument();
      expect(screen.queryByText('Home 0 · Your team')).not.toBeInTheDocument();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  function configurePhotoFixtures() {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async (_user, { eventId }) => ({
      events: [buildEvent({ id: eventId, isTeamAdmin: true, opponentTeamId: 'linked', opponentTeamPhoto: '/team-logo.png' })]
    }));
    const player = { name: 'Fixture', number: '4', stats: {} };
    scheduleServiceMocks.loadHomeScoringPlayers.mockImplementation(async (_teamId, gameId) => [
      { ...player, id: 'p1', photoUrl: gameId === 'game-2' ? '/new-roster.png' : '/home-roster.png' },
      { ...player, id: 'p2', photoUrl: '   ' },
      { ...player, id: 'p3' }
    ]);
    scheduleServiceMocks.loadOpponentScoringPlayers.mockResolvedValue([{ ...player, id: 'p1', photoUrl: '/rival-roster.png' }]);
    scheduleServiceMocks.loadOpponentStatsForGame.mockResolvedValue({ p1: { entryId: 'p1', stats: { photoUrl: '/saved-stat.png', shots: 2 } } });
  }

  const verifiedAuth = { ...auth, user: { ...auth.user!, emailVerified: true } };
  const fallback = 'svg.lucide-user';

  it('shows current roster photos by side and keeps tally and Undo independent of image failures', async () => {
    configurePhotoFixtures();
    renderTracker(verifiedAuth);
    const home = await screen.findByTestId('standard-tracker-row-p1');
    const rival = screen.getByTestId('standard-tracker-opponent-row-p1');
    const blank = screen.getByTestId('standard-tracker-row-p2');
    const missing = screen.getByTestId('standard-tracker-row-p3');
    const image = home.querySelector('img')!;
    expect(image).toHaveAttribute('src', '/home-roster.png');
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(image).toHaveAttribute('decoding', 'async');
    expect(rival.querySelector('img')).toHaveAttribute('src', '/rival-roster.png');
    expect(blank.querySelector('img')).toBeNull();
    expect(blank.querySelector(fallback)).toHaveAttribute('aria-hidden', 'true');
    expect(missing.querySelector(fallback)).toBeInTheDocument();

    const shots = within(home).getByRole('button', { name: '#4 Fixture SHOTS add one' });
    fireEvent.click(shots);
    await waitFor(() => expect(shots).toHaveTextContent('+1 / 1'));
    fireEvent.error(image);
    expect(home.querySelector('img')).toBeNull();
    expect(home.querySelector(fallback)).toBeInTheDocument();
    expect(rival.querySelector('img')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
    await waitFor(() => expect(shots).toHaveTextContent('+1 / 0'));

    const opponentShots = within(rival).getByRole('button', { name: 'Opponent #4 Fixture SHOTS add one' });
    fireEvent.click(opponentShots);
    await waitFor(() => expect(opponentShots).toHaveTextContent('+1 / 3'));
    expect(shots).toHaveTextContent('+1 / 0');
    expect(statTrackingMocks.getLastService().recordEvent).toHaveBeenLastCalledWith('team-1', 'game-1',
      expect.objectContaining({ opponentStatsEntryId: 'p1', opponentPlayerPhoto: '/rival-roster.png', teamSide: 'away' }), verifiedAuth.user);
    const session = window.localStorage.getItem(getStandardTrackerSessionKey('team-1', 'game-1'));
    expect(session).toContain('eventLog');
    expect(session).not.toContain('/home-roster.png');
  });

  it.each([
    ['limited scorekeeper', false, true],
    ['unverified manager', true, false]
  ])('renders only decorative fallbacks for a %s', async (_role, isTeamAdmin, emailVerified) => {
    configurePhotoFixtures();
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({ events: [buildEvent({ isTeamAdmin, opponentTeamId: 'linked' })] });
    const view = renderTracker({ ...verifiedAuth, user: { ...verifiedAuth.user, emailVerified } });
    const home = await screen.findByTestId('standard-tracker-row-p1');
    expect(view.container.querySelector('img')).toBeNull();
    expect(home.querySelector(fallback)).toBeInTheDocument();
    expect(screen.getByTestId('standard-tracker-opponent-row-p1').querySelector(fallback)).toBeInTheDocument();
  });

  it('does not treat the anonymous opponent logo or saved stats as a player avatar', async () => {
    configurePhotoFixtures();
    scheduleServiceMocks.loadOpponentScoringPlayers.mockResolvedValue([]);
    renderTracker(verifiedAuth);
    const row = await screen.findByTestId('standard-tracker-opponent-row-opponent');
    expect(row.querySelector('img')).toBeNull();
    expect(row.querySelector(fallback)).toBeNull();
  });

  it('clears cards after a failed same-user reload and uses the current roster on a game switch', async () => {
    configurePhotoFixtures();
    const app = (currentAuth: AuthState) => (
      <MemoryRouter initialEntries={['/schedule/team-1/game-1/track']}>
        <Link to="/schedule/team-1/game-2/track">Switch photo fixture</Link>
        <Routes>
          <Route path="/schedule/:teamId/:eventId/track" element={<StandardTracker auth={currentAuth} />} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(app(verifiedAuth));
    const row = await screen.findByTestId('standard-tracker-row-p1');
    expect(row.querySelector('img')).toHaveAttribute('src', '/home-roster.png');
    scheduleServiceMocks.loadHomeScoringPlayers.mockRejectedValueOnce(new Error('Roster unavailable'));
    view.rerender(app({ ...verifiedAuth, user: { ...verifiedAuth.user } }));
    expect(await screen.findByText('Roster unavailable')).toBeVisible();
    expect(screen.queryByTestId('standard-tracker-grid')).not.toBeInTheDocument();
    expect(view.container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Switch photo fixture' }));
    const newRow = await screen.findByTestId('standard-tracker-row-p1');
    expect(newRow.querySelector('img')).toHaveAttribute('src', '/new-roster.png');
  });

  it('logs a private visit note without changing stats or storage', async () => {
    renderTracker();
    const field = await screen.findByRole('textbox', { name: /Notes.*Team.*Avery Smith/ });
    const log = screen.getByRole('button', { name: /Log.*Team.*Avery Smith/ });
    expect(log).toBeDisabled();
    fireEvent.change(field, { target: { value: '  <b>synthetic observation</b>  ' } });
    fireEvent.blur(field);
    expect(screen.getByText('No plays this visit.')).toBeVisible();
    fireEvent.click(log);
    expect(screen.getByText('<b>synthetic observation</b>')).toBeVisible();
    expect(field).toHaveValue('  <b>synthetic observation</b>  ');
    expect(log).toBeDisabled();
    expect(statTrackingMocks.getLastService().recordEvent).not.toHaveBeenCalled();
    expect(window.localStorage.setItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Remove note.*Avery Smith/ }));
    expect(screen.getByRole('heading', { name: 'Game log · this visit' })).toHaveFocus();
    expect(log).toBeEnabled();
    expect(screen.getByText('No plays this visit.')).toBeVisible();
    expect(countStatEvents).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ liveClockMs: 120000, liveClockRunning: true, liveClockPeriod: 'H2' }, 'H2 · 02:05'],
    [{ liveClockMs: 0, liveClockRunning: false }, 'H1 · 00:00'],
    [{ liveClockMs: null, liveClockRunning: true, liveClockPeriod: '' }, 'Q1 · Clock unavailable · logged at']
  ])('keeps duplicate rows independent and freezes the tap clock (%j)', async (clock, expected) => {
    const tap = Date.parse('2026-01-01T01:00:05Z');
    const now = vi.spyOn(Date, 'now').mockReturnValue(tap);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isHome: false, opponentTeamId: 'linked', liveClockUpdatedAt: new Date(tap - 5000), ...clock })]
    });
    const player = { name: 'Fixture', number: '0', stats: {} };
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([{ ...player, id: 'p1' }, { ...player, id: 'p2' }]);
    scheduleServiceMocks.loadOpponentScoringPlayers.mockResolvedValue([{ ...player, id: 'p1' }]);
    renderTracker();
    const fields = await screen.findAllByRole('textbox', { name: /Notes for.*#0 Fixture/ });
    const buttons = screen.getAllByRole('button', { name: /Log note for.*#0 Fixture/ });
    fields.forEach((field, index) => {
      fireEvent.change(field, { target: { value: index === 1 ? '   ' : 'same observation' } });
      fireEvent.click(buttons[index]);
    });
    const log = screen.getByRole('list', { name: 'Plays this visit' });
    const plays = () => within(log).getAllByRole('listitem');
    expect(plays()).toHaveLength(2);
    expect(plays()[0]).toHaveTextContent('Opponent #0 Fixture (row 1)');
    expect(plays()[1]).toHaveTextContent('Team #0 Fixture (row 1)');
    expect(plays()[0]).toHaveTextContent(expected);
    if (expected.includes('unavailable')) expect(plays()[0]).toHaveTextContent(new Date(tap).toLocaleTimeString());
    fireEvent.click(buttons[0]);
    expect(plays()).toHaveLength(2);
    fireEvent.change(fields[0], { target: { value: 'different' } });
    fireEvent.change(fields[0], { target: { value: 'same observation' } });
    fireEvent.click(buttons[0]);
    expect(plays()).toHaveLength(3);
    fireEvent.click(within(plays()[2]).getByRole('button'));
    expect(buttons[0]).toBeDisabled();
    fireEvent.click(within(plays()[0]).getByRole('button'));
    expect(buttons[0]).toBeEnabled();
    expect(buttons[2]).toBeDisabled();
    expect(fields[1]).toHaveValue('   ');

    const service = statTrackingMocks.getLastService();
    const gate = deferred<void>();
    const record = service.recordEvent.getMockImplementation();
    service.recordEvent.mockImplementationOnce(async (...args: unknown[]) => { await gate.promise; return record(...args); });
    fireEvent.click(screen.getAllByRole('button', { name: '#0 Fixture GOALS add one' })[0]);
    expect(buttons[0]).toBeDisabled();
    expect(within(plays()[0]).getByRole('button')).toBeDisabled();
    now.mockReturnValue(tap + 10000);
    await act(async () => gate.resolve());
    expect(plays()[0]).toHaveTextContent(expected);
    expect(plays()[0]).toHaveTextContent('GOALS +1');
    expect(screen.getByText('1-1')).toBeVisible();
    expect(service.recordEvent.mock.calls[0][2]).toMatchObject({ timestamp: tap, teamSide: 'away' });
    now.mockRestore();
  });

  it.each([
    [{}, true, false],
    [{ liveStatus: ' Final ' }, false, false],
    [{ status: ' Final ' }, false, false],
    [{ opponentTeamId: 'linked' }, false, true]
  ])('does not grant note controls from ineligible detail or an aggregate opponent (%j)', async (overrides, isPartial, teamNotes) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({ events: [buildEvent(overrides)], isPartial });
    scheduleServiceMocks.loadOpponentScoringPlayers.mockRejectedValue(new Error('Roster unavailable'));
    renderTracker();
    await screen.findByTestId('standard-tracker-opponent-grid');
    expect(screen.queryAllByRole('textbox', { name: /Notes for Team/ })).toHaveLength(teamNotes ? 2 : 0);
    expect(screen.queryByRole('textbox', { name: /Notes for Opponent/ })).not.toBeInTheDocument();
    if (isPartial) expect(screen.getByText(/Player notes unavailable/)).toBeVisible();
  });

  it('retires notes on a same-UID refresh even if loading fails, and ignores an older loader', async () => {
    const app = (state: AuthState) => (
      <MemoryRouter initialEntries={['/schedule/team-1/game-1/track']}>
        <Routes><Route path="/schedule/:teamId/:eventId/track" element={<StandardTracker auth={state} />} /></Routes>
      </MemoryRouter>
    );
    const view = render(app(auth));
    const name = /Notes for Team.*Avery Smith/;
    fireEvent.change(await screen.findByRole('textbox', { name }), { target: { value: 'retired observation' } });
    fireEvent.click(screen.getByRole('button', { name: /Log note for Team.*Avery Smith/ }));
    expect(screen.getByText('retired observation')).toBeVisible();
    const older = deferred<unknown>();
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValueOnce(older.promise)
      .mockRejectedValueOnce(new Error('Refresh failed'));
    view.rerender(app({ ...auth, user: { ...auth.user! } }));
    expect(screen.queryByRole('textbox', { name })).not.toBeInTheDocument();
    view.rerender(app({ ...auth, user: { ...auth.user! } }));
    expect(await screen.findByText('Refresh failed')).toBeVisible();
    expect(screen.queryByText('retired observation')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name })).not.toBeInTheDocument();
    view.rerender(app({ ...auth, user: { ...auth.user! } }));
    expect(await screen.findByRole('textbox', { name })).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox', { name }), { target: { value: 'current observation' } });
    fireEvent.click(screen.getByRole('button', { name: /Log note for Team.*Avery Smith/ }));
    await act(async () => older.resolve({ events: [buildEvent({ homeScore: 9 })] }));
    expect(screen.getByText('current observation')).toBeVisible();
    expect(screen.getByText('1-0')).toBeVisible();
    expect(window.localStorage.setItem).not.toHaveBeenCalled();
  });

  it('records config-column roster stats through the shared tracking service and syncs undo UI state', async () => {
    renderTracker();

    expect(await screen.findByTestId('standard-tracker-grid')).toBeTruthy();
    expect(screen.getByTestId('standard-tracker-summary-launch').getAttribute('href')).toBe('/schedule/team-1/game-1?section=game&panel=wrapup');
    expect(scheduleServiceMocks.loadScorekeeperStatTrackerConfigsForApp).toHaveBeenCalledWith('team-1', auth.user, expect.objectContaining({
      id: 'game-1',
      canUpdateScore: true
    }));
    expect(statTrackingMocks.createDefaultStatTrackingService).toHaveBeenCalledWith(expect.objectContaining({
      statConfig: expect.objectContaining({ id: 'cfg-soccer', columns: ['GOALS', 'SHOTS'] }),
      initialScore: { homeScore: 1, awayScore: 0 }
    }));

    fireEvent.click(screen.getByRole('button', { name: '#12 Avery Smith GOALS add one' }));

    const service = statTrackingMocks.getLastService();
    await waitFor(() => {
      expect(service.recordEvent).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({
        text: '#12 Avery Smith GOALS +1',
        period: 'H1',
        undoData: expect.objectContaining({ playerId: 'p1', statKey: 'goals', value: 1 })
      }), auth.user);
    });

    await waitFor(() => {
      expect(screen.getByText('2-0')).toBeTruthy();
      expect(within(screen.getByTestId('standard-tracker-row-p1')).getByText('+1 / 1')).toBeTruthy();
      expect(screen.getByText('#12 Avery Smith GOALS +1 recorded.')).toBeTruthy();
    });

    const savedSession = JSON.parse(window.localStorage.getItem(getStandardTrackerSessionKey('team-1', 'game-1')) || '{}');
    expect(savedSession).toMatchObject({
      statTrackerConfigId: 'cfg-soccer',
      score: { homeScore: 2, awayScore: 0 },
      tallies: { p1: { goals: 1, shots: 2 } }
    });

    fireEvent.click(screen.getByRole('button', { name: /Undo last/i }));

    await waitFor(() => {
      expect(service.undoLastEvent).toHaveBeenCalledWith('team-1', 'game-1', auth.user);
      expect(screen.getByText('1-0')).toBeTruthy();
      expect(within(screen.getByTestId('standard-tracker-row-p1')).getByText('+1 / 0')).toBeTruthy();
      expect(screen.getByText('Undid #12 Avery Smith GOALS +1.')).toBeTruthy();
    });
  });

  it('shows saved events in a fresh session without making them undoable', async () => {
    countStatEvents.mockResolvedValue(2);
    renderTracker();
    expect(await screen.findByText('2 events')).toHaveAttribute('role', 'status');
    expect(countStatEvents).toHaveBeenCalledWith('team-1', 'game-1');
    expect(screen.getByRole('button', { name: 'Undo last' })).toBeDisabled();
  });

  it.each([
    ['create denied', 2],
    ['cleanup succeeds', 2],
    ['cleanup denied', 3]
  ])('recounts persisted events after %s without adding undo history', async (outcome, remaining) => {
    const { createStatTrackingService } = await vi.importActual<typeof import('../lib/statTrackingService')>(
      '../lib/statTrackingService'
    );
    const events = new Set(['original-1', 'original-2']);
    const aggregate = deferred<never>();
    const compensation = deferred<void>();
    let createdId = '';
    const deleteDoc = vi.fn(async (id: unknown) => {
      await compensation.promise;
      events.delete(String(id));
    });
    statTrackingMocks.createDefaultStatTrackingService.mockImplementationOnce((options) =>
      createStatTrackingService({
        ...options,
        dependencies: {
          db: null,
          doc: (_db, ...segments) => segments.join('/'),
          setDoc: async (ref) => {
            const path = String(ref);
            if (!path.includes('/events/')) throw new Error('Unexpected document write');
            if (outcome === 'create denied') throw new Error('Create denied');
            createdId = path;
            events.add(path);
          },
          deleteDoc,
          runTransaction: () => aggregate.promise,
          increment: vi.fn(),
          adjustGameScore: vi.fn()
        }
      })
    );
    countStatEvents.mockImplementation(async () => events.size);
    const tracker = renderTracker();
    await screen.findByText('2 events');
    fireEvent.click(screen.getByRole('button', { name: '#12 Avery Smith SHOTS add one' }));
    if (outcome !== 'create denied') {
      await waitFor(() => expect(events.size).toBe(3));
      await act(async () => { aggregate.reject(new Error('Aggregate save denied')); });
      expect(deleteDoc).toHaveBeenCalledWith(createdId);
      expect(countStatEvents).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (outcome === 'cleanup denied') compensation.reject(new Error('Cleanup denied'));
        else compensation.resolve();
      });
    } else {
      expect(deleteDoc).not.toHaveBeenCalled();
    }
    expect(await screen.findByText(`${remaining} events`)).toBeVisible();
    expect(screen.getByText(/^(Create|Aggregate save|Cleanup) denied$/)).toBeVisible();
    expect([...events]).toEqual(remaining === 3 ? ['original-1', 'original-2', createdId] : ['original-1', 'original-2']);
    expect(screen.getByRole('button', { name: 'Undo last' })).toBeDisabled();
    expect(window.localStorage.setItem).not.toHaveBeenCalled();
    tracker.unmount();
    renderTracker();
    expect(await screen.findByText(`${remaining} events`)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Undo last' })).toBeDisabled();
  });

  it.each(['success', 'error'])('ignores stale %s and keeps actions independent of count reads', async (outcome) => {
    const initial = deferred<number>();
    const offline = deferred<number>();
    countStatEvents.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(3)
      .mockResolvedValueOnce(3).mockResolvedValueOnce(3).mockReturnValueOnce(offline.promise).mockResolvedValueOnce(2);
    renderTracker();
    expect(await screen.findByText('Counting events…')).toBeVisible();
    const hit = screen.getByRole('button', { name: '#12 Avery Smith GOALS add one' });
    fireEvent.click(hit);
    expect(await screen.findByText('3 events')).toBeVisible();
    await act(async () => {
      if (outcome === 'success') initial.resolve(0);
      else initial.reject(new Error('Old error'));
    });
    expect(screen.getByText('3 events')).toBeVisible();

    const field = screen.getByRole('textbox', { name: /Notes for Team.*Avery Smith/ });
    const logNote = screen.getByRole('button', { name: /Log note for Team.*Avery Smith/ });
    const list = screen.getByRole('list', { name: 'Plays this visit' });
    const plays = () => within(list).getAllByRole('listitem');
    const key = getStandardTrackerSessionKey('team-1', 'game-1');
    const firstSave = window.localStorage.getItem(key);
    fireEvent.change(field, { target: { value: 'offline observation' } });
    const readsBeforeNote = countStatEvents.mock.calls.length;
    fireEvent.click(logNote);
    expect(countStatEvents).toHaveBeenCalledTimes(readsBeforeNote);
    expect(window.localStorage.getItem(key)).toBe(firstSave);
    expect(plays().map((play) => play.textContent)).toEqual([
      expect.stringContaining('offline observation'), expect.stringContaining('GOALS +1')
    ]);
    const undo = screen.getByRole('button', { name: 'Undo last' });
    const service = statTrackingMocks.getLastService();
    service.recordEvent.mockRejectedValueOnce(new Error('Stat denied'));
    fireEvent.click(hit);
    expect(await screen.findByText('Stat denied')).toBeVisible();
    expect(plays()).toHaveLength(2);
    expect(window.localStorage.getItem(key)).toBe(firstSave);
    fireEvent.click(hit);
    await waitFor(() => expect(plays()).toHaveLength(3));
    expect(screen.getByText('3-0')).toBeVisible();
    const secondSave = window.localStorage.getItem(key);
    expect(JSON.parse(secondSave!).eventLog.map((entry: { eventId: string }) => entry.eventId)).toEqual(['event-1', 'event-2']);
    expect(secondSave).not.toContain('offline observation');
    service.undoLastEvent.mockRejectedValueOnce(new Error('Delete denied'));
    fireEvent.click(undo);
    expect(await screen.findByText('Delete denied')).toBeVisible();
    expect(screen.getByText('3 events')).toBeVisible();
    expect(screen.getByText('3-0')).toBeVisible();
    expect(plays()).toHaveLength(3);
    expect(window.localStorage.getItem(key)).toBe(secondSave);
    await act(async () => { offline.reject(new Error('Offline')); });
    expect(screen.getByText('Event count unavailable')).toBeVisible();
    expect(screen.getByText('Delete denied')).toBeVisible();

    fireEvent.click(within(plays()[1]).getByRole('button'));
    expect(plays()).toHaveLength(2);
    expect(window.localStorage.getItem(key)).toBe(secondSave);
    fireEvent.click(logNote);
    expect(plays()[0]).toHaveTextContent('offline observation');
    const undoGate = deferred<void>();
    const remove = within(plays()[0]).getByRole('button');
    const realUndo = service.undoLastEvent.getMockImplementation();
    service.undoLastEvent.mockImplementationOnce(async () => { await undoGate.promise; return realUndo(); });
    fireEvent.click(undo);
    expect(remove).toBeDisabled();
    await act(async () => undoGate.resolve());
    expect(await screen.findByText('2 events')).toBeVisible();
    expect(undo).toBeEnabled();
    expect(plays()).toHaveLength(2);
    expect(plays()[0]).toHaveTextContent('offline observation');
    expect(screen.getByText('2-0')).toBeVisible();
    expect(JSON.parse(window.localStorage.getItem(key)!).eventLog).toEqual(JSON.parse(firstSave!).eventLog);
    const storage = window.localStorage.getItem(key);
    fireEvent.click(within(plays()[0]).getByRole('button'));
    expect(plays()).toHaveLength(1);
    expect(window.localStorage.getItem(key)).toBe(storage);
  });

  it.each([
    ['user', 'resolve'], ['user', 'reject'], ['game', 'resolve'], ['game', 'reject']
  ])('isolates pending mutations across a %s change on %s', async (scope, outcome) => {
    countStatEvents.mockResolvedValueOnce(2);
    if (scope === 'game') countStatEvents.mockResolvedValueOnce(3);
    countStatEvents.mockResolvedValueOnce(8).mockResolvedValue(9);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async (
      _user: unknown, ids: { eventId: string }
    ) => ({ events: [buildEvent({ id: ids.eventId })], children: [] }));
    const renderScope = (authState: AuthState) => (
      <MemoryRouter initialEntries={['/schedule/team-1/game-1/track']}>
        <Link to="/schedule/team-1/game-2/track">Switch game</Link>
        <Routes>
          <Route path="/schedule/:teamId/:eventId/track" element={<StandardTracker auth={authState} />} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(renderScope(auth));
    const hit = () => screen.getByRole('button', { name: '#12 Avery Smith GOALS add one' });
    await screen.findByText('2 events');
    const noteField = () => screen.getByRole('textbox', { name: /Notes for Team.*Avery Smith/ });
    const logNote = () => fireEvent.click(screen.getByRole('button', { name: /Log note for Team.*Avery Smith/ }));
    fireEvent.change(noteField(), { target: { value: 'previous visit' } });
    logNote();
    const serviceA = statTrackingMocks.getLastService();
    const previous = deferred<void>();
    if (scope === 'user') {
      const saveA = serviceA.recordEvent.getMockImplementation();
      serviceA.recordEvent.mockImplementationOnce(async (...args: unknown[]) => {
        await previous.promise;
        return saveA(...args);
      });
      fireEvent.click(hit());
      view.rerender(renderScope({ ...auth, user: { ...auth.user!, uid: 'coach-2' } }));
    } else {
      fireEvent.click(hit());
      await screen.findByText('3 events');
      vi.mocked(window.localStorage.setItem).mockClear();
      const undoA = serviceA.undoLastEvent.getMockImplementation();
      serviceA.undoLastEvent.mockImplementationOnce(async () => {
        await previous.promise;
        return undoA();
      });
      fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
      fireEvent.click(screen.getByRole('link', { name: 'Switch game' }));
    }
    await screen.findByText('8 events');
    expect(noteField()).toHaveValue('');
    expect(screen.queryByText('previous visit')).not.toBeInTheDocument();
    fireEvent.change(noteField(), { target: { value: 'current visit' } });
    logNote();
    const current = deferred<never>();
    const serviceB = statTrackingMocks.getLastService();
    serviceB.recordEvent.mockReturnValueOnce(current.promise);
    fireEvent.click(hit());
    expect(hit()).toBeDisabled();
    await act(async () => {
      if (outcome === 'resolve') previous.resolve();
      else previous.reject(new Error('Retired action failed'));
    });
    expect(screen.queryByText('Retired action failed')).not.toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Plays this visit' })).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('current visit')).toBeVisible();
    expect(countStatEvents).toHaveBeenCalledTimes(scope === 'game' ? 3 : 2);
    expect(serviceB.getEventLog).not.toHaveBeenCalled();
    expect(screen.queryByText(/recorded\./)).toBeNull();
    expect(hit()).toBeDisabled();
    expect(window.localStorage.setItem).not.toHaveBeenCalled();

    await act(async () => { current.reject(new Error('Current save failed')); });
    expect(await screen.findByText('9 events')).toBeVisible();
    expect(screen.getByText('Current save failed')).toBeVisible();
    expect(hit()).toBeEnabled();
  });

  it.each([
    ['cancelled', { isCancelled: true }],
    ['practice', { type: 'practice' }],
    ['missing config', { statTrackerConfigId: 'unassigned' }],
    ['different game', { id: 'other-game' }]
  ])('does not count events for a %s detail', async (_label, overrides) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent(overrides)], children: []
    });
    renderTracker();
    expect(await screen.findByText(/Tracker access is limited|does not have an assigned tracker config/)).toBeVisible();
    expect(countStatEvents).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /Notes for/ })).not.toBeInTheDocument();
  });

  it('supports a local-only editable voice-note draft lifecycle without changing game data', async () => {
    renderTracker();

    expect(await screen.findByTestId('standard-tracker-grid')).toBeTruthy();
    const service = statTrackingMocks.getLastService();
    vi.mocked(window.localStorage.setItem).mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Open note draft' }));

    expect(screen.getByText('Unsaved note draft')).toBeTruthy();
    expect(screen.getByText('This draft exists only on this screen and will be lost when you leave.')).toBeTruthy();
    const textarea = screen.getByRole('textbox', { name: 'Typed note draft' });
    fireEvent.change(textarea, { target: { value: 'Watch the left wing' } });

    fireEvent.click(screen.getByRole('button', { name: 'Start voice draft' }));
    expect(screen.getByText('Voice draft active. Microphone capture is not connected yet; keep typing your note.')).toBeTruthy();
    fireEvent.change(textarea, { target: { value: 'Watch the left wing after substitutions' } });

    fireEvent.click(screen.getByRole('button', { name: 'Stop voice draft' }));
    expect(screen.getByRole('textbox', { name: 'Typed note draft' }).hasAttribute('readonly')).toBe(true);
    expect(screen.getByDisplayValue('Watch the left wing after substitutions')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit note draft' }));
    expect(screen.getByRole('textbox', { name: 'Typed note draft' }).hasAttribute('readonly')).toBe(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'Typed note draft' }), {
      target: { value: 'Watch the left wing after every substitution' }
    });

    fireEvent.click(screen.getByRole('button', { name: 'Start voice draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel voice draft' }));
    expect(screen.getByDisplayValue('Watch the left wing after every substitution')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start voice draft' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    expect(screen.getByRole('button', { name: 'Open note draft' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Typed note draft' })).toBeNull();

    expect(service.recordEvent).not.toHaveBeenCalled();
    expect(service.undoLastEvent).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.adjustGameScore).not.toHaveBeenCalled();
    expect(window.localStorage.setItem).not.toHaveBeenCalled();
    expect(screen.getByText('1-0')).toBeTruthy();
    expect(screen.getByText('0 events')).toBeTruthy();
    expect(within(screen.getByTestId('standard-tracker-row-p1')).getByText('+1 / 0')).toBeTruthy();
  });

  it('saves an approved audience-labeled note idempotently without tracker writes', async () => {
    renderTracker();
    expect(await screen.findByTestId('standard-tracker-grid')).toBeTruthy();
    const service = statTrackingMocks.getLastService();
    fireEvent.click(screen.getByRole('button', { name: 'Open note draft' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Typed note draft' }), { target: { value: 'Protect the left channel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start voice draft' })); fireEvent.click(screen.getByRole('button', { name: 'Stop voice draft' }));
    fireEvent.click(screen.getByLabelText('Shared · team summary'));
    const field = screen.getByRole('textbox', { name: /Notes for Team.*Avery Smith/ });
    fireEvent.change(field, { target: { value: 'visit-only marker' } });
    fireEvent.click(screen.getByRole('button', { name: /Log note for Team.*Avery Smith/ }));
    expect(screen.getByRole('textbox', { name: 'Typed note draft' })).toHaveValue('Protect the left channel');
    expect(screen.getByText('visit-only marker')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open note draft' })).toBeTruthy());
    const saved = JSON.parse(window.localStorage.getItem('allplays:mobile-voice-notes:team-1:game-1:coach-1') || '[]');
    expect(saved).toHaveLength(1); expect(saved[0]).toMatchObject({ text: 'Protect the left channel', audience: 'shared', status: 'approved' });
    expect(screen.getByText('1-0')).toBeTruthy(); expect(service.recordEvent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open note draft' })); fireEvent.change(screen.getByRole('textbox', { name: 'Typed note draft' }), { target: { value: 'Protect the left channel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start voice draft' })); fireEvent.click(screen.getByRole('button', { name: 'Stop voice draft' })); fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open note draft' })).toBeTruthy());
    expect(JSON.parse(window.localStorage.getItem('allplays:mobile-voice-notes:team-1:game-1:coach-1') || '[]')).toHaveLength(1);
  });

  it('keeps the reviewed draft and audience available when note persistence fails', async () => {
    renderTracker();
    expect(await screen.findByTestId('standard-tracker-grid')).toBeTruthy();
    vi.mocked(window.localStorage.setItem).mockImplementation((key: string) => {
      if (key.startsWith('allplays:mobile-voice-notes:')) throw new Error('Storage unavailable');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open note draft' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Typed note draft' }), {
      target: { value: 'Keep pressure on the left channel' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start voice draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop voice draft' }));
    fireEvent.click(screen.getByLabelText('Shared · team summary'));
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable');
    expect(screen.getByRole('textbox', { name: 'Typed note draft' })).toHaveValue('Keep pressure on the left channel');
    expect(screen.getByRole('textbox', { name: 'Typed note draft' })).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Shared · team summary')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled();
  });

  it('hydrates persisted opponent tallies before recording linked roster stats', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        opponent: 'Ravens',
        opponentTeamId: 'opp-team-1',
        opponentTeamName: 'Ravens Academy',
        opponentTeamPhoto: 'https://img.example/ravens.png'
      })],
      children: []
    });
    scheduleServiceMocks.loadOpponentScoringPlayers.mockResolvedValue([
      { id: 'opp-9', name: 'Taylor Guard', number: '9', photoUrl: 'https://img.example/opp-9.png', points: 0, fouls: 0, stats: { goals: 0, shots: 0 } }
    ]);
    scheduleServiceMocks.loadOpponentStatsForGame.mockResolvedValue({
      'opp-9': {
        entryId: 'opp-9',
        stats: {
          name: 'Taylor Guard',
          number: '9',
          playerId: 'opp-9',
          photoUrl: 'https://img.example/opp-9.png',
          goals: 2,
          shots: 1,
          fouls: 0
        }
      }
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockImplementation(async () => {
      return [
        { id: 'p1', name: 'Avery Smith', number: '12', points: 0, fouls: 0, stats: { goals: 0, shots: 2 } },
        { id: 'p2', name: 'Blake Jones', number: '7', points: 0, fouls: 0, stats: { goals: 1, shots: 0 } }
      ];
    });

    renderTracker();

    expect(await screen.findByTestId('standard-tracker-opponent-grid')).toBeTruthy();
    expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenCalledWith('team-1', 'game-1', { signedStats: true });
    expect(scheduleServiceMocks.loadOpponentScoringPlayers).toHaveBeenCalledWith('opp-team-1');
    expect(scheduleServiceMocks.loadOpponentStatsForGame).toHaveBeenCalledWith('team-1', 'game-1');
    expect(within(screen.getByTestId('standard-tracker-opponent-row-opp-9')).getByText('+1 / 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Opponent #9 Taylor Guard GOALS add one' }));

    const service = statTrackingMocks.getLastService();
    await waitFor(() => {
      expect(service.recordEvent).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({
        text: 'Opponent #9 Taylor Guard GOALS +1',
        teamSide: 'away',
        playerName: 'Taylor Guard',
        playerNumber: '9',
        opponentPlayerName: 'Taylor Guard',
        opponentPlayerNumber: '9',
        opponentPlayerPhoto: 'https://img.example/opp-9.png',
        opponentStatsEntryId: 'opp-9',
        opponentStatsEntryBefore: {
          name: 'Taylor Guard',
          number: '9',
          playerId: 'opp-9',
          photoUrl: 'https://img.example/opp-9.png',
          goals: 2,
          shots: 1,
          fouls: 0
        },
        opponentStatsEntryAfter: {
          name: 'Taylor Guard',
          number: '9',
          playerId: 'opp-9',
          photoUrl: 'https://img.example/opp-9.png',
          goals: 3,
          shots: 1,
          fouls: 0
        },
        undoData: expect.objectContaining({
          playerId: 'opp-9',
          statKey: 'goals',
          value: 1,
          isOpponent: true
        })
      }), auth.user);
    });

    await waitFor(() => {
      expect(screen.getByText('1-1')).toBeTruthy();
      expect(within(screen.getByTestId('standard-tracker-opponent-row-opp-9')).getByText('+1 / 3')).toBeTruthy();
      expect(screen.getByText('Opponent #9 Taylor Guard GOALS +1 recorded.')).toBeTruthy();
    });

    const savedSession = JSON.parse(window.localStorage.getItem(getStandardTrackerSessionKey('team-1', 'game-1')) || '{}');
    expect(savedSession).toMatchObject({
      score: { homeScore: 1, awayScore: 1 },
      opponentTallies: { 'opp-9': { goals: 3, shots: 1 } }
    });
  });

  it('records unlinked opponent stats against an anonymous opponent entry', async () => {
    renderTracker();

    expect(await screen.findByTestId('standard-tracker-opponent-grid')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Opponent Wolves GOALS add one' }));

    const service = statTrackingMocks.getLastService();
    await waitFor(() => {
      expect(service.recordEvent).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({
        text: 'Opponent Wolves GOALS +1',
        teamSide: 'away',
        playerName: 'Wolves',
        playerNumber: '',
        opponentStatsEntryId: 'opponent',
        opponentStatsEntryBefore: {
          name: 'Wolves',
          number: '',
          playerId: null,
          photoUrl: '',
          goals: 0,
          shots: 0,
          fouls: 0
        },
        opponentStatsEntryAfter: {
          name: 'Wolves',
          number: '',
          playerId: null,
          photoUrl: '',
          goals: 1,
          shots: 0,
          fouls: 0
        },
        undoData: expect.objectContaining({
          playerId: 'opponent',
          statKey: 'goals',
          isOpponent: true
        })
      }), auth.user);
    });

    await waitFor(() => {
      expect(screen.getByText('1-1')).toBeTruthy();
      expect(within(screen.getByTestId('standard-tracker-opponent-row-opponent')).getByText('+1 / 1')).toBeTruthy();
    });
  });

  it('hydrates a restored app tracker session before allowing undo', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ homeScore: 2, awayScore: 0 })],
      children: []
    });
    // Missing aggregate keys may still use a matching session. A present zero
    // is authoritative and is covered separately.
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValueOnce([
      { id: 'p1', name: 'Avery Smith', number: '12', points: 0, fouls: 0, stats: { shots: 2 } }
    ]);
    window.localStorage.setItem(getStandardTrackerSessionKey('team-1', 'game-1'), JSON.stringify({
      version: 1,
      teamId: 'team-1',
      gameId: 'game-1',
      statTrackerConfigId: 'cfg-soccer',
      score: { homeScore: 2, awayScore: 0 },
      tallies: { p1: { goals: 2, shots: 2 } },
      eventLog: [{
        eventId: 'restored-goal-2',
        event: {
          text: '#12 Avery Smith GOALS +1',
          gameTime: '',
          period: 'H1',
          timestamp: 2001,
          type: 'stat',
          playerId: 'p1',
          statKey: 'goals',
          value: 1,
          isOpponent: false,
          createdBy: 'coach-1'
        },
        scoreBefore: { homeScore: 1, awayScore: 0 },
        scoreAfter: { homeScore: 2, awayScore: 0 },
        aggregateStatKey: 'goals',
        aggregateDelta: 1,
        aggregatePlayerId: 'p1',
        isOpponent: false,
        playerName: 'Avery Smith',
        playerNumber: '12'
      }],
      updatedAt: Date.now()
    }));

    countStatEvents.mockResolvedValueOnce(2).mockResolvedValue(1);
    const tracker = renderTracker();
    expect(await screen.findByText('2 events')).toBeVisible();

    expect(await screen.findByTestId('standard-tracker-grid')).toBeTruthy();
    expect(screen.getByText('No plays this visit.')).toBeVisible();
    expect(statTrackingMocks.createDefaultStatTrackingService).toHaveBeenCalledWith(expect.objectContaining({
      initialScore: { homeScore: 2, awayScore: 0 },
      initialEventLog: [expect.objectContaining({ eventId: 'restored-goal-2' })]
    }));
    expect(screen.getByText('2-0')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: '#12 Avery Smith GOALS add one' })).getByText('+1 / 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Undo last/i }));

    await waitFor(() => {
      expect(screen.getByText('1-0')).toBeTruthy();
      expect(screen.getByText('1 event')).toBeVisible();
      expect(within(screen.getByRole('button', { name: '#12 Avery Smith GOALS add one' })).getByText('+1 / 1')).toBeTruthy();
      expect(screen.getByText('Undid #12 Avery Smith GOALS +1.')).toBeTruthy();
    });

    tracker.unmount();
    window.localStorage.clear();
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ homeScore: 1, awayScore: 0 })], children: []
    });
    renderTracker();
    expect(await screen.findByText('1 event')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Undo last' })).toBeDisabled();
  });

  it('discards restored tracker sessions when the saved score is behind the loaded game score', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ homeScore: 4, awayScore: 2 })],
      children: []
    });
    window.localStorage.setItem(getStandardTrackerSessionKey('team-1', 'game-1'), JSON.stringify({
      version: 1,
      teamId: 'team-1',
      gameId: 'game-1',
      statTrackerConfigId: 'cfg-soccer',
      score: { homeScore: 2, awayScore: 0 },
      tallies: { p1: { goals: 2, shots: 2 } },
      eventLog: [{
        eventId: 'stale-goal-2',
        scoreBefore: { homeScore: 1, awayScore: 0 },
        scoreAfter: { homeScore: 2, awayScore: 0 },
        aggregateStatKey: 'goals',
        aggregateDelta: 1,
        aggregatePlayerId: 'p1',
        event: { type: 'stat', statKey: 'goals', value: 1 },
        playerName: 'Avery Smith',
        playerNumber: '12'
      }],
      updatedAt: Date.now()
    }));

    renderTracker();

    expect(await screen.findByTestId('standard-tracker-grid')).toBeTruthy();
    expect(statTrackingMocks.createDefaultStatTrackingService).toHaveBeenCalledWith(expect.objectContaining({
      initialScore: { homeScore: 4, awayScore: 2 },
      initialEventLog: []
    }));
    expect(screen.getByText('4-2')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: '#12 Avery Smith GOALS add one' })).getByText('+1 / 0')).toBeTruthy();
  });

  it.each([
    ['Soccer', 'legacy'],
    ['Basketball', 'standard'],
    ['Baseball', 'legacy-v1'],
    ['Baseball', 'classic']
  ])('keeps the %s standard tracker available for the %s engine alias', async (sport, trackingEngine) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ sport, trackingEngine })],
      children: []
    });

    renderTracker();

    expect(await screen.findByTestId('standard-tracker-grid')).toBeTruthy();
    expect(scheduleServiceMocks.loadScorekeeperStatTrackerConfigsForApp).toHaveBeenCalled();
    expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenCalled();
  });

  it.each(['diamond-v2', 'future-engine'])('fails the %s engine closed before loading mutable tracker state', async (trackingEngine) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ trackingEngine })],
      children: []
    });

    renderTracker();

    expect(await screen.findByText('Tracker access is limited to staff scorekeepers for scheduled games.')).toBeTruthy();
    expect(screen.queryByTestId('standard-tracker-grid')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open note draft' })).toBeNull();
    expect(scheduleServiceMocks.loadScorekeeperStatTrackerConfigsForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadHomeScoringPlayers).not.toHaveBeenCalled();
    expect(statTrackingMocks.createDefaultStatTrackingService).not.toHaveBeenCalled();
    expect(countStatEvents).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /Notes for/ })).not.toBeInTheDocument();
  });

  it('blocks parent-only access before loading tracker config or roster', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ canUpdateScore: false })],
      children: []
    });

    renderTracker(parentAuth);

    expect(await screen.findByText('Tracker access is limited to staff scorekeepers for scheduled games.')).toBeTruthy();
    expect(screen.queryByTestId('standard-tracker-grid')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open note draft' })).toBeNull();
    expect(scheduleServiceMocks.loadScorekeeperStatTrackerConfigsForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadHomeScoringPlayers).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadOpponentScoringPlayers).not.toHaveBeenCalled();
    expect(statTrackingMocks.createDefaultStatTrackingService).not.toHaveBeenCalled();
    expect(countStatEvents).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /Notes for/ })).not.toBeInTheDocument();
  });
});
