import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { Timestamp } from 'firebase/firestore';
import { resolveGameScoringAccess as resolve } from './standardScoringRoster';

const { auth, db, functions, dispatch, forbidden } = vi.hoisted(() => {
  const app = { name: '[DEFAULT]' };
  return { auth: { app, currentUser: null as null | { uid: string } }, db: { app }, functions: { app },
    dispatch: vi.fn(), forbidden: vi.fn() };
});
vi.mock('./firebaseAuthRuntime', () => ({ auth, onAuthStateChanged: vi.fn() }));
vi.mock('@capacitor-firebase/authentication', () => ({ FirebaseAuthentication: { addListener: vi.fn(async () => ({})) } }));
vi.mock('@legacy/firebase.js?v=4433200', () => ({ auth, db, doc: forbidden }));
vi.mock('@legacy/db.js', () => new Proxy({}, { has: () => true, get: (_, key) => key === 'then' ? undefined : forbidden }));
vi.mock('@legacy/firebase.js', async () => new Proxy({
  db, functions, Timestamp: (await import('firebase/firestore')).Timestamp,
  doc: (_: unknown, path: string) => path,
  httpsCallable: (service: unknown, name: string) => (body: unknown) => {
    expect(service).toBe(functions);
    return dispatch(name, body);
  }
}, { has: () => true, get: (target, key) => key === 'then' ? undefined : Reflect.get(target, key) ?? forbidden }));
vi.mock('@legacy/vendor/firebase-firestore.js', () => ({ getDocFromServer: dispatch }));

const key = 'allplays-native-auth-session';
const args = { teamId: 't', gameId: 'g' };
const input = { uid: 'u', ...args, isCurrent: () => true };
const team = 'teams/t', game = team + '/games/g', context = 'getDelegatedTeamContext', roster = 'getGameScoringPlayers';
const row = { id: 'a', name: 'Same', number: '0' };
const items = [row, { ...row, id: ' b ', number: '' }, { ...row, id: '球'.repeat(500), name: 'Row'.repeat(300) }];
const bits = { scorekeeping: true, full: false, classicStatsManager: false };
const item = { id: 't', isDelegatedTeamContext: true, active: true, archived: false, status: null, delegatedAccess: bits };
const snap = (path: string, data: unknown) => ({
  id: path.split('/').pop(), ref: { firestore: db, path }, metadata: { fromCache: false, hasPendingWrites: false },
  exists: () => true, data: () => data
});
const replies = (manager = false): Record<string, unknown> => ({
  [game]: snap(game, { date: 0 }), [team]: snap(team, {}),
  [context]: { data: { item: { ...item, delegatedAccess: { ...bits, full: manager, classicStatsManager: manager } } } },
  [roster]: { data: JSON.parse(JSON.stringify({ items })) }
});
let results: Record<string, unknown>;
beforeEach(() => {
  auth.currentUser = { uid: 'u' };
  results = replies();
  dispatch.mockReset().mockImplementation(async name => results[name]);
  vi.stubGlobal('fetch', forbidden);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(forbidden);
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(forbidden);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.removeItem(key);
  expect(forbidden).not.toHaveBeenCalled();
});

it('rejects bad targets without dispatch', async () => {
  for (const field of ['uid', 'teamId', 'gameId']) {
    for (const id of ['', '.', '..', ' x', '__r__', 'a/b', 'x'.repeat(129), null, 1]) {
      expect(await resolve({ ...input, [field]: id })).toEqual({ kind: 'ineligible' });
    }
  }
  for (const gameId of ['shared_x', 'shared::x', 'sharedh_x', 'ics-x']) expect(await resolve({ ...input, gameId })).toEqual({ kind: 'ineligible' });
  expect(dispatch).not.toHaveBeenCalled();
});

it('retains both linked copies and dated materialized games', async () => {
  for (const [teamId, gameId] of [['t', 'g'], ['other', 'calendar_x']]) {
    const path = 'teams/' + teamId + '/games/' + gameId;
    for (const date of [0, new Date(), Timestamp.now(), '2099-01-01', '2024-02-29T23:59:00-06:00']) {
      const data = { teamId, gameId, date, source: 'calendar', calendarEventUid: 'z', sharedGameId: 'x', sharedScheduleId: 'y', status: 'live', trackingEngine: 'classic' };
      results[path] = snap(path, data);
      results[context] = { data: { item: { ...item, id: teamId } } };
      dispatch.mockClear();
      expect(await resolve({ ...input, teamId, gameId })).toMatchObject({ kind: 'limited', items, game: data });
      expect(dispatch.mock.calls).toEqual([[path], [context, { teamId, gameId }], [roster, { teamId, gameId }]]);
    }
  }
});

