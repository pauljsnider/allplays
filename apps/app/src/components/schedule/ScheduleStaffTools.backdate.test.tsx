// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleStaffTools } from './ScheduleStaffTools';
import { getScheduleBackdateWarning } from '../../lib/scheduleBackdate';
import type { AuthState } from '../../lib/types';

const scheduleServiceMocks = vi.hoisted(() => ({
  addTeamCalendarUrl: vi.fn(),
  createScheduledGameForApp: vi.fn(),
  createScheduledPracticeForApp: vi.fn(),
  createScheduledTournamentBlockForApp: vi.fn(),
  loadScheduleStatTrackerConfigsForApp: vi.fn(),
  removeTeamCalendarUrl: vi.fn()
}));

vi.mock('../../lib/scheduleService', () => scheduleServiceMocks);

const auth = { user: { uid: 'coach-1', email: 'coach@example.com' } } as unknown as AuthState;
const team = { teamId: 'team-1', teamName: 'Bears', playerCount: 10, eventCount: 3, calendarUrls: [] };

function toLocalInput(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function renderStaffTools(initial: Partial<React.ComponentProps<typeof ScheduleStaffTools>> = {}) {
  const onRefresh = vi.fn().mockResolvedValue(undefined);
  const onStatusMessage = vi.fn();
  const view = (overrides = initial) => (
    <StrictMode><ScheduleStaffTools
      open
      auth={auth}
      manageableTeamOptions={[team]}
      selectedTeamId="team-1"
      onRefresh={onRefresh}
      onStatusMessage={onStatusMessage}
      onClearError={vi.fn()}
      {...overrides}
    /></StrictMode>
  );
  const { rerender, unmount } = render(view());
  return { onStatusMessage, rerender: (overrides: typeof initial) => rerender(view(overrides)), unmount, practicePanel: screen.getByRole('region', { name: 'Create practice' }) };
}

function setPracticeDates(panel: HTMLElement, start: Date) {
  const end = new Date(start.getTime() + 90 * 60_000);
  fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: toLocalInput(start) } });
  fireEvent.change(within(panel).getByLabelText('Ends', { selector: 'input' }), { target: { value: toLocalInput(end) } });
}

const service = scheduleServiceMocks;
const inventory = (options: Array<{ id: string; name: string }> = [], capped = false) => ({ options, sport: null, capped });
const option = (id: string, name = id) => ({ id, name });
const otherTeam = { ...team, teamId: 'team-2', teamName: 'Wolves' };

function singleGame() {
  const region = screen.getByRole('region', { name: 'Create game' });
  const panel = within(region);
  return {
    tracker: panel.getByLabelText('Tracker config'),
    opponent: panel.getByLabelText('Opponent'),
    create: () => panel.getByRole('button', { name: /^Create game/ }),
    retry: () => panel.getByRole('button', { name: 'Retry' }),
    none: () => panel.getByRole('button', { name: 'Use no tracker config' }),
    submit: () => fireEvent.submit(region.querySelector('form')!),
    panel
  };
}

