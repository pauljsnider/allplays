// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, useLayoutEffect, useState } from 'react';
import {
    createParentScheduleRideOffer,
    cancelParentScheduleRideRequest, requestParentScheduleRideSpot, setParentScheduleRideOfferStatus, updateParentScheduleRideRequestStatus,
    loadParentScheduleRideOffers,
    summarizeParentScheduleRideOffers
} from '../../lib/scheduleService';
import { useScheduleRideOffers } from './useScheduleRideOffers';
import { ScheduleEventDetailProvider, useScheduleEventDetailContext } from '../../pages/schedule/ScheduleEventDetailContext';
import type { AuthState } from '../../lib/types';

vi.mock('../../lib/scheduleService', () => ({
    cancelParentScheduleRideRequest: vi.fn(),
    createParentScheduleRideOffer: vi.fn(),
    loadParentScheduleRideOffers: vi.fn(),
    requestParentScheduleRideSpot: vi.fn(),
    setParentScheduleRideOfferStatus: vi.fn(),
    summarizeParentScheduleRideOffers: vi.fn((offers: any[]) => ({
        offerCount: offers.length,
        seatsLeft: offers.reduce((sum, offer) => sum + Math.max(0, Number(offer.seatCapacity || 0) - Number(offer.seatCountConfirmed || 0)), 0),
        requests: offers.reduce((sum, offer) => sum + (offer.requests?.length || 0), 0),
        pending: 0,
        confirmed: 0,
        isFull: false
    })),
    updateParentScheduleRideRequestStatus: vi.fn()
}));

const auth: AuthState = {
    user: {
        uid: 'parent-1',
        email: 'parent@example.com',
        displayName: 'Parent One'
    } as any,
    profile: null,
    loading: false,
    error: null,
    roles: [],
    isParent: true,
    isCoach: false,
    isAdmin: false,
    isPlatformAdmin: false,
    refresh: vi.fn(),
    signOut: vi.fn()
};

function buildEvent(overrides: Record<string, unknown> = {}) {
    return {
        eventKey: 'team-1::game-1::player-1',
        id: 'game-1',
        teamId: 'team-1',
        childId: 'player-1',
        childName: 'Avery Smith',
        isDbGame: true,
        isCancelled: false,
        rideshareSummary: { offerCount: 0, seatsLeft: 0, requests: 0, pending: 0, confirmed: 0, isFull: false },
        ...overrides
    } as any;
}

function RideOffersProbe({ onSwitchEvent }: { onSwitchEvent?: () => void }) {
    const rideOffers = useScheduleRideOffers();
    const { event } = useScheduleEventDetailContext();

    return (
        <div>
            <div data-testid="event-id">{event.id}</div>
            <div data-testid="loading">{String(rideOffers.loading)}</div>
            <div data-testid="submitting">{String(rideOffers.submitting || '')}</div>
            <div data-testid="offers-count">{String(rideOffers.offers.length)}</div>
            <div data-testid="summary-count">{String(event.rideshareSummary?.offerCount || 0)}</div>
            <div>{rideOffers.message || ''}</div>
            <div>{rideOffers.error || ''}</div>
            <button type="button" onClick={() => rideOffers.submit()}>Create offer</button>
            {onSwitchEvent ? <button type="button" onClick={onSwitchEvent}>Switch event</button> : null}
        </div>
    );
}

function renderProbe() {
    function Harness() {
        const [selectedIndex, setSelectedIndex] = useState(0);
        const [events, setEvents] = useState([
            buildEvent(),
            buildEvent({ eventKey: 'team-1::game-2::player-2', id: 'game-2', childId: 'player-2', childName: 'Blake Jones' })
        ]);

        return (
            <ScheduleEventDetailProvider
                value={{
                    auth,
                    event: events[selectedIndex],
                    childEvents: events,
                    refreshEvent: vi.fn(),
                    updateEvents: (updater) => setEvents((current) => updater(current))
                }}
            >
                <RideOffersProbe onSwitchEvent={() => setSelectedIndex(1)} />
            </ScheduleEventDetailProvider>
        );
    }

    return render(<Harness />);
}