it('stops at unsupported game evidence', async () => {
  for (const patch of [
    ...[undefined, false, NaN, 9e15, new Date(NaN), '2026-02-30', '2025-01-01T24:00Z', '2025-01-01T13:00'].map(date => ({ date })),
    ...['isPublicProjection', 'isSharedGame', 'isSynthetic', 'isCalendarEvent', 'isPractice', 'isCancelled', 'cancelled',
      'isCanceled', 'canceled', 'badgeScoreControl', 'archived', 'isDeleted', 'deleted', 'inactive'].map(k => ({ [k]: true })),
    { type: 'practice' }, { sourceType: 'calendar' }, { sourceType: 'practice-session' }, { liveStatus: 'final' }, { status: 'completed' }, { active: false }, { deletedAt: 0 },
    { canceledAt: 0 }, { cancelledAt: 0 }, { sharedGamePath: 'shared' }, { _sharedGamePath: 'x' }, { isDbGame: false },
    { trackingEngine: 'diamond' }, { trackingEngine: '?' }, { diamondScorebookInstanceId: 'x' }
  ]) {
    results[game] = snap(game, { date: 0, ...patch });
    expect(await resolve(input)).toEqual({ kind: 'ineligible' });
  }
  expect(dispatch.mock.calls.every(([path]) => path === game)).toBe(true);
});

it.each([game, team])('requires authoritative exact %s', async path => {
  results = replies(true);
  for (const [kind, variants] of Object.entries({
    malformed: [{ id: 'bad' }, { ref: { firestore: db, path: 'x' } }, { ref: { path, firestore: {} } },
      ...['id', 'teamId', ...(path === game ? ['gameId'] : [])].map(k => snap(path, { date: 0, [k]: 'bad' }))],
    transport: [{ metadata: undefined }, { metadata: { fromCache: true, hasPendingWrites: false } },
      { metadata: { fromCache: false, hasPendingWrites: true } }],
    ineligible: [{ exists: () => false }, snap(path, { deletedAt: 0 }), snap(path, { status: ' Disabled ' })]
  })) for (const patch of variants) {
    results[path] = { ...snap(path, { date: 0 }), ...patch };
    expect(await resolve(input)).toEqual({ kind });
    expect(dispatch).toHaveBeenLastCalledWith(path);
  }
});

it('checks every grant pair without fallback', async () => {
  for (const full of [true, false]) for (const classicStatsManager of [true, false]) for (const scorekeeping of [true, false]) {
    results[context] = { data: { item: { ...item, delegatedAccess: { full, classicStatsManager, scorekeeping } } } };
    dispatch.mockClear();
    const manager = full && classicStatsManager;
    const result = await resolve(input);
    expect(result.kind).toBe(!scorekeeping ? 'denied' : manager ? 'full' : 'limited');
    if (manager || !scorekeeping) expect(result).not.toHaveProperty('items');
    expect(dispatch.mock.calls).toEqual([[game], [context, args], ...(!scorekeeping ? [] : manager ? [[team]] : [[roster, args]])]);
  }
});

it('rejects broken context and unavailable lifecycle', async () => {
  for (const data of [null, {}, { item: [] }, { item, partial: true }, { item: 1 }, { item: null },
    ...[{ id: 'x' }, { active: 1 }, { archived: null }, { status: 'x'.repeat(33) }, { isDelegatedTeamContext: false },
      { delegatedAccess: { permissions: ['scorekeeping'] } },
      ...Object.keys(bits).flatMap(k => [undefined, 1].map(v => ({ delegatedAccess: { ...bits, [k]: v } })))
    ].map(patch => ({ item: { ...item, ...patch } }))]) {
    results[context] = { data };
    expect(await resolve(input)).toEqual({ kind: 'malformed' });
  }
  for (const patch of [{ active: false }, { archived: true }, { status: ' Inactive ' }]) {
    results[context] = { data: { item: { ...item, ...patch } } };
    expect(await resolve(input)).toEqual({ kind: 'ineligible' });
  }
  expect(dispatch).not.toHaveBeenCalledWith(roster, args);
});