describe('verified single-game tracker lookup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    service.loadScheduleStatTrackerConfigsForApp.mockImplementation(async (_team, _user, request) => request ? inventory() : []);
  });
  afterEach(cleanup);

  it('requires None explicitly on failure, preserves it through retries and keeps the matchup after save denial', async () => {
    service.loadScheduleStatTrackerConfigsForApp
      .mockRejectedValueOnce(new Error('Offline'))
      .mockRejectedValueOnce(new Error('Timed out'))
      .mockResolvedValueOnce(inventory([option('0')], true));
    service.createScheduledGameForApp.mockRejectedValueOnce(new Error('Save denied'));
    const { rerender } = renderStaffTools();
    const game = singleGame();
    expect(await game.panel.findByRole('alert')).toHaveTextContent('Could not load tracker configs');
    fireEvent.change(game.opponent, { target: { value: 'Visitors' } });
    fireEvent.focus(game.opponent);
    rerender({ open: false });
    rerender({ open: true, manageableTeamOptions: [{ ...team }] });
    game.submit();
    expect(service.createScheduledGameForApp).not.toHaveBeenCalled();
    expect(service.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledTimes(1);
    game.retry().focus();
    fireEvent.click(game.retry());
    await game.panel.findByRole('alert');
    expect(game.retry()).toHaveFocus();
    expect(game.create()).toBeDisabled();

    game.none().focus();
    fireEvent.click(game.none());
    expect(game.none()).toHaveFocus();
    expect(game.none()).toHaveAttribute('aria-disabled', 'true');
    expect(game.tracker).toHaveValue('');
    expect(game.create()).toBeEnabled();
    expect(service.createScheduledGameForApp).not.toHaveBeenCalled();
    fireEvent.click(game.retry());
    await game.panel.findByRole('option', { name: '0' });
    expect(game.tracker).toHaveValue('');
    game.submit();
    expect(await game.panel.findByText('Save denied')).toBeVisible();
    expect(game.opponent).toHaveValue('Visitors');
    expect(service.createScheduledGameForApp).toHaveBeenCalledWith(team.teamId, expect.objectContaining({
      opponent: 'Visitors', statTrackerConfigId: ''
    }), auth.user);
  });

  it('requires a choice at cap, disambiguates labels, retains a listed ID and requires re-selection if it disappears', async () => {
    const options = [option('a', 'Same'), option('b', 'Same'), option('c', 'Same (a)'), option('0', 'No tracker config')];
    service.loadScheduleStatTrackerConfigsForApp
      .mockResolvedValueOnce(inventory(options, true))
      .mockResolvedValueOnce(inventory(options))
      .mockResolvedValueOnce(inventory());
    service.createScheduledGameForApp.mockResolvedValue(undefined);
    renderStaffTools();
    const game = singleGame();
    const placeholder = await game.panel.findByRole('option', { name: 'Choose a tracker config' });
    expect(placeholder).toBeDisabled();
    expect(game.tracker).not.toHaveValue('');
    game.submit();
    expect(service.createScheduledGameForApp).not.toHaveBeenCalled();
    const labels = within(game.tracker).getAllByRole('option').map((row) => row.textContent);
    expect(new Set(labels).size).toBe(labels.length);
    expect(within(game.tracker).getByRole('option', { name: 'Same (a) (2)' })).toHaveValue('a');
    expect(within(game.tracker).getByRole('option', { name: 'No tracker config (0)' })).toHaveValue('0');
    fireEvent.change(game.tracker, { target: { value: '0' } });
    expect(game.create()).toBeEnabled();
    fireEvent.click(game.retry());
    await game.panel.findByRole('option', { name: 'No tracker config (0)' });
    expect(game.tracker).toHaveValue('0');
    fireEvent.click(game.retry());
    await game.panel.findByText(/Selected tracker config is no longer listed/);
    game.submit();
    expect(service.createScheduledGameForApp).not.toHaveBeenCalled();
    fireEvent.change(game.tracker, { target: { value: '' } });
    game.submit();
    await waitFor(() => expect(service.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledTimes(4));
    expect(service.createScheduledGameForApp).toHaveBeenCalledWith(team.teamId, expect.objectContaining({
      statTrackerConfigId: ''
    }), auth.user);
  });

  it('keeps an unanswered cap decision through retry, unlike a fresh 99-row draft', async () => {
    const options = Array.from({ length: 100 }, (_, i) => option(String(i), `Config ${i}`));
    const smaller = inventory(options.slice(0, 99));
    service.loadScheduleStatTrackerConfigsForApp
      .mockResolvedValueOnce(inventory(options, true))
      .mockResolvedValue(smaller);
    const first = renderStaffTools();
    const game = singleGame();
    await game.panel.findByRole('option', { name: 'Config 99' });
    fireEvent.click(game.retry());
    await game.panel.findByRole('option', { name: 'Config 98' });
    expect(game.tracker).toHaveValue('/choose-tracker-config');
    game.submit();
    expect(service.createScheduledGameForApp).not.toHaveBeenCalled();
    fireEvent.change(game.tracker, { target: { value: '' } });
    expect(game.tracker).toHaveValue('');
    first.unmount();
    renderStaffTools();
    const fresh = singleGame();
    await fresh.panel.findByRole('option', { name: 'Config 98' });
    expect(fresh.tracker).toHaveValue('');
  });

  it.each([true, false])('retires A→B→A reads through either selector (newest first: %s)', async (newestFirst) => {
    const requests: Array<{
      current: () => boolean; resolve: (value: ReturnType<typeof inventory>) => void; reject: (error: Error) => void
    }> = [];
    service.loadScheduleStatTrackerConfigsForApp.mockImplementation((_team, _user, request) =>
      new Promise((resolve, reject) => requests.push({ current: request.isCurrent, resolve, reject }))
    );
    const options = [team, otherTeam];
    const { rerender, unmount } = renderStaffTools({ manageableTeamOptions: options });
    const game = singleGame();
    fireEvent.change(game.opponent, { target: { value: 'Visitors' } });
    await waitFor(() => expect(requests).toHaveLength(1));
    fireEvent.change(screen.getByLabelText('Team to manage'), { target: { value: otherTeam.teamId } });
    await waitFor(() => expect(requests).toHaveLength(2));
    rerender({ manageableTeamOptions: options, selectedTeamId: otherTeam.teamId });
    rerender({ manageableTeamOptions: options, selectedTeamId: team.teamId });
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(requests.map((read) => read.current())).toEqual([false, false, true]);
    const stale = async () => act(async () => {
      requests[0].resolve(inventory([option('same', 'Old A')]));
      requests[1].reject(new Error('Old B'));
    });
    if (!newestFirst) {
      await stale();
      expect(game.create()).toBeDisabled();
    }
    await act(async () => requests[2].resolve(inventory([option('same', 'Fresh A')])));
    if (newestFirst) await stale();
    expect(game.opponent).toHaveValue('Visitors');
    expect(game.tracker).toHaveValue('');
    expect(game.panel.getByRole('option', { name: 'Fresh A' })).toBeVisible();
    expect(game.panel.queryByRole('option', { name: 'Old A' })).toBeNull();
    expect(game.panel.queryByRole('alert')).toBeNull();
    unmount();
    expect(requests[2].current()).toBe(false);
  });

  it.each(['rejection', 'empty fallback'])('retries the ordinary tournament lookup in place after %s', async (failure) => {
    let attempts = 0;
    let finishRetry!: (configs: ReturnType<typeof option>[]) => void;
    service.loadScheduleStatTrackerConfigsForApp.mockImplementation((_team, _user, request) => {
      if (request) return Promise.resolve(inventory());
      attempts += 1;
      if (attempts === 1) return failure === 'rejection'
        ? Promise.reject(new Error('Tracker lookup failed'))
        : Promise.resolve([]);
      return new Promise((resolve) => { finishRetry = resolve; });
    });
    renderStaffTools();
    fireEvent.click(screen.getByRole('button', { name: 'New tournament block' }));
    const tournament = within(screen.getByRole('region', { name: 'Create tournament' }));
    const retry = await tournament.findByRole('button', { name: 'Retry tracker lookup' });
    const opponent = tournament.getByLabelText('Game 1 opponent');
    fireEvent.change(opponent, { target: { value: 'Fixture visitors' } });
    fireEvent.click(tournament.getByRole('button', { name: 'Add another game' }));
    const second = tournament.getByLabelText('Game 2 opponent');
    fireEvent.change(second, { target: { value: 'Fixture guests' } });
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(attempts).toBe(2);
    expect(tournament.getByRole('button', { name: 'Create tournament' })).toBeEnabled();
    expect(service.createScheduledTournamentBlockForApp).not.toHaveBeenCalled();
    await act(async () => finishRetry([option('recovered', 'Recovered setup')]));
    expect(tournament.getAllByRole('option', { name: 'Recovered setup' })).toHaveLength(2);
    expect(tournament.queryByText('Tracker lookup failed')).toBeNull();
    expect(opponent).toHaveValue('Fixture visitors');
    expect(second).toHaveValue('Fixture guests');
  });

  it.each(['success', 'rejection'])('ignores retired modal lookup %s and retains ordinary option order and row choices', async (outcome) => {
    const ordinary = [option('z', 'Same'), option('a', 'Same')];
    let settleOld!: () => void;
    let settleCurrent!: (options: typeof ordinary) => void;
    service.loadScheduleStatTrackerConfigsForApp.mockImplementation((_team, _user, request) => {
      if (request) return Promise.resolve(inventory([option('single')], true));
      return new Promise((resolve, reject) => {
        if (!settleOld) settleOld = () => outcome === 'success' ? resolve([option('retired')]) : reject(new Error('Retired lookup'));
        else settleCurrent = resolve;
      });
    });
    service.createScheduledTournamentBlockForApp.mockResolvedValueOnce(['block']);
    renderStaffTools();
    const game = singleGame();
    await game.panel.findByRole('option', { name: 'single' });
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'New tournament block' }));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    open();
    await act(async () => settleCurrent(ordinary));
    const tournament = within(screen.getByRole('region', { name: 'Create tournament' }));
    const field = (name: string, value: string) => fireEvent.change(tournament.getByLabelText(name), { target: { value } });
    const tracker = tournament.getByLabelText('Game 1 tracker config');
    expect(within(tracker).getAllByRole('option', { name: 'Same' }).map((row) => (row as HTMLOptionElement).value)).toEqual(['z', 'a']);
    field('Tournament division', 'Fixture division');
    field('Tournament bracket', 'Fixture bracket');
    field('Tournament round', 'Fixture round');
    field('Game 1 opponent', 'Fixture visitors');
    field('Game 1 tracker config', 'z');
    fireEvent.click(tournament.getByRole('button', { name: 'Add another game' }));
    field('Game 2 opponent', 'Fixture guests');
    field('Game 2 tracker config', 'a');

    await act(async () => settleOld());
    expect(tournament.queryByRole('option', { name: 'retired' })).toBeNull();
    expect(tournament.queryByText('Retired lookup')).toBeNull();
    expect(tournament.queryByRole('button', { name: 'Retry tracker lookup' })).toBeNull();
    fireEvent.click(game.retry());
    expect(game.create()).toBeDisabled();
    expect(tracker).toHaveValue('z');
    expect(tournament.getByLabelText('Game 2 tracker config')).toHaveValue('a');
    fireEvent.click(tournament.getByRole('button', { name: 'Create tournament' }));
    await waitFor(() => expect(service.createScheduledTournamentBlockForApp).toHaveBeenCalledWith(
      team.teamId, expect.objectContaining({ games: [
        expect.objectContaining({ statTrackerConfigId: 'z' }),
        expect.objectContaining({ statTrackerConfigId: 'a' })
      ] }), auth.user
    ));
    expect(service.loadScheduleStatTrackerConfigsForApp.mock.calls.filter((call) => call.length === 2)).toEqual([
      [team.teamId, auth.user], [team.teamId, auth.user]
    ]);
  });

  it('retires same-team reads and full drafts on UID change and does not reset the replacement after an old save', async () => {
    let finishSave!: () => void;
    service.createScheduledGameForApp.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    const { rerender } = renderStaffTools();
    const game = singleGame();
    await waitFor(() => expect(game.create()).toBeEnabled());
    fireEvent.change(game.opponent, { target: { value: 'Old draft' } });
    game.submit();
    const oldRequest = service.loadScheduleStatTrackerConfigsForApp.mock.calls[0][2];
    const replacement = { user: { uid: 'replacement' } } as AuthState;
    rerender({ auth: replacement });
    expect(oldRequest.isCurrent()).toBe(false);
    expect(game.opponent).toHaveValue('');
    fireEvent.change(game.opponent, { target: { value: 'New draft' } });
    await act(async () => finishSave());
    expect(game.opponent).toHaveValue('New draft');
    expect(service.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledTimes(2);
    expect(service.loadScheduleStatTrackerConfigsForApp.mock.calls[1][1]).toBe(replacement.user);
    rerender({ auth: { user: null } as AuthState });
    expect(game.create()).toBeDisabled();
    expect(service.loadScheduleStatTrackerConfigsForApp).toHaveBeenCalledTimes(2);
  });
});

