// @vitest-environment jsdom
import { Profiler, StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAppDataCache, getParentScheduleSummaryCacheKey, loadCachedAppData } from '../lib/appDataCache';
import {
  hydrateParentScheduleDetails, hydrateParentScheduleEventOptionalDetails as optional,
  loadParentScheduleRideOffers, setParentScheduleRideOfferStatus, type ParentScheduleLoadResult
} from '../lib/scheduleService';
import { storeScheduleEventDetailHandoff } from '../lib/scheduleEventDetailHandoff';
import type { AuthState, AuthUser } from '../lib/types';
import { ScheduleEventDetail } from './ScheduleEventDetail';

vi.hoisted(() => { vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No external requests'))); });
vi.mock('@legacy/firebase-images.js?v=18', () => ({}));
const io = vi.hoisted(() => ({
  sdk: vi.fn(), claims: vi.fn(), request: vi.fn(), fetch: vi.fn(), token: vi.fn(),
  auth: { currentUser: { uid: 'u' } as { uid: string } | null, app: { options: { projectId: 'demo-test' } } },
  native: true, nativeUid: '', notes: vi.fn(), rsvps: vi.fn()
}));
vi.mock('../lib/profileService', () => ({ loadProfileDocument: async () => ({}) }));
vi.mock('../lib/teamDetailService', () => ({ loadTeamStreamUrl: async () => null }));
vi.mock('../lib/nativeRuntime', () => ({ isNativeRuntime: () => io.native }));
vi.mock('../lib/authService', () => ({
  firebaseAuth: io.auth, getNativeAuthIdToken: io.token, getNativeAuthUserId: () => io.nativeUid || io.auth.currentUser?.uid
}));
vi.mock('../lib/adapters/legacyFirebaseAppCheck', () => ({ getPrimaryAppCheckHeaders: (headers: unknown) => headers }));
vi.mock('@legacy/db.js', async (original) => ({ ...await original<object>(),
  getTeam: async () => ({ id: 't', name: 'Squad', ownerId: 'u' }),
  getGame: async () => ({ id: 'g', date: new Date(Date.now() + 3600000), type: 'game', opponent: 'Visitors' }),
  listRideOffersForEvent: io.sdk, getAssignmentClaims: io.claims, requestRideSpot: io.request,
  closeRideOffer: vi.fn(), getRsvps: io.rsvps, getMyRsvps: io.rsvps
}));
vi.mock('@legacy/firebase.js', async (original) => ({ ...await original<object>(), getDoc: io.notes,
  httpsCallable: () => async () => ({ data: { items: [{ id: 't', name: 'Squad', ownerId: 'u' }] } })
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function detail(children = ['a'], admin = false) {
  return { children: [], events: children.map(childId => ({
    id: 'g', teamId: 't', eventKey: 't:g:' + childId, childId, childName: 'Player ' + childId,
    date: new Date(Date.now() + 3600000), type: 'game', isDbGame: true, isLinkedParentChild: true,
    isTeamAdmin: admin, isTeamStaff: admin, isCancelled: false, status: 'scheduled', assignments: [],
    rideshareSummary: null, availabilityNotes: [], calendarUrls: [], myRsvp: 'not_responded'
  })) } as unknown as ParentScheduleLoadResult;
}

const ok = (payload: unknown, status = 200) => ({ ok: status === 200, status, json: async () => payload });
const doc = (id: string, fields = {}) => ({ name: 'projects/demo-test/databases/(default)/documents/' + id, fields });
const list = (seats = 7, driver = 'driver') => ok({ documents: [doc('ride', {
  seatCapacity: { integerValue: String(seats) }, driverUserId: { stringValue: driver }
})] });
const summary = { seatsLeft: 7, requests: 1, pending: 1, confirmed: 0, offerCount: 1, isFull: false };
const offers = (seatCapacity = 7) => [{ id: 'ride', driverUserId: 'driver', seatCapacity, requests: [] as object[] }];
const read = (schedule = detail()) => optional(schedule).then(result => result.events[0].rideshareSummary);

beforeEach(() => {
  io.native = true;
  io.nativeUid = '';
  io.auth.currentUser = { uid: 'u' };
  io.sdk.mockRejectedValue(new Error('offline'));
  io.claims.mockResolvedValue({});
  io.rsvps.mockResolvedValue([]);
  io.token.mockResolvedValue('synthetic');
  io.fetch.mockImplementation(async (url: string) => new URL(url).pathname.endsWith('/rideOffers') ? list() : ok(doc('req')));
  vi.stubGlobal('fetch', io.fetch);
});

afterEach(() => {
  cleanup();
  clearAppDataCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('delivers the current summary immediately and shares equivalent reads', async () => {
  const held = deferred<ReturnType<typeof list>>();
  io.fetch.mockReturnValueOnce(held.promise);
  const prior = Promise.all([read(), read()]);
  await vi.waitFor(() => expect(io.fetch).toHaveBeenCalledTimes(1));
  clearAppDataCache();
  io.auth.currentUser = { uid: 'v' };
  const current = read(detail(['b']));
  await vi.waitFor(() => expect(io.fetch).toHaveBeenCalledTimes(3));
  expect(await current).toEqual(summary);
  expect(io.sdk).toHaveBeenCalledTimes(2);
  held.resolve(list(2));
  expect(await prior).toEqual([null, null]);
  expect(await read(detail(['b']))).toEqual(summary);
  expect(io.fetch).toHaveBeenCalledTimes(3);
});

function mount(children = ['a'], shared = '', strict = false) {
  const user = io.auth.currentUser!;
  const auth = { user, isParent: true, roles: ['parent'] } as unknown as AuthState;
  storeScheduleEventDetailHandoff(user.uid, 't', 'g', detail(children), shared);
  const frames: string[] = [];
  const tree = (
    <MemoryRouter initialEntries={['/schedule/t/g?section=availability&sharedGamePath=' + encodeURIComponent(shared)]}>
      <Profiler id="detail" onRender={() => frames.push(document.body.textContent || '')}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        </Routes>
      </Profiler>
    </MemoryRouter>
  );
  return { ...render(strict ? <StrictMode>{tree}</StrictMode> : tree), frames };
}

const button = (name: string) => screen.getAllByRole('button', { name })[0];
const seats = () => screen.getByText('Seats open').nextElementSibling?.textContent;

it.each(['remount', 'new user', 'household', 'shared path', 'strict'])(
  'commits current attention and initial panel totals on %s', async mode => {
    const old = deferred<ReturnType<typeof list>>();
    io.fetch.mockReturnValueOnce(old.promise);
    const prior = mount();
    await waitFor(() => expect(io.fetch).toHaveBeenCalledTimes(1));
    prior.unmount();
    if (mode === 'new user') io.auth.currentUser = { uid: 'v' };
    const { frames } = mount(mode === 'household' ? ['a', 'b'] : ['a'], mode === 'shared path' ? 'shared/g' : '', mode === 'strict');
    const attention = mode === 'household' ? '2 ride requests need attention.' : '1 ride request needs attention.';
    await screen.findByText(attention);
    const panel = deferred<ReturnType<typeof offers>>();
    io.sdk.mockReturnValue(panel.promise);
    fireEvent.click(screen.getByText('Check rideshare'));
    await screen.findByText('Loading rideshare offers');
    expect(seats()).toBe('7');
    await act(async () => old.resolve(list(2)));
    expect(seats()).toBe('7');
    expect(frames.some(frame => frame.includes('Seats open2'))).toBe(false);
    expect([...new Set(frames.flatMap(frame => frame.match(/\d+ ride requests? needs? attention\./g) || []))]).toEqual(
      [attention]
    );
    await act(async () => panel.resolve(offers(9)));
    await waitFor(() => expect(seats()).toBe('9'));
    fireEvent.click(button('Availability'));
    expect(screen.queryByText('Check rideshare')).toBeNull();
  }
);

it.each(['empty', 'failed', 'matching'])('keeps newer panel state through %s optional completion and requests once', async mode => {
  io.native = false;
  const held = deferred<ReturnType<typeof offers>>();
  const current = [{ ...offers()[0], requests: [{ id: 'req', childId: 'a', parentUserId: 'u' }] }];
  io.sdk.mockReturnValueOnce(held.promise).mockResolvedValue(current);
  mount(['a', 'b']);
  await waitFor(() => expect(io.sdk).toHaveBeenCalledTimes(1));
  fireEvent.click(button('Rideshare'));
  const choice = await screen.findByRole('combobox');
  fireEvent.change(choice, { target: { value: 'b' } });
  fireEvent.click(button('Offer Ride'));
  const note = screen.getByLabelText('Note');
  fireEvent.change(note, { target: { value: 'draft' } });
  await act(async () => {
    if (mode === 'failed') held.reject(new Error('denied'));
    else held.resolve(mode === 'empty' ? [] : current);
  });
  expect(choice).toHaveValue('b');
  expect(note).toHaveValue('draft');
  expect(seats()).toBe('7');
  const action = button('Request spot');
  fireEvent.click(action);
  fireEvent.click(action);
  await waitFor(() => expect(io.sdk).toHaveBeenCalledTimes(3));
  expect(io.request).toHaveBeenCalledTimes(1);
  expect(io.request).toHaveBeenCalledWith('t', 'g', 'ride', { childId: 'b', childName: 'Player b' });
  fireEvent.click(button('Availability'));
  await screen.findByText('1 ride request needs attention.');
});

const tick = () => vi.advanceTimersByTimeAsync(0);
const ridePrefix = 'event-details:t:g:ride-offers';
const user = () => io.auth.currentUser as AuthUser;

it.each(['clear', 'prefix', 'write', 'session'])('keeps a replacement shareable after %s', async mode => {
  vi.useFakeTimers();
  const first = deferred<ReturnType<typeof list>>();
  const second = deferred<ReturnType<typeof list>>();
  io.fetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const prior = read();
  await tick();
  if (mode === 'write') {
    await setParentScheduleRideOfferStatus(detail().events[0], { id: 'ride' } as Parameters<typeof setParentScheduleRideOfferStatus>[1], 'closed');
  } else if (mode === 'session') io.auth.currentUser = { uid: 'u' };
  else clearAppDataCache(mode === 'prefix' ? ridePrefix : '');
  const current = read();
  await tick();
  expect(io.fetch).toHaveBeenCalledTimes(2);
  if (mode === 'clear') first.reject(new Error('offline'));
  else first.resolve(list(2));
  expect(await prior).toBeNull();
  clearAppDataCache(ridePrefix + ':manager');
  const joined = read();
  await tick();
  expect(io.sdk).toHaveBeenCalledTimes(2);
  second.resolve(list());
  expect(await Promise.all([current, joined])).toEqual([summary, summary]);
  // An unrelated clear preserves delivery but not the generic cache commit.
  expect(await read()).toEqual(summary);
  expect(io.sdk).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(5001);
  expect(await read()).toEqual(summary);
  expect(io.sdk).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(25000);
  expect(await read()).toEqual(summary);
  expect(io.sdk).toHaveBeenCalledTimes(4);
});

it.each(['manager', 'driver', 'child'])('shares only equivalent nested %s reads', async mode => {
  vi.useFakeTimers();
  const nested = deferred<ReturnType<typeof ok>>();
  const manager = mode === 'manager';
  const all = mode !== 'child';
  const page = list(7, mode === 'driver' ? 'u' : 'driver');
  io.fetch.mockResolvedValueOnce(page).mockReturnValueOnce(nested.promise)
    .mockResolvedValueOnce(page);
  if (all) io.fetch.mockResolvedValueOnce(ok({ documents: [doc('one'), doc('two')] }));
  const prior = read(detail(['a'], manager));
  await tick();
  const current = read(detail(['b', 'a'], manager));
  const duplicate = read(detail(['a', 'b', 'a'], manager));
  await tick();
  expect(io.fetch).toHaveBeenCalledTimes(all ? 4 : 5);
  expect(await current).toEqual({ ...summary, pending: 2, requests: 2 });
  expect(await duplicate).toEqual(await current);
  nested.resolve(ok(all ? { documents: [doc('one')] } : doc('one')));
  expect(await prior).toEqual(summary);
  expect(io.fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/requests'))).toHaveLength(all ? 2 : 0);
});

it('separates manager, event and delimiter-bearing scopes; ordinary callers still share', async () => {
  io.sdk.mockResolvedValue(offers());
  const schedule = detail(['a,b']);
  await Promise.all([read(schedule), loadParentScheduleRideOffers(schedule.events[0], user())]);
  await read(detail(['a', 'b']));
  await read(detail(['a', 'b'], true));
  for (const [teamId, id] of [['t:g', 'x'], ['t', 'g:x']]) {
    Object.assign(schedule.events[0], { teamId, id });
    await read(schedule);
  }
  expect(io.sdk).toHaveBeenCalledTimes(5);
});

it.each(['headers', '401', 'page', 'retry headers'])('stops at retired %s', async mode => {
  vi.useFakeTimers();
  const token = deferred<string>();
  const response = deferred<ReturnType<typeof ok>>();
  if (mode === 'headers') io.token.mockReturnValueOnce(token.promise);
  else if (mode === 'retry headers') {
    io.token.mockResolvedValueOnce('initial').mockReturnValueOnce(token.promise);
    io.fetch.mockResolvedValueOnce(ok({}, 401));
  } else io.fetch.mockReturnValueOnce(response.promise);
  const prior = read();
  await tick();
  expect(io.token).toHaveBeenCalledTimes(mode === 'retry headers' ? 2 : 1);
  clearAppDataCache();
  token.resolve('ready');
  response.resolve(mode === '401' ? ok({}, 401) : ok({ nextPageToken: 'next', documents: [] }));
  expect(await prior).toBeNull();
  expect(io.fetch).toHaveBeenCalledTimes(mode === 'headers' ? 0 : 1);
  expect(io.token).toHaveBeenCalledTimes(mode === 'retry headers' ? 2 : 1);
  expect(await read()).toEqual(summary);
});

it.each(['SDK', 'REST'])('keeps the %s winner and retires the other branch at the hedge', async winner => {
  vi.useFakeTimers();
  const web = deferred<ReturnType<typeof offers>>();
  const rest = deferred<ReturnType<typeof list>>();
  io.sdk.mockReturnValueOnce(web.promise);
  io.fetch.mockReturnValueOnce(rest.promise);
  const result = read();
  await vi.advanceTimersByTimeAsync(749);
  expect(io.fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(io.fetch).toHaveBeenCalledTimes(1);
  if (winner === 'SDK') web.resolve(offers(4));
  else rest.resolve(list());
  expect(await result).toEqual(winner === 'REST' ? summary : { ...summary, requests: 0, pending: 0, seatsLeft: 4 });
  expect(io.sdk.mock.calls[0][2].assertCurrent).toThrow();
  rest.resolve(list(2));
  web.reject(new Error('late'));
  await tick();
  expect(io.fetch).toHaveBeenCalledTimes(winner === 'REST' ? 2 : 1);
  expect(await read()).toEqual(await result);
  expect(io.sdk).toHaveBeenCalledTimes(1);
});

it('distinguishes offline, empty, denied and missing exact reads without widening access', async () => {
  io.fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ok({ documents: [] }));
  expect(await read()).toBeNull();
  expect(await read()).toEqual({ ...summary, offerCount: 0, seatsLeft: 0, requests: 0, pending: 0 });
  io.fetch.mockResolvedValueOnce(list()).mockResolvedValueOnce(ok({}, 403)).mockResolvedValueOnce(ok({}, 404));
  expect(await read(detail(['a', 'b']))).toEqual({ ...summary, requests: 0, pending: 0 });
  expect(io.fetch.mock.calls.slice(-2).map(([url]) => new URL(url).pathname.split('/').pop())).toEqual(['u__a', 'u__b']);
});

it('accepts native-only ownership without changing requester options and refuses a different route user', async () => {
  io.auth.currentUser = null;
  io.nativeUid = 'u';
  const view = { userId: 'u', isCurrent: () => true };
  const result = await optional(detail(), view);
  expect(result.events[0].rideshareSummary?.seatsLeft).toBe(7);
  expect(io.sdk.mock.calls[0][2].requesterUserId).toBe('');
  io.nativeUid = 'v';
  expect(result.canApplyRide?.(result.events[0])).toBe(false);
  expect((await optional(detail(), view)).events[0].rideshareSummary).toBeNull();
  expect(io.sdk).toHaveBeenCalledTimes(1);
});

it.each(['staff', 'own', 'optional'])('preserves other details during %s hydration', async mode => {
  vi.useFakeTimers();
  const held = deferred<object>();
  const schedule = detail(['a'], mode === 'staff');
  io.rsvps.mockResolvedValue([{ id: 'r', userId: 'u', playerId: 'a', response: 'going' }]);
  io.sdk.mockResolvedValue(offers());
  if (mode === 'optional') io.claims.mockReturnValueOnce(held.promise);
  else io.notes.mockReturnValueOnce(held.promise);
  const result = mode === 'optional' ? optional(schedule) : hydrateParentScheduleDetails(schedule, user());
  await tick();
  expect(io.sdk).toHaveBeenCalledTimes(1);
  if (mode !== 'optional') expect(io.notes).toHaveBeenCalledTimes(1);
  clearAppDataCache(ridePrefix);
  held.resolve({ exists: () => false });
  const row = (await result).events[0];
  expect(row.rideshareSummary).toBeNull();
  expect(row.assignmentClaimsHydrated).toBe(true);
  if (mode !== 'optional') expect(row.myRsvpNoteHydrated).toBe(true);
});

it.each(['cold', 'warm'])('loads %s detail with a retryable unknown and then a real zero', async mode => {
  io.native = false;
  io.sdk.mockRejectedValue(new Error('denied'));
  if (mode === 'warm') {
    await loadCachedAppData(getParentScheduleSummaryCacheKey('u'), async () => detail(), { persist: false });
  }
  render(
    <MemoryRouter initialEntries={['/schedule/t/g?section=rideshare']}>
      <Routes>
        <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={{ user: user(), roles: ['coach'] } as AuthState} />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText('Retry rideshare');
  await waitFor(() => expect(io.sdk.mock.calls.some(([, , scope]) => scope.childIds.includes('staff-team-t'))).toBe(true));
  expect(seats()).toBe('—');
  io.sdk.mockResolvedValue([]);
  fireEvent.click(button('Retry rideshare'));
  await waitFor(() => expect(seats()).toBe('0'));
  expect(screen.queryByText('Retry rideshare')).toBeNull();
});

it('retires a timeout before the next page and preserves the retry', async () => {
  vi.useFakeTimers();
  const first = deferred<ReturnType<typeof ok>>();
  io.fetch.mockReturnValueOnce(first.promise);
  const prior = read();
  await vi.advanceTimersByTimeAsync(5001);
  expect(await prior).toBeNull();
  expect(await read()).toEqual(summary);
  first.resolve(ok({ documents: [], nextPageToken: 'more' }));
  await tick();
  expect(io.fetch).toHaveBeenCalledTimes(3);
});

it('checks ownership again for cache hits while claims settle', async () => {
  vi.useFakeTimers();
  expect(await read()).toEqual(summary);
  clearAppDataCache('event-details:t:g:assignment-claims');
  const claims = deferred<object>();
  io.claims.mockReturnValueOnce(claims.promise);
  const hit = read();
  await tick();
  clearAppDataCache(ridePrefix);
  claims.resolve({});
  expect(await hit).toBeNull();
  expect(io.sdk).toHaveBeenCalledTimes(1);
});

it('refuses a signed-out or mismatched detail owner and keeps assignments independent', async () => {
  const view = { userId: 'other', isCurrent: () => true };
  for (const session of [io.auth.currentUser, null]) {
    io.auth.currentUser = session;
    const result = await optional(detail(), view);
    expect(result.events[0]).toMatchObject({ rideshareSummary: null, assignmentClaimsHydrated: true });
  }
  expect(io.sdk).not.toHaveBeenCalled();
  expect(io.fetch).not.toHaveBeenCalled();
});

it('keeps independent generations through repeated refreshes and invalidation', async () => {
  vi.useFakeTimers();
  const jobs = Array.from({ length: 12 }, () => deferred<ReturnType<typeof offers>>());
  let active = 0;
  const loads = jobs.map((job, index) => {
    io.sdk.mockReturnValueOnce(job.promise);
    active = index;
    return optional(detail(), { userId: 'u', isCurrent: () => active === index });
  });
  expect(io.sdk).toHaveBeenCalledTimes(jobs.length);
  jobs.forEach((job, index) => job.resolve(offers(index + 1)));
  const results = await Promise.all(loads);
  const applicable = () => results.filter(result => result.canApplyRide?.(result.events[0]));
  expect(applicable()).toHaveLength(1);
  expect((await read())?.seatsLeft).toBe(jobs.length);
  clearAppDataCache(ridePrefix);
  expect(applicable()).toHaveLength(0);
});

it('keeps legacy states, confirmed counts and reopened totals on the SDK path', async () => {
  io.native = false;
  const full = { ...offers(2)[0], seatCountConfirmed: 2, requests: [{ status: 'confirmed' }, { status: 'waitlisted' }, {}] };
  const other = { ...offers(5)[0], id: 'other', seatCountConfirmed: 0, status: 'closed' };
  io.sdk.mockResolvedValueOnce([full, other]).mockResolvedValueOnce([full, { ...other, status: 'open' }]);
  const totals = { seatsLeft: 0, requests: 3, pending: 1, confirmed: 1, isFull: true, offerCount: 1 };
  expect(await read()).toEqual(totals);
  clearAppDataCache(ridePrefix);
  expect(await read()).toEqual({ ...totals, seatsLeft: 5, isFull: false, offerCount: 2 });
  expect(io.fetch).not.toHaveBeenCalled();
});