it('accepts only complete rows or genuine empty', async () => {
  for (const data of [{}, null, [], { items: [], partial: true }, { items: {} }, { items: Array(1) },
    ...[row, null, [], { id: 'b', name: 'x' }, ...['', '.', '..', '/', '__x__', '\ud800', '球'.repeat(501)].map(id => ({ ...row, id })),
      { ...row, id: 'b', number: 0 }, { ...row, id: 'b', name: ' ' }, { ...row, id: 'b', photo: '' }
    ].map(bad => ({ items: [row, bad] }))]) {
    results[roster] = { data };
    expect(await resolve(input)).toEqual({ kind: 'malformed' });
  }
  results[roster] = { data: { items: [] } };
  expect(await resolve(input)).toMatchObject({ kind: 'limited', items: [] });
});

it('maps SDK codes only, then retries afresh', async () => {
  for (const [code, kind] of Object.entries({ 'functions/permission-denied': 'denied', unauthenticated: 'auth',
    'not-found': 'ineligible', 'deadline-exceeded': 'timeout', unavailable: 'transport', unknown: 'transport' })) {
    dispatch.mockRejectedValueOnce(Object.assign(Error('Delegated team context response is invalid.'), { code }));
    expect(await resolve(input)).toEqual({ kind });
  }
  expect((await resolve(input)).kind).toBe('limited');
});

it('requires the published default SDK account on every service', async () => {
  for (const currentUser of [null, { uid: 'other' }]) {
    auth.currentUser = currentUser;
    expect(await resolve(input)).toEqual({ kind: 'auth' });
  }
  auth.currentUser = { uid: 'u' };
  for (const service of [db, functions]) {
    service.app = { ...auth.app };
    expect(await resolve(input)).toEqual({ kind: 'auth' });
    service.app = auth.app;
  }
  auth.app.name = 'staging';
  expect(await resolve(input)).toEqual({ kind: 'auth' });
  auth.app.name = '[DEFAULT]';
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
  expect(await resolve(input)).toEqual({ kind: 'auth' });
  expect(dispatch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
  localStorage.setItem(key, JSON.stringify({ uid: 'u', provider: 'native-plugin' }));
  const result = await resolve(input);
  if (result.kind !== 'limited') throw Error(result.kind);
  localStorage.removeItem(key);
  expect(result.assertCurrent).toThrow('stale');
});

it.each(['web', 'android', 'ios'])('retires held reads on %s', async platform => {
  vi.restoreAllMocks();
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(platform !== 'web');
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
  if (platform !== 'web') localStorage.setItem(key, JSON.stringify({ uid: 'u', provider: 'native-plugin' }));
  for (const stage of [game, context, roster, team]) for (const change of ['logout', 'switch', 'same', 'scope', 'retry'])
    for (const reject of [true, false]) for (const late of [true, false]) {
      results = replies(stage === team);
      auth.currentUser = { uid: 'u' };
      let current = true;
      let release: (() => void) | undefined, started!: () => void;
      const held = new Promise<void>(done => { started = done; });
      dispatch.mockImplementation(async name => {
        if (name !== stage || release) return results[name];
        started();
        return new Promise((done, fail) => { release = () => reject ? fail({ code: 'permission-denied' }) : done(results[name]); });
      });
      const a = resolve({ ...input, isCurrent: () => current });
      await held;
      if (change === 'retry' || change === 'scope') current = false;
      else auth.currentUser = change === 'logout' ? null : { uid: change === 'switch' ? 'other' : 'u' };
      const finish = async () => {
        const calls = dispatch.mock.calls.length;
        release!();
        expect(await a).toEqual({ kind: 'stale' });
        expect(dispatch).toHaveBeenCalledTimes(calls);
      };
      if (!late) await finish();
      if (change === 'logout' || change === 'switch') auth.currentUser = { uid: 'u' };
      expect((await resolve(input)).kind).toBe(stage === team ? 'full' : 'limited');
      if (late) await finish();
    }
});

it('retires timed-out continuations but not a successful guard', async () => {
  vi.useFakeTimers();
  for (const suspended of [true, false]) {
    let release!: () => void;
    dispatch.mockImplementationOnce(() => new Promise(done => { release = () => done(results[game]); }));
    const a = resolve(input);
    if (suspended) vi.setSystemTime(Date.now() + 16000);
    else await vi.advanceTimersByTimeAsync(15001);
    release();
    expect(await a).toEqual({ kind: 'timeout' });
    expect(dispatch).toHaveBeenLastCalledWith(game);
  }
  let current = true;
  const b = await resolve({ ...input, isCurrent: () => current });
  if (b.kind !== 'limited') throw Error(b.kind);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(20000);
  b.assertCurrent();
  current = false;
  expect(b.assertCurrent).toThrow('stale');
});