describe('#5366 past-date schedule warning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scheduleServiceMocks.createScheduledPracticeForApp.mockResolvedValue(undefined);
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockImplementation(async (_team, _user, request) => request ? { options: [], sport: null, capped: false } : []);
  });

  afterEach(() => cleanup());

  it('gates direct submit and the past-date warning until the lookup settles', async () => {
    let finish!: (value: { options: []; sport: null; capped: boolean }) => void;
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockImplementationOnce(() =>
      new Promise((resolve) => { finish = resolve; })
    );
    scheduleServiceMocks.createScheduledGameForApp.mockResolvedValue(undefined);
    renderStaffTools();
    const region = screen.getByRole('region', { name: 'Create game' });
    const panel = within(region);
    fireEvent.change(panel.getByLabelText('Opponent'), { target: { value: 'Visitors' } });
    fireEvent.change(panel.getByLabelText('Starts'), {
      target: { value: toLocalInput(new Date(Date.now() - 86_400_000)) }
    });
    fireEvent.submit(region.querySelector('form')!);
    expect(panel.getByRole('button', { name: 'Create game' })).toBeDisabled();
    expect(panel.queryByRole('alert')).toBeNull();
    expect(scheduleServiceMocks.createScheduledGameForApp).not.toHaveBeenCalled();

    await waitFor(() => expect(finish).toBeTypeOf('function'));
    await act(async () => finish({ options: [], sport: null, capped: false }));
    fireEvent.submit(region.querySelector('form')!);
    expect(panel.getByRole('alert')).toHaveTextContent('This game starts in the past');
    fireEvent.click(panel.getByRole('button', { name: 'Create game anyway' }));
    await waitFor(() => expect(scheduleServiceMocks.createScheduledGameForApp).toHaveBeenCalledWith(
      'team-1', expect.objectContaining({ opponent: 'Visitors', statTrackerConfigId: '' }), auth.user
    ));
  });

  it('explains missing links without blocking a free-text practice location', async () => {
    const { practicePanel } = renderStaffTools();
    const panel = within(practicePanel);
    fireEvent.change(panel.getByLabelText('Location'), { target: { value: "Dad's" } });
    expect(panel.getByText(/add a venue or street address/i)).toBeVisible();
    fireEvent.click(panel.getByRole('button', { name: 'Create practice' }));
    await waitFor(() => expect(scheduleServiceMocks.createScheduledPracticeForApp).toHaveBeenCalledWith(
      'team-1', expect.objectContaining({ location: "Dad's" }), auth.user
    ));
  });

  it('warns instead of silently creating a practice dated in the past, then saves on confirm', async () => {
    const { practicePanel, onStatusMessage } = renderStaffTools();
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    yesterday.setSeconds(0, 0);
    setPracticeDates(practicePanel, yesterday);

    fireEvent.click(within(practicePanel).getByRole('button', { name: 'Create practice' }));

    expect(await within(practicePanel).findByRole('alert')).toHaveTextContent('This practice starts in the past');
    expect(scheduleServiceMocks.createScheduledPracticeForApp).not.toHaveBeenCalled();

    fireEvent.click(within(practicePanel).getByRole('button', { name: 'Create practice anyway' }));

    await waitFor(() => expect(scheduleServiceMocks.createScheduledPracticeForApp).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onStatusMessage).toHaveBeenCalledWith('Practice created and schedule refreshed.'));
  });

  it('re-warns when the start time changes to a different past date', async () => {
    const { practicePanel } = renderStaffTools();
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    twoDaysAgo.setSeconds(0, 0);
    setPracticeDates(practicePanel, twoDaysAgo);
    fireEvent.click(within(practicePanel).getByRole('button', { name: 'Create practice' }));
    await within(practicePanel).findByRole('alert');

    const threeDaysAgo = new Date(twoDaysAgo.getTime() - 24 * 60 * 60 * 1000);
    setPracticeDates(practicePanel, threeDaysAgo);
    expect(within(practicePanel).queryByRole('alert')).toBeNull();

    fireEvent.click(within(practicePanel).getByRole('button', { name: 'Create practice' }));
    expect(await within(practicePanel).findByRole('alert')).toBeInTheDocument();
    expect(scheduleServiceMocks.createScheduledPracticeForApp).not.toHaveBeenCalled();
  });

  it('creates a future practice with no warning', async () => {
    const { practicePanel } = renderStaffTools();
    fireEvent.click(within(practicePanel).getByRole('button', { name: 'Create practice' }));
    await waitFor(() => expect(scheduleServiceMocks.createScheduledPracticeForApp).toHaveBeenCalledTimes(1));
    expect(within(practicePanel).queryByRole('alert')).toBeNull();
  });

  it('only flags start times before now', () => {
    const now = new Date('2026-11-25T12:00:00.000Z');
    expect(getScheduleBackdateWarning('practice', new Date('2026-11-24T18:00:00.000Z'), now)?.message).toContain('This practice starts in the past');
    expect(getScheduleBackdateWarning('game', new Date('2026-11-24T18:00:00.000Z'), now)?.message).toContain('This game starts in the past');
    expect(getScheduleBackdateWarning('practice', new Date('2026-11-26T18:00:00.000Z'), now)).toBeNull();
    expect(getScheduleBackdateWarning('practice', new Date('invalid'), now)).toBeNull();
  });
});

