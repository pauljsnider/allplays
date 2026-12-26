// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

function renderStaffTools() {
  const onRefresh = vi.fn().mockResolvedValue(undefined);
  const onStatusMessage = vi.fn();
  render(
    <ScheduleStaffTools
      auth={auth}
      manageableTeamOptions={[team]}
      selectedTeamId="team-1"
      onRefresh={onRefresh}
      onStatusMessage={onStatusMessage}
      onClearError={vi.fn()}
    />
  );
  return { onStatusMessage, practicePanel: screen.getByRole('region', { name: 'Create practice' }) };
}

function setPracticeDates(panel: HTMLElement, start: Date) {
  const end = new Date(start.getTime() + 90 * 60_000);
  fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: toLocalInput(start) } });
  fireEvent.change(within(panel).getByLabelText('Ends', { selector: 'input' }), { target: { value: toLocalInput(end) } });
}

describe('#5366 past-date schedule warning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scheduleServiceMocks.createScheduledPracticeForApp.mockResolvedValue(undefined);
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockResolvedValue([]);
  });

  afterEach(() => cleanup());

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