describe('useScheduleRideOffers', () => {
    afterEach(() => {
        cleanup();
        vi.clearAllMocks();
    });

    it('keeps the rideshare action busy until the refresh finishes', async () => {
        let resolveRefresh: (value: any) => void = () => {
            throw new Error('Expected ride-offer refresh resolver to be captured.');
        };
        vi.mocked(loadParentScheduleRideOffers)
            .mockResolvedValueOnce([] as any)
            .mockImplementationOnce(() => new Promise((resolve) => {
                resolveRefresh = resolve;
            }));
        vi.mocked(createParentScheduleRideOffer).mockResolvedValue(undefined as any);

        renderProbe();

        await waitFor(() => {
            expect(loadParentScheduleRideOffers).toHaveBeenCalledTimes(1);
        });

        fireEvent.click(screen.getByRole('button', { name: 'Create offer' }));

        await waitFor(() => {
            expect(createParentScheduleRideOffer).toHaveBeenCalledTimes(1);
        });
        expect(screen.getByTestId('loading').textContent).toBe('true');
        expect(screen.getByTestId('submitting').textContent).toBe('create-offer');
        expect(screen.getByTestId('offers-count').textContent).toBe('0');

        resolveRefresh([
            {
                id: 'offer-1',
                driverUserId: 'parent-1',
                driverName: 'Parent One',
                seatCapacity: 3,
                seatCountConfirmed: 1,
                direction: 'to',
                status: 'open',
                requests: []
            }
        ] as any);

        await waitFor(() => {
            expect(screen.getByText('Ride offer saved.')).toBeTruthy();
        });
        expect(screen.getByTestId('submitting').textContent).toBe('');
        expect(screen.getByTestId('offers-count').textContent).toBe('1');
    });

    it('loads and refreshes ride offers after a successful offer submission', async () => {
        vi.mocked(loadParentScheduleRideOffers)
            .mockResolvedValueOnce([] as any)
            .mockResolvedValueOnce([
                {
                    id: 'offer-1',
                    driverUserId: 'parent-1',
                    driverName: 'Parent One',
                    seatCapacity: 3,
                    seatCountConfirmed: 1,
                    direction: 'to',
                    status: 'open',
                    requests: []
                }
            ] as any);
        vi.mocked(createParentScheduleRideOffer).mockResolvedValue(undefined as any);

        renderProbe();

        await waitFor(() => {
            expect(loadParentScheduleRideOffers).toHaveBeenCalledTimes(1);
        });

        fireEvent.click(screen.getByRole('button', { name: 'Create offer' }));

        await waitFor(() => {
            expect(createParentScheduleRideOffer).toHaveBeenCalledWith(expect.objectContaining({ id: 'game-1' }), auth.user, expect.objectContaining({ seatCapacity: 3, direction: 'to', note: '' }));
        });
        await waitFor(() => {
            expect(loadParentScheduleRideOffers).toHaveBeenCalledTimes(2);
        });
        await waitFor(() => {
            expect(screen.getByText('Ride offer saved.')).toBeTruthy();
        });
        expect(screen.getByTestId('offers-count').textContent).toBe('1');
        expect(screen.getByTestId('summary-count').textContent).toBe('1');
        expect(summarizeParentScheduleRideOffers).toHaveBeenCalled();
    });

    it('surfaces ride-offer submission failures without changing shared summary state', async () => {
        vi.mocked(loadParentScheduleRideOffers).mockResolvedValue([
            {
                id: 'offer-1',
                driverUserId: 'parent-1',
                driverName: 'Parent One',
                seatCapacity: 3,
                seatCountConfirmed: 1,
                direction: 'to',
                status: 'open',
                requests: []
            }
        ] as any);
        vi.mocked(createParentScheduleRideOffer).mockRejectedValue(new Error('Unable to save ride offer.'));

        renderProbe();

        await waitFor(() => {
            expect(loadParentScheduleRideOffers).toHaveBeenCalledTimes(1);
        });

        fireEvent.click(screen.getByRole('button', { name: 'Create offer' }));

        await waitFor(() => {
            expect(screen.getByText('Unable to save ride offer.')).toBeTruthy();
        });
        expect(screen.getByTestId('offers-count').textContent).toBe('1');
        expect(screen.getByTestId('summary-count').textContent).toBe('1');
    });

    it('reloads ride offers when the selected schedule event changes', async () => {
        vi.mocked(loadParentScheduleRideOffers)
            .mockResolvedValueOnce([] as any)
            .mockResolvedValueOnce([
                {
                    id: 'offer-2',
                    driverUserId: 'parent-2',
                    driverName: 'Parent Two',
                    seatCapacity: 2,
                    seatCountConfirmed: 0,
                    direction: 'from',
                    status: 'open',
                    requests: []
                }
            ] as any);

        renderProbe();

        await waitFor(() => {
            expect(loadParentScheduleRideOffers).toHaveBeenCalledWith(
                expect.objectContaining({ id: 'game-1' }),
                auth.user,
                [expect.objectContaining({ childId: 'player-1' })],
                true, expect.any(Function)
            );
        });

        fireEvent.click(screen.getByRole('button', { name: 'Switch event' }));

        await waitFor(() => {
            expect(screen.getByTestId('event-id').textContent).toBe('game-2');
        });
        await waitFor(() => {
            expect(loadParentScheduleRideOffers).toHaveBeenCalledWith(
                expect.objectContaining({ id: 'game-2' }),
                auth.user,
                [expect.objectContaining({ childId: 'player-2' })],
                true, expect.any(Function)
            );
        });
        expect(screen.getByTestId('offers-count').textContent).toBe('1');
        expect(screen.getByTestId('summary-count').textContent).toBe('1');
    });

    it('surfaces rideshare load failures instead of treating them like an empty state', async () => {
        vi.mocked(loadParentScheduleRideOffers).mockRejectedValue(new Error('Unable to load rideshare offers.'));

        renderProbe();

        await waitFor(() => {
            expect(screen.getByText('Unable to load rideshare offers.')).toBeTruthy();
        });
        expect(screen.getByTestId('offers-count').textContent).toBe('0');
        expect(screen.getByTestId('summary-count').textContent).toBe('0');
    });

    it('preserves explicit rideshare availability errors during load failures', async () => {
        vi.mocked(loadParentScheduleRideOffers).mockRejectedValue(new Error('Rideshare unavailable.'));

        renderProbe();

        await waitFor(() => {
            expect(screen.getByText('Rideshare unavailable.')).toBeTruthy();
        });
        expect(screen.getByTestId('offers-count').textContent).toBe('0');
        expect(screen.getByTestId('summary-count').textContent).toBe('0');
    });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const first = buildEvent({ isTeamAdmin: true });
const second = buildEvent({ eventKey: 'sibling', childId: 'second', childName: '', isTeamAdmin: true,
  rideshareSummary: { offerCount: 7 } });
const card = { id: 'shared', sourceGameId: 'legacy', status: 'open', driverUserId: 'other', seatCapacity: 2,
  requests: [{ id: 'own', parentUserId: auth.user!.uid, childId: first.childId, status: 'pending' }] } as any;
const load = vi.mocked(loadParentScheduleRideOffers);
const create = vi.mocked(createParentScheduleRideOffer);

function mountPanel(strict = false) {
  type Panel = ReturnType<typeof useScheduleRideOffers>;
  const commits: Panel[] = [];
  const updates = vi.fn();
  function Probe() {
    const panel = useScheduleRideOffers();
    useLayoutEffect(() => { commits.push(panel); });
    return null;
  }
  function tree(event = first, account = auth, rows = [first, second]) {
    const panel = <ScheduleEventDetailProvider value={{
      event, auth: account, childEvents: rows, refreshEvent: vi.fn(), updateEvents: (fn) => updates(fn)
    }}><Probe /></ScheduleEventDetailProvider>;
    return strict ? <StrictMode>{panel}</StrictMode> : panel;
  }
  const view = render(tree());
  return {
    get panel() { return commits[commits.length - 1]; },
    updates, unmount: view.unmount,
    change(...args: Parameters<typeof tree>) {
      const index = commits.length;
      view.rerender(tree(...args));
      return commits[index];
    }
  };
}

describe('rideshare view ownership', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    load.mockReset();
    create.mockReset();
  });

  it('starts clean at commit and keeps drafts across equivalent household renders', async () => {
    load.mockResolvedValue([card]);
    const view = mountPanel();
    await act(async () => {});
    const old = view.panel;
    act(() => {
      old.setNote('draft');
      old.setSeatCapacity('6');
      old.setDirection('from');
      old.setFormOpen(true);
    });
    view.change({ ...first, rideshareSummary: {} }, auth, [second, first, second]);
    expect(view.panel.note).toBe('draft');
    expect(load).toHaveBeenCalledTimes(1);
    const next = deferred<any[]>();
    load.mockReturnValueOnce(next.promise);
    const start = view.change(second);
    expect(start).toMatchObject({ loading: true, ready: false, offers: [], submitting: null, error: null, message: null,
      formOpen: false, note: '', direction: 'to', seatCapacity: '3', summary: second.rideshareSummary });
    expect(start.childChoices[1].childName).toBe('Player');
    await act(async () => {
      old.setNote('retired');
      await old.retry();
      await old.submit();
      await old.toggleOfferStatus(card);
      next.resolve([card]);
    });
    expect(view.panel.note).toBe('');
    expect(load).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
    expect(setParentScheduleRideOfferStatus).not.toHaveBeenCalled();
    expect(view.panel.resolveSelectedChildId(card)).toBe(second.childId);
    const rows = [first, second, buildEvent({ id: 'other' })];
    expect(view.updates.mock.calls[0][0](rows)).toBe(rows);
    const current = view.updates.mock.calls[1][0];
    expect(current([first])).toEqual([first]);
    const updated = current(rows);
    expect(updated.map((row: any) => row.rideshareSummary.offerCount)).toEqual([1, 1, 0]);
    expect(updated[2]).toBe(rows[2]);
    expect(second.rideshareSummary.offerCount).toBe(7);
  });

  it('tracks account, role, eligible children, team, game and sign-out independently', async () => {
    load.mockResolvedValue([card]);
    const view = mountPanel();
    await act(async () => {});
    let calls = 1;
    const change = async (event: any, account = auth, rows = [first, second], active = true) => {
      act(() => view.panel.setNote('draft'));
      const start = view.change(event, account, rows);
      expect(start).toMatchObject({ offers: [], ready: false, note: '', loading: active });
      await act(async () => {});
      if (active) calls++;
      expect(load).toHaveBeenCalledTimes(calls);
      expect(view.panel.ready).toBe(active);
    };
    await change(first, { ...auth, user: { ...auth.user!, uid: 'other' } });
    await change(first);
    await change(first, { ...auth, isAdmin: true });
    await change(first);
    await change(first, auth, [first]);
    for (const patch of [{ isTeamAdmin: false }, { teamId: 'another' }, { id: 'another' }, { eventKey: 'other' },
      { isDbGame: false }, { isCancelled: true }]) {
      const row = { ...first, ...patch };
      await change(row, auth, [row], row.isDbGame && !row.isCancelled);
      await change(first, auth, [first]);
    }
    await change(first, { ...auth, user: null }, [first], false);
    expect(view.panel.childChoices).toEqual([]);
    await change(first);
  });

  it('retires strict replay and unmounted work even across an identical remount', async () => {
    const held = deferred<any[]>();
    load.mockReturnValue(held.promise);
    const view = mountPanel(true);
    expect(load.mock.calls.map((call) => call[4]?.())).toEqual([false, true]);
    view.unmount();
    load.mockResolvedValue([card]);
    const next = mountPanel();
    await act(async () => held.resolve([]));
    expect(view.updates).not.toHaveBeenCalled();
    expect(next.panel.offers).toEqual([card]);
  });

  it('rejects stale cards, requests and picker targets while current controls still work', async () => {
    const replacement = { ...card, sourceGameId: 'current' };
    load.mockResolvedValueOnce([card]).mockResolvedValue([replacement]);
    const view = mountPanel();
    await act(async () => {});
    const prior = view.panel;
    await act(async () => { await prior.retry(); });
    await act(async () => {
      prior.selectChildForOffer(card, second.childId);
      await prior.toggleOfferStatus(card);
      await prior.updateRequestStatus(card, 'own', 'confirmed');
      await view.panel.updateRequestStatus(replacement, 'absent', 'confirmed');
      await view.panel.requestSpot(replacement, view.panel.childChoices[1]);
    });
    expect(view.panel.resolveSelectedChildId(replacement)).toBe(first.childId);
    act(() => view.panel.selectChildForOffer(replacement, second.childId));
    await act(async () => { await view.panel.cancelRequest(replacement, 'own'); });
    expect(requestParentScheduleRideSpot).not.toHaveBeenCalled();
    expect(cancelParentScheduleRideRequest).not.toHaveBeenCalled();
    expect(setParentScheduleRideOfferStatus).not.toHaveBeenCalled();
    expect(updateParentScheduleRideRequestStatus).not.toHaveBeenCalled();
    vi.mocked(requestParentScheduleRideSpot).mockResolvedValueOnce('requested');
    await act(async () => { await view.panel.requestSpot(replacement, view.panel.childChoices[1]); });
    expect(requestParentScheduleRideSpot).toHaveBeenCalledWith(first, replacement, auth.user, { childId: 'second', childName: 'Player' });
  });

  it('uses the latest successful read and ignores callbacks after it is superseded', async () => {
    const held = deferred<any[]>();
    load.mockReturnValueOnce(held.promise).mockResolvedValueOnce([card]).mockResolvedValueOnce([]);
    const view = mountPanel();
    await act(async () => { await view.panel.retry(); });
    const update = view.updates.mock.calls[0][0];
    await act(async () => { await view.panel.retry(); });
    await act(async () => held.resolve([card, card]));
    expect(view.panel.offers).toEqual([]);
    expect(view.panel.ready).toBe(true);
    expect(view.updates).toHaveBeenCalledTimes(2);
    const rows = [first, second];
    expect(update(rows)).toBe(rows);
  });

  for (const stage of ['initial', 'retry', 'refresh', 'create', 'request', 'cancel', 'decision', 'toggle']) {
    it.each([[false, false], [false, true], [true, false], [true, true]])(
      stage + ' settlement: reject=%s, current finishes first=%s', async (reject, currentFirst) => {
        const held = deferred<any>();
        load.mockResolvedValue([card]);
        if (stage === 'initial') load.mockReturnValueOnce(held.promise);
        if (stage === 'retry') load.mockRejectedValueOnce(new Error('offline'));
        const view = mountPanel();
        await act(async () => {});
        const retired = view.panel;
        const child = retired.childChoices[1];
        const mutations = {
          create: [create, () => retired.submit()],
          request: [requestParentScheduleRideSpot, () => retired.requestSpot(card, child)],
          cancel: [cancelParentScheduleRideRequest, () => retired.cancelRequest(card, 'own')],
          decision: [updateParentScheduleRideRequestStatus, () => retired.updateRequestStatus(card, 'own', 'confirmed')],
          toggle: [setParentScheduleRideOfferStatus, () => retired.toggleOfferStatus(card)]
        } as const;
        if (stage === 'retry' || stage === 'refresh') {
          load.mockReturnValueOnce(held.promise);
          if (stage === 'refresh') create.mockResolvedValueOnce('saved');
          await act(async () => { void (stage === 'retry' ? retired.retry() : retired.submit()); });
          expect(load).toHaveBeenCalledTimes(2);
        } else if (stage !== 'initial') {
          const [service, run] = mutations[stage as keyof typeof mutations];
          vi.mocked(service).mockReturnValue(held.promise);
          if (stage === 'request') act(() => retired.selectChildForOffer(card, child.childId));
          act(() => { void run(); void run(); });
          expect(service).toHaveBeenCalledTimes(1);
        }
        const reads = load.mock.calls.length;
        const writes = create.mock.calls.length;
        const updates = view.updates.mock.calls.length;
        view.change(second);
        await act(async () => {});
        view.change(first);
        await act(async () => {});
        const saving = deferred<string>();
        create.mockReturnValueOnce(saving.promise);
        act(() => { view.panel.setFormOpen(true); view.panel.setNote('current'); });
        act(() => { void view.panel.submit(); });
        const finish = () => act(async () => saving.resolve('new'));
        if (currentFirst) await finish();
        const expected = view.panel;
        await act(async () => {
          if (reject) held.reject(new Error('retired'));
          else held.resolve([]);
          await retired.submit();
          await retired.retry();
          retired.setNote('old');
        });
        expect(view.panel).toMatchObject({ offers: [card], note: currentFirst ? '' : 'current', formOpen: !currentFirst,
          submitting: currentFirst ? null : 'create-offer', ready: currentFirst, error: null,
          message: currentFirst ? 'Ride offer saved.' : null, loading: expected.loading });
        if (!currentFirst) await finish();
        expect(load).toHaveBeenCalledTimes(reads + 3);
        expect(create).toHaveBeenCalledTimes(writes + 1);
        expect(view.updates).toHaveBeenCalledTimes(updates + 3);
        expect(view.panel.ready).toBe(true);
      }
    );
  }
});