describe('weekly practice weekday defaults', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each([false, true])('follows the local start until a weekday is edited (repeat first: %s)', (repeatFirst) => {
    vi.setSystemTime(new Date(2026, 11, 20, 12));
    const { practicePanel } = renderStaffTools();
    const panel = within(practicePanel);
    const repeat = () => fireEvent.click(panel.getByLabelText('Repeat weekly'));
    const start = (value: string) => fireEvent.change(panel.getByLabelText('Starts'), { target: { value } });
    const checked = () => panel.queryAllByRole('checkbox', { checked: true }).filter((box) => box !== panel.getByLabelText('Repeat weekly'));
    if (repeatFirst) repeat();
    start('2026-12-24T23:55');
    if (!repeatFirst) repeat();
    for (const date of ['2026-12-24', '2026-12-31', '2027-01-07']) {
      start(date + 'T23:55');
      expect(checked()).toEqual([panel.getByRole('checkbox', { name: 'Thu' })]);
    }
    start('');
    expect(checked()).toEqual([]);
    start('2027-01-08T23:55');
    expect(checked()).toEqual([panel.getByRole('checkbox', { name: 'Fri' })]);
    fireEvent.click(panel.getByRole('checkbox', { name: 'Fri' }));
    start('2027-01-07T23:55');
    repeat();
    repeat();
    expect(checked()).toEqual([]);
  });

  it('preserves manual weekdays after a failed save and restores auto defaults after success', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12));
    const save = scheduleServiceMocks.createScheduledPracticeForApp;
    save.mockReset().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({ id: 'practice-1' });
    const { practicePanel } = renderStaffTools();
    const panel = within(practicePanel);
    setPracticeDates(practicePanel, new Date(2026, 11, 24, 23, 55));
    fireEvent.click(panel.getByLabelText('Repeat weekly'));
    for (const day of ['Thu', 'Tue', 'Sat']) fireEvent.click(panel.getByRole('checkbox', { name: day }));
    setPracticeDates(practicePanel, new Date(2026, 11, 25, 23, 55));
    const submit = () => fireEvent.click(panel.getByRole('button', { name: 'Create practice' }));
    expect(save).not.toHaveBeenCalled();
    submit();
    expect(await panel.findByText('Offline')).toBeVisible();
    expect(panel.getByRole('checkbox', { name: 'Tue' })).toBeChecked();
    expect(panel.getByRole('checkbox', { name: 'Sat' })).toBeChecked();
    submit();
    await waitFor(() => expect(panel.getByLabelText('Repeat weekly')).not.toBeChecked());
    expect(save).toHaveBeenCalledTimes(2);
    for (const [, form] of save.mock.calls) expect(form.recurrence.byDays).toEqual(['TU', 'SA']);
    setPracticeDates(practicePanel, new Date(2026, 11, 31, 23, 55));
    fireEvent.click(panel.getByLabelText('Repeat weekly'));
    expect(panel.getByRole('checkbox', { name: 'Thu' })).toBeChecked();
    expect(panel.getByRole('checkbox', { name: 'Tue' })).not.toBeChecked();
  });
});
