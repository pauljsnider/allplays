import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { HomeAssignments } from './HomeAssignments';
const mocks = vi.hoisted(() => ({ family: vi.fn(), players: vi.fn() }));
vi.mock('../../lib/resourcePacketsService', () => ({
  loadResourcePacketLinkedPlayers: mocks.players,
  loadResourcePacketFamily: mocks.family
}));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.players.mockResolvedValue({ players: [{ teamId: 'team', playerId: 'child' }] });
});

it('counts unfinished assignments across pages and links the exact child', async () => {
  const task = {
    teamId: 'team',
    playerId: 'child',
    playerName: 'Child',
    assignmentId: 'a',
    title: 'Balance',
    items: [{ resourceId: 'r' }],
    signals: {}
  };
  mocks.family.mockResolvedValueOnce({ tasks: [task], cursors: { tasks: 'a' } }).mockResolvedValueOnce({
    tasks: [{ ...task, assignmentId: 'b', signals: { r: { opened: { value: true } } } }],
    cursors: { tasks: null }
  });
  render(
    <MemoryRouter>
      <HomeAssignments uid="parent" />
    </MemoryRouter>
  );
  await screen.findByText('Video assignments (1 to do)');
  expect(screen.getByRole('link', { name: /Balance/ })).toHaveAttribute('href', '/players/team/child/resources?assignmentId=a');
  expect(mocks.family).toHaveBeenLastCalledWith('team', 'child', 'a');
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('does not start family reads when linked players arrive after sign-out unmounts Home', async () => {
  const pending = deferred<{ players: { teamId: string; playerId: string }[] }>();
  mocks.players.mockReturnValue(pending.promise);
  const onCount = vi.fn();
  const view = render(
    <MemoryRouter>
      <HomeAssignments uid="parent" onCount={onCount} />
    </MemoryRouter>
  );
  view.unmount();
  await act(async () => {
    pending.resolve({ players: [{ teamId: 'team', playerId: 'child' }] });
  });
  expect(mocks.family).not.toHaveBeenCalled();
  expect(onCount.mock.calls).toEqual([[null]]);
});

it.each(['next-page', 'next-child'] as const)('stops %s requests when an in-flight page finishes after sign-out', async (next) => {
  const pending = deferred<{ tasks: never[]; cursors: { tasks: string | null } }>();
  mocks.players.mockResolvedValue({
    players: [
      { teamId: 'team', playerId: 'child' },
      { teamId: 'team', playerId: 'other' }
    ]
  });
  mocks.family.mockReturnValueOnce(pending.promise).mockResolvedValue({ tasks: [], cursors: { tasks: null } });
  const view = render(
    <MemoryRouter>
      <HomeAssignments uid="parent" />
    </MemoryRouter>
  );
  await waitFor(() => expect(mocks.family).toHaveBeenCalledTimes(1));
  view.unmount();
  await act(async () => {
    pending.resolve({ tasks: [], cursors: { tasks: next === 'next-page' ? 'cursor' : null } });
  });
  expect(mocks.family).toHaveBeenCalledTimes(1);
});

it('does not continue the previous account load after switching users', async () => {
  const old = deferred<{ players: { teamId: string; playerId: string }[] }>();
  mocks.players.mockReturnValueOnce(old.promise).mockResolvedValue({ players: [] });
  const view = render(
    <MemoryRouter>
      <HomeAssignments uid="old-parent" />
    </MemoryRouter>
  );
  view.rerender(
    <MemoryRouter>
      <HomeAssignments uid="new-parent" />
    </MemoryRouter>
  );
  await screen.findByText(/No videos to open/);
  await act(async () => {
    old.resolve({ players: [{ teamId: 'old-team', playerId: 'old-child' }] });
  });
  expect(mocks.family).not.toHaveBeenCalled();
});

it('shows a safe explanation and code after one transient retry (#5307)', async () => {
  mocks.players.mockRejectedValue(Object.assign(new Error('private provider detail'), { cause: { code: 'functions/unavailable' } }));
  render(
    <MemoryRouter>
      <HomeAssignments uid="failing-parent" />
    </MemoryRouter>
  );
  const alert = await screen.findByRole('alert', {}, { timeout: 2000 });
  expect(alert).toHaveTextContent('(unavailable)');
  expect(alert).toHaveTextContent('The service is temporarily unavailable.');
  expect(alert).not.toHaveTextContent('private');
  expect(mocks.players).toHaveBeenCalledTimes(2);
  expect(mocks.family).not.toHaveBeenCalled();
});

it.each(['permission-denied', 'unauthenticated', 'resource-exhausted', 'not-found', 'internal', 'private-code'])(
  'stops at discovery on %s even with legacy profile data',
  async (code) => {
    const props = { uid: code, linkedPlayersFallback: [{ teamId: 'team', playerId: 'child' }] };
    mocks.players.mockRejectedValue(Object.assign(new Error('private detail'), { code: 'functions/' + code }));
    mocks.family.mockResolvedValue({ tasks: [], cursors: { tasks: null } });
    render(
      <MemoryRouter>
        <HomeAssignments {...props} />
      </MemoryRouter>
    );
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent('private');
    if (code !== 'private-code') expect(alert).toHaveTextContent('(' + code + ')');
    expect(mocks.players).toHaveBeenCalledTimes(1);
    expect(mocks.family).not.toHaveBeenCalled();
  }
);

it('retries discovery once and loads both guardian and self links from the server (#5307)', async () => {
  mocks.players.mockRejectedValueOnce({ code: 'functions/deadline-exceeded' }).mockResolvedValue({
    players: [
      { teamId: 'team', playerId: 'child' },
      { teamId: 'team', playerId: 'self' }
    ]
  });
  mocks.family.mockResolvedValueOnce({ tasks: [], cursors: { tasks: null } }).mockResolvedValueOnce({
    tasks: [
      {
        teamId: 'team',
        playerId: 'self',
        playerName: 'Player',
        assignmentId: 'a',
        title: 'Balance',
        items: [{ resourceId: 'r' }],
        signals: {}
      }
    ],
    cursors: { tasks: null }
  });
  render(
    <MemoryRouter>
      <HomeAssignments uid="linked-player" />
    </MemoryRouter>
  );
  await screen.findByText('Video assignments (1 to do)', {}, { timeout: 2000 });
  expect(mocks.players).toHaveBeenCalledTimes(2);
  expect(mocks.family.mock.calls).toEqual([
    ['team', 'child', undefined],
    ['team', 'self', undefined]
  ]);
});

it('retries only the failed page and spends at most one retry per load', async () => {
  mocks.family
    .mockResolvedValueOnce({ tasks: [], cursors: { tasks: 'page2' } })
    .mockRejectedValueOnce({ code: 'functions/aborted' })
    .mockResolvedValueOnce({ tasks: [], cursors: { tasks: 'page3' } })
    .mockRejectedValue({ code: 'functions/unavailable' });
  render(
    <MemoryRouter>
      <HomeAssignments uid="paged" />
    </MemoryRouter>
  );
  expect(await screen.findByRole('alert', {}, { timeout: 2000 })).toHaveTextContent('(unavailable)');
  expect(mocks.players).toHaveBeenCalledTimes(1);
  expect(mocks.family.mock.calls.map((call) => call[2])).toEqual([undefined, 'page2', 'page2', 'page3']);
});

it('cancels a delayed retry after sign-out', async () => {
  vi.useFakeTimers();
  try {
    mocks.players.mockRejectedValue({ code: 'functions/unavailable' });
    const view = render(
      <MemoryRouter>
        <HomeAssignments uid="leaving" />
      </MemoryRouter>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Retrying');
    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.players).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('does not re-fire the callable on remount while an error is shown (#5307)', async () => {
  mocks.players.mockRejectedValue(new Error('still failing'));
  const view = render(
    <MemoryRouter>
      <HomeAssignments uid="remount-parent" />
    </MemoryRouter>
  );
  await screen.findByRole('alert');
  expect(mocks.players).toHaveBeenCalledTimes(1);
  view.unmount();
  render(
    <MemoryRouter>
      <HomeAssignments uid="remount-parent" />
    </MemoryRouter>
  );
  await screen.findByRole('alert');
  expect(mocks.players).toHaveBeenCalledTimes(1);

  mocks.players.mockResolvedValue({ players: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText(/No videos to open/);
  expect(mocks.players).toHaveBeenCalledTimes(2);
});
