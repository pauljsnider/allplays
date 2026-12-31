import * as appCheck from './adapters/legacyFirebaseAppCheck';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import * as runtime from './nativeRuntime';
import { initializeApp, deleteApp } from 'firebase/app';
import { Timestamp, GeoPoint, Bytes, doc, getFirestore } from 'firebase/firestore';
import { capturePacketSession, packetToken } from './authService';
import { readCheckedPractice as checked, readPacketFeed, readPacketInventory as inventory, runPacketOperation as run, sdkPackets as sdk, nativePackets as rest } from './parentPacketTransport';

import { calendar, single, series, first, second, chicago, override } from '../../../../tests/fixtures/packet-calendar.js';
import { fetchAndParseCalendar as display, getCalendarEventTrackingId } from './adapters/legacyScheduleHelpers';
import * as parser from '@legacy/packet-calendar.js';
import { DEFAULT_CALENDAR_FETCH_FUNCTION_URL as endpoint } from '@legacy/utils.js';

const { auth, primaryDb, read, save, check, token } = vi.hoisted(() => {
  const auth = { currentUser: null as unknown, app: { options: { projectId: 'demo-allplays' } } };
  return { auth, primaryDb: { app: auth.app }, read: vi.fn(), save: vi.fn(), check: vi.fn(), token: vi.fn() };
});
const { raw, ref } = vi.hoisted(() => ({ raw: vi.fn(), ref: vi.fn() }));
vi.mock('@legacy/vendor/firebase-app.js', async load => ({ ...await load<object>(), getApp: () => auth.app }));
vi.mock('./firebaseAuthRuntime', () => ({ auth, onAuthStateChanged: vi.fn() }));
vi.mock('./adapters/legacyFirebaseAppCheck', async load => ({ ...await load<object>(), getPrimaryAppCheckHeaders: check }));
const plugin = vi.hoisted(() => ({ addListener: vi.fn(), getCurrentUser: vi.fn(), getIdToken: vi.fn() }));
vi.mock('@capacitor-firebase/authentication', () => ({ FirebaseAuthentication: plugin }));
vi.mock('./adapters/legacyScheduleDb', async () => ({
  db: primaryDb, Timestamp: (await import('firebase/firestore')).Timestamp, doc: ref, collection: ref, collectionGroup: ref,
  where: (...args: unknown[]) => args, query: (...args: unknown[]) => args, getDoc: raw, getDocs: raw,
  ...await import('@legacy/parent-packet-completion.js'), upsertPracticePacketCompletion: save
}));
vi.mock('@legacy/firebase.js?v=4433200', () => ({ auth, db: {}, doc: (_: unknown, ...parts: string[]) => parts.join('/') }));
vi.mock('@legacy/vendor/firebase-firestore.js', () => ({ getDocFromServer: read, getFirestore: () => primaryDb }));
const uid = 'u?%', target = { teamId: 't%', sessionId: 's?', childId: '球' };
const input = { parentUserId: uid, childId: target.childId };
const id = uid + '__球', path = 'teams/t%/practiceSessions/s?/packetCompletions/' + id;
const base = 'projects/demo-allplays/databases/(default)/documents/', name = base + path;
const url = 'https://firestore.googleapis.com/v1/' + base + path.split('/').map(encodeURIComponent).join('/');
const str = (stringValue: string) => ({ stringValue });
const fields = { parentUserId: str(uid), childId: str('球'), status: str('completed'), id: str('old') };
const document = { name, fields };
const reply = (data: unknown = document, status = 200) => new Response(JSON.stringify(data), { status });
const missing = (resource: string) => reply({ error: { code: 404, status: 'NOT_FOUND', message: 'Document (' + resource + ') not found.' } }, 404);
const snapshot = (id: string, data?: unknown) => ({
  id, exists: () => !!data, data: () => data, metadata: { fromCache: false, hasPendingWrites: false }
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const request = vi.fn();
const replace = () => (auth.currentUser = { uid, getIdToken: token });
const capture = () => capturePacketSession(uid);
beforeEach(() => {
  vi.resetAllMocks();
  ref.mockImplementation((_, ...parts) => parts.join('/'));
  replace();
  token.mockResolvedValue('test');
  check.mockImplementation(async h => h);
  vi.stubGlobal('fetch', request);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('targets server profiles and exact completions, including explicit absence and stored id conflicts', async () => {
  const s = capture();
  read.mockResolvedValueOnce(snapshot(uid, {})).mockResolvedValueOnce(snapshot(uid))
    .mockResolvedValueOnce(snapshot(id, { ...input, status: 'completed', id: 'old' })).mockResolvedValueOnce(snapshot(id));
  const profile = base + 'users/' + uid;
  request.mockResolvedValueOnce(reply({ name: profile, fields: {} })).mockResolvedValueOnce(missing(profile))
    .mockResolvedValueOnce(reply()).mockResolvedValueOnce(missing(name));
  for (const api of [sdk, rest]) {
    expect(await api.profile(s)).toEqual({});
    expect(await api.profile(s)).toBeNull();
    expect(await api.read(s, target)).toMatchObject({ ...input, id });
    expect(await api.read(s, target)).toBeNull();
  }
  expect(read.mock.calls.flat()).toEqual(['users/' + uid, 'users/' + uid, path, path]);
  const profileUrl = 'https://firestore.googleapis.com/v1/' + base + 'users/u%3F%25';
  expect(request.mock.calls.map(([u]) => u)).toEqual([profileUrl, profileUrl, url, url]);
});

it.each([undefined, '', ' ', ' /', 'x ', 'x/y', '.', '..'])('rejects raw invalid ids %s before IO', async bad => {
  expect(() => capturePacketSession(bad!)).toThrow();
  for (const api of [sdk, rest]) {
    for (const key of Object.keys(target)) await expect(api.read(capture(), { ...target, [key]: bad })).rejects.toThrow();
    for (const key of Object.keys(input)) await expect(api.write(capture(), target, { ...input, [key]: 'other' })).rejects.toThrow();
  }
  for (const fn of [token, read, request, save]) expect(fn).not.toHaveBeenCalled();
});

it('rejects malformed, denied, unconfirmed and mismatched responses', async () => {
  for (const key of ['fromCache', 'hasPendingWrites']) {
    const snap = snapshot(id);
    read.mockResolvedValueOnce({ ...snap, metadata: { ...snap.metadata, [key]: true } });
    await expect(sdk.read(capture(), target)).rejects.toThrow();
  }
  const wrong = [{ parentUserId: str('v') }, { childId: str('c') }, { status: undefined }, { status: str('pending') },
    { status: { ...str('completed'), integerValue: '1' } }];
  const invalid = [
    missing(name + 'x'), reply({}, 404), reply({}, 403), new Response('{'),
    ...[null, [], { name }, { name, fields: [] }, { ...document, error: {} }].map(value => reply(value)),
    ...['demo-allplays', '(default)', 't%'].map(part => reply({ ...document, name: name.replace(part, 'wrong') })),
    ...wrong.map(change => reply({ name, fields: { ...fields, ...change } }))
  ];
  for (const bad of invalid) {
    request.mockResolvedValueOnce(bad.clone()).mockResolvedValueOnce(bad);
    await expect(rest.read(capture(), target)).rejects.toThrow();
    await expect(rest.write(capture(), target, input)).rejects.toThrow();
  }
  for (const incomplete of [reply(), missing(name)]) {
    request.mockResolvedValueOnce(incomplete);
    await expect(rest.write(capture(), target, input)).rejects.toThrow();
  }
});

it.each(['', '球'.repeat(300)])('snapshots merge input and retries an identical mask only once', async label => {
  const data = { ...input, parentName: label, childName: label }, dest = { ...target };
  request.mockResolvedValueOnce(reply({}, 401)).mockImplementationOnce(async (_, init) => reply({ name, ...JSON.parse(init.body) }));
  const pending = [sdk.write(capture(), dest, data), rest.write(capture(), dest, data)];
  data.childName = dest.childId = 'other';
  await Promise.all(pending);
  expect(save).toHaveBeenCalledWith('t%', 's?', { ...input, parentName: label || 'Parent', childName: label || null });
  const [[first, init], [second, retry]] = request.mock.calls;
  expect(first.split('?')[0]).toBe(url);
  expect([second, retry.body]).toEqual([first, init.body]);
  const body = JSON.parse(init.body).fields;
  expect(body).toStrictEqual({
    parentUserId: str(uid), childId: str('球'), status: str('completed'),
    parentName: str(label || 'Parent'), childName: label ? str(label) : { nullValue: 'NULL_VALUE' },
    completedAt: { timestampValue: expect.any(String) }, updatedAt: { timestampValue: expect.any(String) }
  });
  expect(new URL(first).searchParams.getAll('updateMask.fieldPaths').sort()).toEqual(Object.keys(body).sort());
  expect(token.mock.calls).toEqual([[true], [true]]);
  request.mockImplementation(async () => reply({}, 401));
  await expect(rest.write(capture(), target, input)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(4);
});

it.each([
  ['childName', { bytesValue: 'AA==' }],
  ['childName', { referenceValue: name }],
  ['childName', { geoPointValue: { latitude: 0, longitude: 0 } }],
  ['completedAt', { timestampValue: '0' }],
  ['updatedAt', { timestampValue: '0' }],
  ['updatedAt', { timestampValue: '2026-02-29T00:00:00Z' }]
] as const)('requires a confirmed typed PATCH echo for %s (%j)', async (field, value) => {
  request.mockImplementationOnce(async (_, init) => reply({
    name, fields: { ...JSON.parse(init.body).fields, [field]: value }
  }));
  await expect(rest.write(capture(), target, input)).rejects.toThrow('Unconfirmed packet write');
  expect(request).toHaveBeenCalledTimes(1);
});

it('accepts a confirmed PATCH with JSON null and nanosecond precision', async () => {
  request.mockImplementationOnce(async (_, init) => reply({
    name, fields: {
      ...JSON.parse(init.body).fields, childName: { nullValue: null },
      completedAt: { timestampValue: '2024-02-29T00:00:00.123456789Z' },
      updatedAt: { timestampValue: '2024-02-29T00:00:00Z' }
    }
  }));
  await expect(rest.write(capture(), target, input)).resolves.toBeUndefined();
});

it.each(['token', 'check', 'request', 'body', 'retry', 'read', 'save'] as const)('fences late %s settlement beside fresh work', async stage => {
  for (const fail of [false, true]) {
    const s = capture(), gate = deferred<void>();
    const delayed = vi.fn(async () => {
      await gate.promise;
      if (fail) throw Error('old');
      return reply({}, 401);
    });
    request.mockReset();
    if (stage === 'body') request.mockResolvedValueOnce({ ok: true, status: 200, json: delayed });
    else if (stage === 'retry') {
      request.mockResolvedValueOnce(reply({}, 401));
      token.mockResolvedValueOnce('test').mockImplementationOnce(delayed);
    } else ({ token, check, request, read, save })[stage].mockImplementationOnce(delayed);
    const pending = stage === 'read' ? sdk.read(s, target) : stage === 'save' ? sdk.write(s, target, input) : rest.read(s, target);
    await vi.waitFor(() => expect(delayed).toHaveBeenCalled());
    auth.currentUser = fail ? { uid: 'other' } : null;
    expect(() => capture()).toThrow();
    replace();
    request.mockResolvedValueOnce(reply());
    expect(await rest.read(capture(), target)).toMatchObject({ id });
    const calls = request.mock.calls.length;
    gate.resolve();
    await expect(pending).rejects.toThrow(/session/i);
    expect(request).toHaveBeenCalledTimes(calls);
  }
});

it('never dispatches after a preparation timeout or replays a lost acknowledgment', async () => {
  vi.useFakeTimers();
  const gate = deferred<string>();
  token.mockReturnValueOnce(gate.promise);
  const failed = expect(rest.write(capture(), target, input)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(60000);
  await failed;
  gate.resolve('late');
  await vi.advanceTimersByTimeAsync(1);
  expect(request).not.toHaveBeenCalled();
  const stored = { ...fields, legacy: str('keep') };
  request.mockImplementationOnce(async (_, init) => {
    Object.assign(stored, JSON.parse(init.body).fields);
    throw Error('lost');
  }).mockImplementationOnce(async () => reply({ name, fields: stored }));
  await expect(rest.write(capture(), target, input)).rejects.toThrow('lost');
  expect(await rest.read(capture(), target)).toMatchObject({ id, legacy: 'keep', parentName: 'Parent' });
  expect(request.mock.calls.map(([, init]) => init.method)).toEqual(['PATCH', 'GET']);
});

const unavailable = 'Practice packet unavailable.';
const caller = (ms = 30000, controller = new AbortController()) => ({
  deadline: Date.now() + ms, signal: controller.signal, check: vi.fn()
});

it('checks admission and permanently retires even when work catches a failed check', async () => {
  vi.useFakeTimers();
  const controller = new AbortController(), work = vi.fn(), s = capture();
  controller.abort();
  for (const c of [caller(0), caller(NaN), caller(Infinity), caller(10, controller),
    { ...caller(), check: () => { throw Error('private'); } }]) {
    await expect(run(s, c, work)).rejects.toThrow(unavailable);
  }
  for (const fail of ['abort', 'clock', 'session']) {
    const ctl = new AbortController(), c = caller(10, ctl);
    await expect(run(s, c, async op => {
      c.check.mockImplementationOnce(() => fail === 'abort' ? ctl.abort() : fail === 'clock' ? vi.setSystemTime(c.deadline) : undefined);
      if (fail === 'session') await packetToken({ ...s }, false, op.check, op).catch(() => null);
      await op.step(work).catch(() => null);
      return 'partial';
    })).rejects.toThrow(unavailable);
  }
  expect(work).not.toHaveBeenCalled();
  expect(token).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([987, 15000])('bounds queued and retried steps to %i ms including cleanup', async ms => {
  vi.useFakeTimers();
  const c = caller(ms === 987 ? ms : 30000), end = Date.now() + ms, queue = deferred<void>();
  const start = vi.fn(() => new Promise<never>(() => {})), abort = vi.fn();
  const remove = vi.spyOn(c.signal, 'removeEventListener');
  const result = run(capture(), c, async op => {
    op.signal.addEventListener('abort', abort);
    await queue.promise;
    const error = Error('retry');
    await expect(op.step(() => Promise.reject(error))).rejects.toBe(error);
    expect(op.deadline).toBe(end);
    return op.step(start);
  });
  const rejected = expect(result).rejects.toThrow(unavailable);
  await vi.advanceTimersByTimeAsync(751);
  expect(start).not.toHaveBeenCalled();
  queue.resolve();
  await vi.advanceTimersByTimeAsync(ms - 752);
  expect(start).toHaveBeenCalledTimes(1);
  expect(abort).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
  expect(abort).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([false, true])('keeps ordinary packet work independent of retired SDK work (reject: %s)', async reject => {
  vi.useFakeTimers();
  const s = capture(), held = deferred<string>(), ctl = new AbortController();
  token.mockReturnValueOnce(held.promise);
  const old = run(s, caller(5000, ctl), op => packetToken(s, true, op.check, op));
  ctl.abort();
  await expect(old).rejects.toThrow(unavailable);
  read.mockResolvedValue(snapshot(uid, {}));
  expect(await sdk.profile(s)).toEqual({});
  expect(await run(s, caller(), op => packetToken(s, false, op.check, op))).toBe('test');
  if (reject) held.reject(); else held.resolve('old');
  await vi.advanceTimersByTimeAsync(0);
  expect(token.mock.calls).toEqual([[true], [false]]);
  token.mockResolvedValueOnce(' ');
  await expect(run(s, caller(), op => packetToken(s, true, op.check, op))).rejects.toThrow(unavailable);
  expect(vi.getTimerCount()).toBe(0);
});

const teamId = '球%2F?', root = 'teams/' + teamId, children = ['z?', 'a%'];
const scope = { teamId, childIds: children };
const starts = [root, ...children.map(c => root + '/players/' + c), root + '/games', root + '/practiceSessions',
  ...['homeTeamId', 'awayTeamId'].map(k => ['sharedGames', [k, '==', teamId]])];
const date = new Timestamp(-1, 123456789), dual = { date, homeTeamId: teamId, awayTeamId: teamId };
const shared = 'organizations/o/sharedGames/s';
const physical = (path: string, data: unknown = {}) => ({ ...snapshot(path.split('/').pop()!, data), ref: { path } });
const list = (...docs: unknown[]) => ({ docs, empty: !docs.length, size: docs.length, metadata: snapshot('').metadata });
const source = () => [physical(root), ...children.map(c => physical(root + '/players/' + c)),
  list(physical(root + '/games/g', { date })), list(physical(root + '/practiceSessions/p', { date })),
  list(physical(shared, dual)), list(physical(shared, dual))];
function provide(rows: unknown[] = source()) {
  raw.mockReset().mockImplementation(async () => {
    const row = rows[raw.mock.calls.length - 1];
    if (row instanceof Error) throw row;
    return row;
  });
}
const attempt = () => inventory(capture(), caller(), 'sdk', scope);
const dispatched = () => raw.mock.calls.map(([ref]) => ref);

it('copies literal scope before callbacks, retaining physical order, clears, dual membership and precise SDK values', async () => {
  const app = initializeApp({ projectId: 'demo-allplays' }, 'packet-values');
  const nested = [new Timestamp(-1, 123456788), new GeoPoint(0, 1), Bytes.fromBase64String('AA=='), doc(getFirestore(app), root), 1.25];
  const last = {
    date, id: 's', eventId: null, homePacketGenerated: false, homePacketContent: { blocks: [{ nested }] },
    sharedScheduleId: null, sharedScheduleSourceTeamId: null, sharedScheduleOpponentTeamId: null, sharedScheduleOpponentGameId: null
  };
  const first = { date, eventId: ' raw ', active: false, sharedGameId: 'other', sharedGamePath: shared, homePacketContent: null };
  const other = physical('tournaments/t/sharedGames/s', { ...dual, teamId: 'external' });
  const rows = source();
  rows[3] = list(physical(root + '/games/z', first), physical(root + '/games/a', { date }));
  rows[4] = list(physical(root + '/practiceSessions/s', last));
  rows[5] = list(other, physical(shared, dual));
  rows[6] = list(physical(shared, dual), other);
  provide(rows);
  const gate = deferred<unknown>(), c = caller(), params = { teamId, childIds: [...children] };
  c.check.mockImplementationOnce(() => { params.teamId = 'changed'; params.childIds.reverse(); });
  raw.mockReturnValueOnce(gate.promise);
  const pending = inventory(capture(), c, 'sdk', params);
  params.childIds.length = 0;
  gate.resolve(rows[0]);
  const batch = await pending;
  expect(dispatched()).toEqual(starts);
  expect(batch.team).toStrictEqual({ id: teamId, path: root, data: {} });
  expect(batch.players.map(r => r.id)).toEqual(children);
  expect(batch.games.map(r => r.data)).toStrictEqual([first, { date }]);
  expect(batch.sessions[0].data).toStrictEqual(last);
  expect(batch.home.map(r => r.path)).toEqual([other.ref.path, shared]);
  expect(batch.away).toEqual([...batch.home].reverse());
  await deleteApp(app);
});

it('refuses invalid admission, copy and reference failures without starting', async () => {
  const s = capture();
  for (const childIds of [[], [...children, children[0]], Array(2), ['..'], [' a'], [3], 'a', Array.from({ length: 8000 }, (_, i) => String(i))])
    await expect(inventory(s, caller(), 'sdk', { teamId, childIds: childIds as string[] })).rejects.toThrow(unavailable);
  for (const bad of [{ ...scope, teamId: 'a/b' }, { ...scope, get teamId(): string { throw Error('private'); } }])
    await expect(inventory(s, caller(), 'sdk', bad)).rejects.toThrow(unavailable);
  for (const route of ['other', 'REST', null, {}]) await expect(inventory(s, caller(), route as 'sdk', scope)).rejects.toThrow(unavailable);

  ref.mockImplementationOnce(() => { throw Error('unavailable'); });
  await expect(attempt()).rejects.toThrow(unavailable);
  ref.mockImplementationOnce(() => { replace(); return root; });
  await expect(attempt()).rejects.toThrow(unavailable);
  expect(raw).not.toHaveBeenCalled();
});

it('requires an SDK user even with an otherwise valid native handle', async () => {
  const s = { ...capture(), sdk: null, provider: 'native-plugin' as const };
  auth.currentUser = null;
  const native = vi.spyOn(runtime, 'isNativeRuntime').mockReturnValue(true);
  const key = 'allplays-native-auth-session';
  localStorage.setItem(key, JSON.stringify({ uid, provider: s.provider }));
  try {
    await expect(run(s, caller(), async () => true)).resolves.toBe(true);
    await expect(inventory(s, caller(), 'sdk', scope)).rejects.toThrow(unavailable);
    expect(raw).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem(key);
    native.mockRestore();
  }
});

async function refused(index: number, value: unknown) {
  const rows: unknown[] = source();
  rows[index] = value;
  provide(rows);
  await expect(attempt()).rejects.toThrow(unavailable);
  expect(dispatched()).toEqual(starts.slice(0, index + 1));
}
it('rejects inconsistent or unconfirmed evidence at every level, then restarts from the team', async () => {
  const doc = physical(shared, dual);
  await refused(2, { ...source()[2], metadata: undefined });
  await refused(6, list({ ...doc, metadata: undefined }));
  for (const i of starts.keys()) {
    await refused(i, undefined);
    if (i < 3) await refused(i, { ...source()[i], exists: () => false });
  }
  for (const key of ['fromCache', 'hasPendingWrites']) for (const value of [true, undefined]) {
    const metadata = { ...doc.metadata, [key]: value };
    await refused(2, { ...source()[2], metadata });
    await refused(3, { ...source()[3], metadata });
    await refused(6, list({ ...doc, metadata }));
  }
  for (const bad of [{ size: 2 }, { empty: true }, { docs: Array(1) }, { docs: null }, { metadata: undefined }])
    await refused(6, { ...list(doc), ...bad });
  await refused(1, source()[2]);
  await refused(0, physical(root, { teamId: 'wrong' }));
  await refused(3, list(physical(root + '/games/nested/g', { date })));
  await refused(4, list(physical(root + '/practiceSessions/s', { eventId: null })));
  for (const path of ['a/sharedGames/s', 'a//sharedGames/s', 'a/b/games/s']) await refused(6, list(physical(path, dual)));
  for (const bad of [list(doc, doc), list({ ...doc, id: 'other' }), list(physical(shared, [])), list(physical(shared, { date, homeTeamId: teamId }))])
    await refused(6, bad);
  provide();
  expect((await attempt()).away).toHaveLength(1);
  expect(dispatched()).toEqual(starts);
});

it('rejects malformed populated fields and unsafe nested values even in the last source', async () => {
  const bad = (fields: object) => refused(6, list(physical(shared, { ...dual, ...fields })));
  for (const key of ['active', 'archived', 'hasCalendarSources', 'homePacketGenerated', 'isSharedGame', 'type', 'status', 'calendarEventUid',
    'uid', 'sharedGameId', 'sharedGamePath', '_sharedGamePath', 'sharedScheduleId', 'sharedScheduleSourceTeamId',
    'sharedScheduleOpponentTeamId', 'sharedScheduleOpponentGameId']) await bad({ [key]: ' ' });
  for (const id of [null, '', 1, 'other']) await bad({ id });
  for (const eventId of ['', ' ', 0, false]) await bad({ eventId });
  for (const calendarUrls of [null, [' '], [4]]) await bad({ calendarUrls });
  for (const homePacketContent of [[], {}, { blocks: null }]) await bad({ homePacketContent });
  for (const date of [null, new Date(), '2026-02-29', { seconds: 1, nanoseconds: 0 }]) await bad({ date });
  const invalidTimes = [{ seconds: 253402300800 }, { seconds: -62135596801 }, { seconds: 1.2 },
    { nanoseconds: -1 }, { nanoseconds: 1e9 }, { nanoseconds: 0.5 }];
  for (const fields of invalidTimes) await bad({ nested: [Object.assign(new Timestamp(0, 0), fields)] });
  for (const value of [NaN, Infinity, 2 ** 53]) await bad({ nested: [{ value }] });
});

it('counts every membership, including required rows, and proves remaining emptiness at the limit', async () => {
  const sized = (n: number) => list(...Array.from({ length: n }, (_, i) => physical('a/' + i + '/sharedGames/s', dual)));
  const direct = (key: string) => list(...Array.from({ length: 2000 }, (_, i) => physical(root + '/' + key + '/' + i, { date })));
  const prefix = [...source().slice(0, 3), direct('games'), direct('practiceSessions')];
  for (const [home, away] of [[2000, 1997], [1997, 2000], [0, 0]]) {
    provide([...prefix, sized(home), sized(away)]);
    expect((await attempt()).away).toHaveLength(away);
  }
  await refused(5, sized(2001));
  provide([...prefix, sized(2000), sized(1998)]);
  await expect(attempt()).rejects.toThrow(unavailable);
  const ids = Array.from({ length: 7999 }, (_, i) => String(i));
  const full = [physical(root), ...ids.map(i => physical(root + '/players/' + i))];
  for (const tail of [[list(), list(), list(), list()], [list(), list(), sized(1)], [list(), Error('offline')]]) {
    provide([...full, ...tail]);
    const result = inventory(capture(), caller(), 'sdk', { teamId, childIds: ids });
    if (tail.length === 4) expect((await result).players).toHaveLength(7999);
    else await expect(result).rejects.toThrow(unavailable);
    expect(raw).toHaveBeenCalledTimes(8000 + tail.length);
  }
}, 15000);

it.each([...starts.keys()])('guards held SDK read %i without a hedge or stale continuation', async index => {
  vi.useFakeTimers();
  const logs = (['log', 'warn', 'error'] as const).map(key => vi.spyOn(console, key));
  for (const outcome of ['success', 'permission-denied', 'unavailable', 'abort', 'check', 'cutoff', 'ceiling', 'logout', 'same', 'other']) {
    const ctl = new AbortController(), c = caller(outcome === 'cutoff' ? 900 : 30000, ctl);
    const remove = vi.spyOn(c.signal, 'removeEventListener'), settled = vi.fn(), gate = deferred<unknown>();
    const rows = source(), held: unknown[] = [...rows];
    const consumed = vi.fn();
    const stale = index < 3 ? { ...rows[index], data: consumed } : { ...rows[index], get docs() { return consumed(); } };
    held[index] = gate.promise;
    provide(held);
    const pending = inventory(capture(), c, 'sdk', scope).finally(settled);
    const result = outcome === 'success' ? expect(pending).resolves.toHaveProperty('away') : expect(pending).rejects.toThrow(unavailable);
    await vi.advanceTimersByTimeAsync(751);
    expect(dispatched()).toEqual(starts.slice(0, index + 1));
    expect(settled).not.toHaveBeenCalled();
    if (outcome === 'success') gate.resolve(rows[index]);
    if (['permission-denied', 'unavailable'].includes(outcome)) gate.reject(Object.assign(Error('unavailable retry'), { code: outcome }));
    if (outcome === 'abort') ctl.abort();
    if (outcome === 'check') c.check.mockImplementation(() => { throw Error('private'); });
    if (outcome === 'logout') auth.currentUser = null;
    if (outcome === 'same') { replace(); gate.resolve(stale); }
    if (outcome === 'other') auth.currentUser = { uid: 'other' };
    await vi.advanceTimersByTimeAsync(outcome === 'ceiling' ? 14249 : 149);
    await result;
    expect(remove).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(dispatched()).toEqual(outcome === 'success' ? starts : starts.slice(0, index + 1));
    replace();
    provide();
    const fresh = attempt();
    // Both orders of late success and rejection relative to the fresh batch.
    if (index % 2) await fresh;
    if (index % 4 < 2) gate.reject(Error('late')); else gate.resolve(stale);
    expect((await fresh).team.path).toBe(root);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatched()).toEqual(starts);
    expect(consumed).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(1);
  }
  for (const fn of [...logs, request, check, token, read, save]) expect(fn).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

it.each([true, false])('preserves ordinary SDK and native traffic alongside late inventory (reject: %s)', async reject => {
  const s = capture(), ctl = new AbortController(), held = deferred<unknown>(), release = deferred<void>();
  raw.mockReturnValueOnce(held.promise);
  const old = inventory(s, caller(30000, ctl), 'sdk', scope);
  const entered = deferred<void>(), pending = deferred<Response>();
  request.mockImplementationOnce(() => { entered.resolve(); return pending.promise; });
  const oldRest = remote(caller(30000, ctl));
  await entered.promise;
  expect(request.mock.calls[0][0]).toBe(teamUrl);
  request.mockClear();
  const status = { ...input, status: 'completed' };
  read.mockImplementation(async p => { await release.promise; return p === path ? snapshot(id, status) : snapshot(uid, {}); });
  save.mockReturnValue(release.promise);
  request.mockImplementation(async (u, init) => {
    await release.promise;
    return init.body ? reply({ name, ...JSON.parse(init.body) }) : u === url ? reply() : reply({ name: base + 'users/' + uid, fields: {} });
  });
  const ordinary = [sdk, rest].map(api => Promise.all([api.profile(s), api.read(s, target), api.write(s, target, input)]));
  ctl.abort();
  await expect(old).rejects.toThrow(unavailable);
  await expect(oldRest).rejects.toThrow(unavailable);
  if (reject) pending.reject(Error('late'));
  provide();
  if (reject) held.reject(Error('late'));
  await attempt();
  if (!reject) held.resolve(source()[0]);
  if (!reject) pending.resolve(response(teamUrl, required[0]));
  release.resolve();
  for (const result of ordinary) expect(await result).toEqual([{}, { ...status, id }, undefined]);
  expect(read.mock.calls.flat()).toEqual(['users/' + uid, path]);
  expect(save.mock.calls).toEqual([[target.teamId, target.sessionId, { ...input, parentName: 'Parent', childName: null }]]);
  expect(request.mock.calls.map(([u, i]) => [u.split('?')[0], i.method])).toEqual([
    ['https://firestore.googleapis.com/v1/' + base + 'users/u%3F%25', 'GET'], [url, 'GET'], [url, 'PATCH']]);
  expect(dispatched()).toEqual(starts);
  await rest.write(s, target, input);
  for (const [, init] of request.mock.calls.slice(2)) expect(JSON.parse(init.body).fields).toMatchObject({
    parentUserId: str(uid), childId: str(target.childId), status: str('completed')
  });
});

const api = 'https://firestore.googleapis.com/v1/' + base, readTime = '1969-12-31T23:59:59.123456789Z';
const stamp = { timestampValue: readTime }, both = { date: stamp, homeTeamId: str(teamId), awayTeamId: str(teamId) };
const wire = (path: string, fields: object = {}) => ({ name: base + path, fields });
const required = [wire(root), ...children.map(id => wire(root + '/players/' + id))], empty = [{ readTime }];
const clean = [...required, {}, {}, empty, empty], cursor = { nextPageToken: ' +%=' };
const response = (url: string, body: unknown, status = 200) => Object.defineProperty(reply(body, status), 'url', { value: url });
function serve(bodies: unknown[] = clean) {
  request.mockReset().mockImplementation(async url => {
    const body = bodies[request.mock.calls.length - 1];
    if (body instanceof Error) throw body;
    return body instanceof Response ? body : response(url, body);
  });
}
const remote = (c = caller()) => inventory(capture(), c, 'rest', scope);

it.each([true, false])('preserves ordered evidence across routes and raw pages (reverse: %s)', async reverse => {
  const order = <T,>(...items: T[]) => reverse ? items.reverse() : items;
  const other = 'tournaments/t/sharedGames/s', paths = order(shared, other);
  const games = order('z', 'a').map(id => root + '/games/' + id);
  const sessions = order('s', 'p').map(id => root + '/practiceSessions/' + id);
  const data = [{ date, eventId: ' other ' }, { date, eventId: null, homePacketGenerated: false, id: sessions[1].slice(-1) }];
  const group = (paths: string[]) => list(...paths.map(path => physical(path, dual)));
  provide([...source().slice(0, 3), list(...games.map(path => physical(path, { date }))),
    list(...sessions.map((path, i) => physical(path, data[i]))), group(paths), group([...paths].reverse())]);
  const frame = (path: string) => ({ document: wire(path, both), readTime, skippedResults: 0 });
  serve([...required, { documents: games.map(path => wire(path, { date: stamp })) },
    { documents: [wire(sessions[0], { date: stamp, eventId: str(' other ') })], ...cursor },
    { documents: [wire(sessions[1], { date: stamp, id: str(data[1].id!), eventId: { nullValue: null }, homePacketGenerated: { booleanValue: false } })] },
    [frame(paths[0]), { readTime }, frame(paths[1]), { done: true }], paths.map(frame).reverse()]);
  const c = caller(), params = { teamId, childIds: [...children] };
  c.check.mockImplementationOnce(() => { params.teamId = 'changed'; params.childIds.reverse(); });
  expect(await inventory(capture(), c, 'rest', params)).toStrictEqual(await attempt());
  const page = teamUrl + '/practiceSessions?pageSize=100';
  expect(request.mock.calls.map(([url]) => url)).toEqual([teamUrl, teamUrl + '/players/z%3F', teamUrl + '/players/a%25',
    teamUrl + '/games?pageSize=100', page, page + '&pageToken=+%2B%25%3D', queryUrl, queryUrl]);
  expect(raw).toHaveBeenCalledTimes(7);
});

it('decodes nested wire kinds, including nanos at both timestamp limits', async () => {
  const special = [{ bytesValue: 'AA==' }, { referenceValue: base + root }, { geoPointValue: { latitude: -90, longitude: 180 } }];
  const values = [stamp, { timestampValue: readTime.replace('89Z', '88Z') }, { timestampValue: '0001-01-01T00:00:00Z' },
    { timestampValue: '9999-12-31T23:59:59.999999999Z' }, { timestampValue: '1970-01-01T00:00:00.1Z' },
    { integerValue: '-1' }, { doubleValue: 1.5 }, { arrayValue: {} }, { mapValue: {} }, { nullValue: 'NULL_VALUE' }, ...special];
  serve([{ ...wire(root, { nested: { mapValue: { fields: { field: { arrayValue: { values } } } } } }), createTime: readTime }, ...clean.slice(1)]);
  expect((await remote()).team.data.nested).toStrictEqual({ field: [date, new Timestamp(-1, 123456788), new Timestamp(-62135596800, 0),
    new Timestamp(253402300799, 999999999), new Timestamp(0, 100000000), -1, 1.5, [], {}, null, ...special] });
});

async function denied(...bodies: unknown[]) {
  serve(bodies);
  await expect(remote()).rejects.toThrow(unavailable);
  expect(request).toHaveBeenCalledTimes(bodies.length);
}
it('requires complete documents and acknowledgements even after earlier valid sources', async () => {
  for (const i of clean.keys()) for (const bad of [null, Error('offline')]) await denied(...clean.slice(0, i), bad);
  for (const bad of [{}, { name: base + root }, wire(root + '2'), wire(root, { teamId: str('x') }), { ...required[0], error: {} },
    { ...required[0], createTime: null }, { ...required[0], updateTime: 'bad' }]) await denied(bad);
  const row = { document: wire(shared, both) }, end = { done: true }, prefix = clean.slice(0, 6);
  for (const bad of [[], [end], [{ readTime }, { readTime }], [row, row], [end, row], [{}, row], [{ document: null, readTime }],
    ...[{ readTime: null }, { done: false }, { skippedResults: 1 }, { skippedResults: '0' }, { error: {} }].map(m => [{ ...row, ...m }])])
    await denied(...prefix, bad);
  for (const path of ['teams/x/games/s', 'a/sharedGames/s']) await denied(...prefix, [{ document: wire(path, both) }]);
  for (const data of [{ awayTeamId: str(teamId) }, { ...both, awayTeamId: str('x') }, { ...both, date: { nullValue: null } },
    ...[str(''), str('other'), { nullValue: null }].map(id => ({ ...both, id })),
    ...[str(' '), { booleanValue: false }].map(eventId => ({ ...both, eventId }))])
    await denied(...prefix, [{ document: wire(shared, data) }]);
  for (const nested of [{}, { unknown: 1 }, { ...stamp, ...str('') }, { timestampValue: '2026-02-29T00:00:00Z' },
    { integerValue: '1e2' }, { integerValue: '9007199254740992' }, { doubleValue: 'NaN' }, { doubleValue: 2 ** 53 },
    { mapValue: { values: [] } }, { arrayValue: { fields: {} } }, { bytesValue: '???' }, { referenceValue: base + 'teams' },
    { geoPointValue: { latitude: 91, longitude: 0 } }, { nullValue: 0 }, { booleanValue: 'false' }])
    await denied(...prefix, [{ document: wire(shared, { ...both, nested }) }]);
  await denied(...required, {}, cursor, { documents: [wire(root + '/practiceSessions/s', { eventId: { nullValue: null } })] });
  const page = { documents: [wire(root + '/games/g', { date: stamp })] };
  for (const bad of [cursor, page, { nextPageToken: null }, { nextPageToken: ' ' }, { nextPageToken: 3 }, { documents: null },
    { documents: {} }, { error: {} }, { documents: [wire(root + '/games/g/nested/d', { date: stamp })] }, Error('offline')])
    await denied(...required, { ...cursor, ...page }, bad);
  serve([...required, cursor, {}, {}, empty, [{ readTime }, end]]);
  expect(await remote()).toMatchObject({ games: [], sessions: [], home: [], away: [] });
  expect(request).toHaveBeenCalledTimes(8);
});

it('distinguishes finished pages and sources at each bound from incomplete or overflowing evidence', async () => {
  const pages = Array.from({ length: 20 }, (_, n) => ({ nextPageToken: String(n) }));
  await denied(...required, ...pages);
  serve([...required, ...pages.slice(0, -1), {}, {}, empty, empty]);
  expect((await remote()).games).toEqual([]);
  expect(request).toHaveBeenCalledTimes(26);
  const full = (key: string) => pages.map((token, n) => ({ ...(n < 19 ? token : {}),
    documents: Array.from({ length: 100 }, (_, i) => wire(root + '/' + key + '/' + (n * 100 + i), { date: stamp })) }));
  const games = full('games'), prefix = [...required, ...games, ...full('practiceSessions')];
  const group = Array.from({ length: 2001 }, (_, i) => ({ document: wire('a/' + i + '/sharedGames/s', both) }));
  await denied(...required, { documents: [...games[0].documents, games[1].documents[0]] });
  await denied(...required, ...games.slice(0, -1), { ...games[19], ...cursor });
  await denied(...required, {}, {}, group);
  await denied(...prefix, group.slice(1), group.slice(3));
  serve([...prefix, group.slice(1), group.slice(4)]);
  expect((await remote()).away).toHaveLength(1997);
  const childIds = Array.from({ length: 7999 }, (_, i) => String(i));
  const directs = [wire(root), ...childIds.map(id => wire(root + '/players/' + id))];
  const exhausted = [{}, {}, empty, empty], present = [games[0], full('practiceSessions')[0], group.slice(0, 1), group.slice(0, 1)];
  const overflow = present.flatMap((value, i) => [value, Error('offline')].map(last => [...exhausted.slice(0, i), last]));
  for (const tail of [exhausted, [cursor], ...overflow]) {
    serve([...directs, ...tail]);
    const result = inventory(capture(), { ...caller(), check() {} }, 'rest', { teamId, childIds });
    if (tail === exhausted) expect((await result).players).toHaveLength(7999);
    else await expect(result).rejects.toThrow(unavailable);
    expect(request).toHaveBeenCalledTimes(8000 + tail.length);
  }
}, 30000);

const primary = (getter = vi.fn().mockResolvedValue({ token: 'app' })) => {
  vi.stubGlobal('__allplaysPrimaryFirebaseOptions', auth.app.options);
  vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', getter);
  return getter;
};
const teamUrl = api + 'teams/%E7%90%83%252F%3F', queryUrl = api.slice(0, -1) + ':runQuery';
it('checks destination before one fresh, identical resend and requires complete successful JSON', async () => {
  for (const bad of [reply(required[0]), response(url, required[0]), response(url, {}, 401), response(teamUrl, {}, 404),
    response(teamUrl, required[0], 206), Object.assign(response(teamUrl, {}), { json: async () => JSON.parse('{') }),
    Object.defineProperty(response(teamUrl, required[0]), 'redirected', { value: true })]) await denied(bad);
  const getter = primary(), challenge = response(queryUrl, {}, 401);
  token.mockClear();
  serve([...clean.slice(0, 6), challenge, empty]);
  await remote();
  expect(token.mock.calls.flat()).toEqual([...Array(7).fill(false), true]);
  expect(getter).toHaveBeenCalledTimes(8);
  expect(request.mock.calls[6]).toEqual(request.mock.calls[7]);
  expect(request.mock.calls[7]).toMatchObject([queryUrl, { cache: 'no-store', redirect: 'error', method: 'POST',
    headers: { Authorization: 'Bearer test', 'X-Firebase-AppCheck': 'app' } }]);
  await denied(...clean.slice(0, 6), challenge, challenge);
  expect(raw).not.toHaveBeenCalled();
});

it('restarts only a rejected native auto read, once, without a hedge or a new deadline', async () => {
  vi.useFakeTimers();
  const auto = () => inventory(capture(), caller(900), 'auto', scope), offline = Error('offline');
  raw.mockRejectedValueOnce(offline);
  await expect(auto()).rejects.toThrow(unavailable);
  provide();
  await auto();
  const key = 'allplays-native-auth-session';
  vi.spyOn(runtime, 'isNativeRuntime').mockReturnValue(true);
  vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
  plugin.addListener.mockResolvedValue({});
  plugin.getCurrentUser.mockResolvedValue({ user: { uid } });
  plugin.getIdToken.mockResolvedValue({ token: 'native' });
  localStorage.setItem(key, JSON.stringify({ uid, provider: 'native-plugin' }));
  try {
    for (const code of ['permission-denied', 'auth/unauthenticated', 'firestore/invalid-argument', 'other']) {
      raw.mockRejectedValueOnce(Object.assign(Error(code === 'other' ? 'bad' : 'offline'), { code }));
      await expect(auto()).rejects.toThrow(unavailable);
    }
    raw.mockRejectedValueOnce(offline);
    await expect(attempt()).rejects.toThrow(unavailable);
    ref.mockImplementationOnce(() => { throw offline; });
    await expect(auto()).rejects.toThrow(unavailable);
    raw.mockResolvedValueOnce(physical('wrong'));
    await expect(auto()).rejects.toThrow(unavailable);
    expect(request).not.toHaveBeenCalled();
    for (const outcome of ['slow', 'expired', 'restart', 'deadline', 'deadline-late', 'deadline-fail', 'deadline-late-fail']) {
      const timeout = outcome.startsWith('deadline'), retry = deferred<Response>();
      const gate = deferred<unknown>(), rows: unknown[] = source();
      rows[4] = gate.promise;
      provide(rows);
      serve();
      const pending = auto(), fails = outcome === 'expired' || timeout;
      const failure = fails && expect(pending).rejects.toThrow(unavailable);
      await vi.advanceTimersByTimeAsync(outcome === 'expired' ? 900 : 751);
      expect(request).not.toHaveBeenCalled();
      expect(dispatched()).toEqual(starts.slice(0, 5));
      if (timeout) request.mockReturnValueOnce(retry.promise);
      if (outcome === 'slow') gate.resolve(source()[4]); else gate.reject(offline);
      await vi.advanceTimersByTimeAsync(149);
      if (failure) await failure;
      else expect((await pending).games).toHaveLength(outcome === 'slow' ? 1 : 0);
      expect(request).toHaveBeenCalledTimes(outcome === 'restart' ? 7 : Number(timeout));
      if (!timeout) continue;
      serve();
      const fresh = remote();
      if (outcome.includes('late')) await fresh;
      if (outcome.includes('fail')) retry.reject(offline); else retry.resolve(response(teamUrl, required[0]));
      expect((await fresh).team.path).toBe(root);
      expect(request).toHaveBeenCalledTimes(7);
    }
    auth.currentUser = null;
    serve();
    await auto();
    expect(request.mock.calls[0][1].headers.Authorization).toBe('Bearer native');
  } finally { localStorage.removeItem(key); vi.restoreAllMocks(); }
});

it.each(['token', 'init', 'getter', 'fetch', 'body', 'force', 'resend', 'page', 'query'])('retires held %s without advancing', async stage => {
  vi.useFakeTimers();
  const logs = (['log', 'warn', 'error'] as const).map(key => vi.spyOn(console, key));
  for (const reason of ['abort', 'logout', 'same', 'other', 'deadline']) for (const reject of [false, true]) for (const late of [true, false]) {
    const gate = deferred<unknown>(), ctl = new AbortController(), c = caller(900, ctl), settled = vi.fn();
    const remove = vi.spyOn(c.signal, 'removeEventListener'), getter = primary(), body = vi.fn();
    const refresh = ['force', 'resend'].includes(stage), index = stage === 'query' ? 6 : stage === 'page' ? 4 : refresh ? 1 : 0;
    const destination = stage === 'query' ? queryUrl : stage === 'page' ? teamUrl + '/games?pageSize=100&pageToken=+%2B%25%3D' : teamUrl;
    const stalled = Object.assign(response(destination, {}), { json: body.mockReturnValue(gate.promise) });
    serve();
    token.mockClear();
    if (stage === 'init') vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', gate.promise);
    if (stage === 'getter') getter.mockReturnValueOnce(gate.promise);
    if (refresh) request.mockResolvedValueOnce(response(teamUrl, {}, 401));
    if (stage === 'force') token.mockResolvedValueOnce('test');
    if (['token', 'force'].includes(stage)) token.mockReturnValueOnce(gate.promise);
    if (stage === 'page' || stage === 'query') serve([...clean.slice(0, index - 1), stage === 'page' ? cursor : empty, stalled]);
    else if (stage === 'body') request.mockResolvedValueOnce(stalled);
    else if (stage === 'fetch' || stage === 'resend') request.mockReturnValueOnce(gate.promise);
    const failure = expect(remote(c).finally(settled)).rejects.toThrow(unavailable);
    await vi.advanceTimersByTimeAsync(751);
    const sent = ['token', 'force', 'init', 'getter'].includes(stage) ? index : index + 1;
    expect(request).toHaveBeenCalledTimes(sent);
    expect(settled).not.toHaveBeenCalled();
    if (reason === 'abort') ctl.abort();
    if (reason === 'logout') auth.currentUser = null;
    if (reason === 'same') replace();
    if (reason === 'other') auth.currentUser = { uid: 'other' };
    await vi.advanceTimersByTimeAsync(reason === 'abort' ? 0 : 149);
    await failure;
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledTimes(1);
    for (const [, init] of request.mock.calls) expect(init.signal.aborted).toBe(true);
    replace();
    vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', null);
    serve();
    const fresh = remote();
    if (late) await fresh;
    const success: Record<string, unknown> = { token: 'old', force: 'old', getter: { token: 'old' }, init: true,
      fetch: stalled, resend: stalled, body: required[0], page: { nextPageToken: 'later' }, query: empty };
    if (reject) gate.reject(Error('private')); else gate.resolve(success[stage]);
    expect((await fresh).team.path).toBe(root);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(7);
    expect(token).toHaveBeenCalledTimes(8 + index);
    expect(getter).toHaveBeenCalledTimes(7 + sent + Number(stage === 'getter'));
    expect(body).toHaveBeenCalledTimes(Number(['body', 'page', 'query'].includes(stage)));
    expect(settled).toHaveBeenCalledTimes(1);
  }
  for (const spy of [...logs, read, save, raw]) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const direct = 'https://calendar.test/source?one=1&two=2';
const row = (calendarUrls: unknown = [direct]) => ({ path: root, id: teamId, data: { calendarUrls } });
const destination = endpoint + '?' + new URLSearchParams({ url: direct, forceRefresh: 'true' });
const live = (icsText = calendar(single())) => ({ ok: true, source: 'live', fetchedAt: new Date().toISOString(), icsText });
const stream = (text = JSON.stringify(live()), url = destination) =>
  Object.defineProperty(new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8' } }), 'url', { value: url });
const feed = (c = caller()) => readPacketFeed(capture(), c, row(), 0);
async function unavailableFeed(p: Promise<unknown>) {
  await expect(p).rejects.toEqual(Error(unavailable));
  await expect(p).rejects.not.toHaveProperty('cause');
}

describe('packet feed', () => {
  beforeEach(() => {
    primary();
    vi.stubGlobal('__allplaysPrimaryFirebaseOptions', { projectId: new URL(endpoint).hostname.split('.')[0].slice('us-central1-'.length) });
    vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', Promise.resolve());
    request.mockImplementation(async () => stream());
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['sdk','rest'] as const)('selects an original own slot before callbacks from %s inventory', async route => {
    const original = capture();
    for (const urls of [undefined, [], ['https://calendar.test/b', direct.replace('https:', 'webcal:')]]) {
      provide([physical(root, urls ? { calendarUrls: urls } : {}), ...source().slice(1)]);
      serve([wire(root, urls ? { calendarUrls: { arrayValue: { values: urls.map(str) } } } : {}), ...clean.slice(1)]);
      const { team } = await inventory(original, caller(), route, scope);
      request.mockReset().mockImplementation(async () => stream());
      token.mockClear();
      if (!urls?.length) {
        await unavailableFeed(readPacketFeed(original, caller(), team, 0));
        expect(request).not.toHaveBeenCalled();
        continue;
      }
      const c = caller();
      c.check.mockImplementationOnce(() => { (team.data.calendarUrls as string[])[1] = urls[0]; });
      expect(await readPacketFeed(original, c, team, 1)).toMatchObject([{ id: 'a' }]);
      expect(request.mock.calls.map(([u]) => u)).toEqual([destination]);
      expect(token).not.toHaveBeenCalled();
    }
  });

  it('refuses invalid selections and abandoned admission without starting work', async () => {
    const inherited = Object.setPrototypeOf(new Array(1), [direct]);
    const bad = { get calendarUrls(): never { throw Error('detail'); } };
    for (const value of [direct, inherited, new Array(1), [false], [null], [{}], [' '], ['invalid'], ['ftp://calendar.test']])
      await unavailableFeed(readPacketFeed(capture(), caller(), row(value), 0));
    for (const i of [-1, 0.1, 1, NaN, Infinity]) await unavailableFeed(readPacketFeed(capture(), caller(), row(), i));
    await unavailableFeed(readPacketFeed(capture(), caller(), { ...row(), data: bad }, 0));
    const c = caller();
    c.check.mockImplementationOnce(() => { throw Error('detail'); });
    await unavailableFeed(feed(c));
    expect(request).not.toHaveBeenCalled();
  });

  type HttpResult = { code: number; headers: Record<string, string>; body: unknown };
  const handler = createRequire(import.meta.url)('../../../../functions/test/support/packet-calendar-handler.cjs') as
    (upstream: (url: string) => Promise<string>, allowed?: string[]) =>
    (origin: string, url: string, init: RequestInit) => Promise<HttpResult>;
  const hosted = 'https://allplays.ai';
  function connect(upstream: (url: string) => Promise<string>, origin = hosted, allowed?: string[]) {
    const handle = handler(upstream, allowed);
    const replies: HttpResult[] = [];
    request.mockImplementation(async (url, init) => {
      const res = await handle(origin, url, init);
      replies.push(res);
      return Object.defineProperty(new Response(JSON.stringify(res.body), { status: res.code, headers: res.headers }), 'url', { value: url });
    });
    return { handle, replies };
  }

  it.each([hosted, 'https://localhost', 'capacitor://localhost', 'https://configured.test'])('uses the first-party guarded GET for %s', async origin => {
    const upstream = vi.fn().mockResolvedValue(calendar(single()));
    const configured = origin.includes('configured');
    const { handle, replies } = connect(upstream, origin, configured ? [origin] : undefined);
    const options = { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'X-Firebase-AppCheck' } };
    const preflight = await handle(origin, destination, options);
    expect(preflight.code).toBe(204);
    expect(preflight.headers['Access-Control-Allow-Origin']).toBe(origin);
    expect(preflight.headers['Access-Control-Allow-Methods']).toContain('GET');
    expect(preflight.headers['Access-Control-Allow-Headers']).toContain('X-Firebase-AppCheck');
    const denied = configured ? hosted : 'https://other.test';
    for (const init of [options, { method: 'GET' }]) {
      const result = await handle(denied, destination, init);
      expect(result.code).toBe(403);
      expect(result.headers['Access-Control-Allow-Origin']).toBeUndefined();
    }
    const alternate = 'https://display.test/calendar';
    vi.stubGlobal('__ALLPLAYS_CONFIG__', { calendarFetchFunctionUrl: alternate, calendarProxyUrlTemplates: ['https://proxy.test/?u={url}'] });
    expect(await feed()).toMatchObject([{ id: 'a' }]);
    expect(request.mock.calls).toEqual([[destination, {
      method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error',
      signal: expect.objectContaining({ aborted: true }), headers: { 'X-Firebase-AppCheck': 'app' }
    }]]);
    expect(replies).toMatchObject([{ code: 200, headers: { 'Access-Control-Allow-Origin': origin }, body: { source: 'live' } }]);
    expect(upstream.mock.calls).toEqual([[direct]]);
    expect(token).not.toHaveBeenCalled();
    expect((await display(direct)).map(getCalendarEventTrackingId)).toEqual(['a']);
    expect(request.mock.calls[1][0]).toBe(alternate + '?' + new URLSearchParams({ url: direct }));
  });

  it('retains only the current generic App Check monitoring notice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('__ALLPLAYS_APP_CHECK_STATUS__', undefined);
    vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', vi.fn().mockRejectedValue(Error('detail')));
    expect(await feed()).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toMatchObject({ error: { message: 'App Check operation failed.' } });
    expect(request.mock.calls[0][1].headers).toEqual({});
  });

  it.each([false, true])('isolates forced starts and retires pending server work (failure %s)', async fail => {
    vi.useFakeTimers();
    const gate = deferred<string>();
    const upstream = vi.fn().mockReturnValue(gate.promise);
    connect(upstream);
    const firstRead = feed(), normal = display(direct), forced = display(direct, { forceRefresh: true });
    const pending = [firstRead, normal, forced, display(direct), display(direct, { forceRefresh: true })];
    await vi.advanceTimersByTimeAsync(0);
    upstream.mockResolvedValue(calendar(single('new')));
    pending.push(feed());
    const results = fail ? Promise.all(pending.map(p => p.catch(e => e.message))) : Promise.all(pending);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(4);
    expect(upstream).toHaveBeenCalledTimes(2);
    if (fail) gate.reject(Error('upstream')); else gate.resolve(calendar(single('held')));
    const rows = await results;
    if (fail) expect(rows).toEqual([unavailable, ...Array(4).fill(expect.stringMatching(/^Function fetch failed: 400/)), unavailable]);
    else for (const item of rows) expect(item).toMatchObject([{ uid: 'held' }]);
    request.mockRejectedValueOnce(Error('offline'));
    await unavailableFeed(feed());
    expect(await feed()).toMatchObject([{ id: 'new' }]);
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenCalledTimes(6);
  });

  it('preserves original anchors, exact cutoffs, inherited duration, cancellations and proven empties', async () => {
    const upstream = vi.fn();
    const { replies } = connect(upstream);
    const start = '2026-03-01T01:30:00.000Z';
    const weekly = (time: string) => calendar(single('a', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;UNTIL=20260315T' + time + 'Z'));
    upstream.mockResolvedValueOnce(weekly('000000')).mockResolvedValueOnce(weekly('013000'));
    expect((await feed()).map(r => r.id)).toEqual(['a__' + start]);
    expect((await feed()).map(r => r.id)).toEqual(['a__' + start, 'a__2026-03-15T01:30:00.000Z']);
    upstream.mockResolvedValueOnce(calendar(series(2, 'a', 'DTEND:20260301T023000Z', 'EXDATE:' + first),
      override(second, 'DTSTART' + chicago + ':20260304T093000', 'STATUS:CANCELLED')));
    expect(await feed()).toStrictEqual([{
      id: 'a__2026-03-02T01:30:00.000Z', uid: 'a', summary: 'Training', recurrenceId: new Date('2026-03-02T01:30Z'),
      dtstart: new Date('2026-03-04T15:30Z'), dtend: new Date('2026-03-04T16:30Z'),
      anchorZone: 'UTC', startZone: 'America/Chicago', isCancelled: true
    }]);
    for (const text of [calendar(), calendar(series(2, 'a', 'EXDATE:' + first + ',' + second))]) {
      upstream.mockResolvedValueOnce(text);
      expect(await feed()).toEqual([]);
    }
    upstream.mockResolvedValue(calendar(single(), 'BEGIN:VEVENT'));
    await unavailableFeed(feed());
    expect(replies[5]).toMatchObject({ code: 200, body: { source: 'live' } });
    expect((await display(direct)).map(getCalendarEventTrackingId)).toEqual(['a']);
    request.mockResolvedValueOnce(stream(JSON.stringify(live(calendar(series(999999))))));
    await unavailableFeed(feed());
  });

  const encode = (text: string) => new TextEncoder().encode(text);
  function customBody(reader: object, onAcquire = () => {}) {
    return { getReader() { onAcquire(); return reader; } };
  }
  function chunks(...parts: unknown[]) {
    return customBody({
      async read() {
        if (!parts.length) return { done: true };
        const value = parts.shift();
        if (value instanceof Error) throw value;
        return { done: false, value };
      },
      cancel: vi.fn(), releaseLock: vi.fn()
    });
  }
  const wireResponse = (body: unknown, extra = {}) => ({
    url: destination, redirected: false, status: 200, body, headers: new Headers({ 'Content-Type': 'application/json' }), ...extra
  });

  it('accepts only complete live envelopes and complete UTF-8, without logging or retry', async () => {
    const logs = (['warn', 'error', 'log'] as const).map(k => vi.spyOn(console, k));
    const parse = vi.spyOn(parser, 'parsePacketCalendar');
    const good = JSON.stringify(live(calendar(single('球')))), bytes = encode(good);
    const at = bytes.indexOf(0xe7) + 1;
    const bad = [
      ...[{ url: '' }, { url }, { redirected: true }, ...[201, 206, 401, 500].map(status => ({ status })),
        { headers: new Headers() }, { headers: new Headers({ 'Content-Type': 'text/json' }) },
        { type: 'basic', headers: new Headers({ 'Content-Type': 'application/json', 'Content-Length': String(bytes.length + 1) }) }
      ].map(meta => wireResponse(chunks(bytes), meta)),
      ...[null, {}, chunks('text'), chunks(new Uint16Array(1)), chunks(bytes, Error('cut')),
        chunks(bytes, Uint8Array.of(0xc2)), chunks(Uint8Array.of(0xff)), chunks(bytes.slice(0, -1))].map(body => wireResponse(body)),
      ...[null, [], {}, ...[{ ok: 1 }, { source: 'cache' }, { source: 'stale-cache' }, { warnings: [] },
        { error: null }, { extra: 0 }, { icsText: 0 }, { fetchedAt: '2026-02-30T00:00:00.000Z' }, { fetchedAt: 'invalid' },
        { fetchedAt: '2026-01-01T00:00:00Z' }, ...Object.keys(live()).map(key => ({ [key]: undefined }))
      ].map(change => ({ ...live(), ...change }))].map(value => stream(JSON.stringify(value)))
    ];
    for (const result of bad) {
      request.mockResolvedValueOnce(result);
      await unavailableFeed(feed());
    }
    expect(request).toHaveBeenCalledTimes(bad.length);
    expect(parse).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(wireResponse(chunks(bytes.slice(0, at), bytes.slice(at))));
    expect(await feed()).toMatchObject([{ id: '球' }]);
    expect(parse).toHaveBeenCalledTimes(1);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it('counts delivered and decoded bytes independently at both inclusive limits', async () => {
    const parse = vi.spyOn(parser, 'parsePacketCalendar');
    const max = 2 ** 21;
    const prefix = calendar('PRODID:球');
    const ics = prefix.replace('球', '球' + 'x'.repeat(max - encode(prefix).length));
    const base = JSON.stringify(live(prefix));
    const json = base + ' '.repeat(max + 65536 - encode(base).length);
    for (const text of [JSON.stringify(live(ics.replace('球', '球x'))), json + ' ']) {
      request.mockResolvedValueOnce(stream(text));
      await unavailableFeed(feed());
    }
    expect(parse).not.toHaveBeenCalled();
    for (const text of [JSON.stringify(live(ics)), json]) {
      request.mockResolvedValueOnce(stream(text));
      expect(await feed()).toEqual([]);
    }
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it('checks the dispatch gap and releases a reader even when acquisition abandons the call', async () => {
    const before = new AbortController();
    const failure = unavailableFeed(feed(caller(900, before)));
    before.abort();
    await failure;
    expect(request).not.toHaveBeenCalled();
    const ctl = new AbortController();
    const reader = { read: vi.fn(), cancel: vi.fn().mockRejectedValue(Error()), releaseLock: vi.fn() };
    request.mockResolvedValueOnce(wireResponse(customBody(reader, () => ctl.abort())));
    await unavailableFeed(feed(caller(900, ctl)));
    expect(reader.read).not.toHaveBeenCalled();
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
    const done = { read: vi.fn().mockResolvedValueOnce({ done: false, value: encode(JSON.stringify(live())) })
      .mockResolvedValueOnce({ done: true }), cancel: vi.fn(), releaseLock: vi.fn() };
    request.mockResolvedValueOnce(wireResponse(customBody(done)));
    await feed();
    expect(done.cancel).not.toHaveBeenCalled();
    expect(done.releaseLock).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  });

  it.each(['init', 'getter', 'headers', 'fetch', 'read'])('retires held %s on both clients without late progress', async stage => {
    vi.useFakeTimers();
    const parse = vi.spyOn(parser, 'parsePacketCalendar');
    const logs = (['error', 'warn', 'log'] as const).map(key => vi.spyOn(console, key));
    const key = 'allplays-native-auth-session';
    const realHeaders = appCheck.getGuardedPrimaryAppCheckHeaders;
    const header = vi.spyOn(appCheck, 'getGuardedPrimaryAppCheckHeaders');
    const getter = vi.fn().mockResolvedValue({ token: 'app' });
    vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', getter);
    plugin.addListener.mockResolvedValue({});
    vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
    const runtimeSpy = vi.spyOn(runtime, 'isNativeRuntime');
    try {
      for (const native of [false, true]) {
        runtimeSpy.mockReturnValue(native);
        if (native) localStorage.setItem(key, JSON.stringify({ uid, provider: 'native-plugin' }));
        for (const reason of ['abort', 'logout', 'same', 'other', 'cutoff', 'lifetime'])
          for (const reject of [true, false]) for (const late of [true, false]) {
            const gate = deferred<unknown>(), ctl = new AbortController();
            const c = caller(reason === 'lifetime' ? 30000 : 900, ctl);
            const reader = {
              read: vi.fn().mockReturnValue(gate.promise),
              cancel: reject ? vi.fn().mockRejectedValue(Error()) : vi.fn().mockReturnValue(new Promise(() => {})),
              releaseLock: vi.fn()
            };
            const old = wireResponse(customBody(reader));
            for (const spy of [parse, request, getter, header]) spy.mockClear();
            if (stage === 'init') vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', gate.promise);
            if (stage === 'getter') getter.mockReturnValueOnce(gate.promise);
            if (stage === 'headers') header.mockImplementationOnce(async (...args) => {
              const result = await realHeaders(...args);
              await gate.promise;
              return result;
            });
            if (stage === 'fetch') request.mockReturnValueOnce(gate.promise);
            if (stage === 'read') request.mockResolvedValueOnce(old);
            const settled = vi.fn();
            const failure = unavailableFeed(feed(c).finally(settled));
            await vi.advanceTimersByTimeAsync(751);
            const sent = Number(stage === 'fetch' || stage === 'read');
            expect(request).toHaveBeenCalledTimes(sent);
            expect(settled).not.toHaveBeenCalled();
            if (reason === 'abort') ctl.abort();
            if (reason === 'same') replace();
            if (reason === 'other') auth.currentUser = { uid: 'other' };
            if (reason === 'logout') auth.currentUser = null;
            await vi.advanceTimersByTimeAsync(reason === 'lifetime' ? 14249 : 149);
            await failure;
            expect(vi.getTimerCount()).toBe(0);
            for (const [, init] of request.mock.calls) expect(init.signal.aborted).toBe(true);
            for (const spy of [reader.cancel, reader.releaseLock]) expect(spy).toHaveBeenCalledTimes(Number(stage === 'read'));
            replace();
            vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', null);
            const fresh = feed();
            if (late) await fresh;
            if (reject) gate.reject(Error('detail'));
            else gate.resolve(stage === 'fetch' ? old : stage === 'read' ? { done: false, value: encode('x') } : { token: 'old' });
            expect(await fresh).toMatchObject([{ id: 'a' }]);
            await vi.advanceTimersByTimeAsync(0);
            expect(getter).toHaveBeenCalledTimes(stage === 'init' ? 1 : 2);
            expect(request).toHaveBeenCalledTimes(sent + 1);
            expect(reader.read).toHaveBeenCalledTimes(Number(stage === 'read'));
            expect(parse).toHaveBeenCalledTimes(1);
            expect(settled).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
          }
      }
      for (const log of [...logs, token, save, read, raw]) expect(log).not.toHaveBeenCalled();
    } finally { localStorage.removeItem(key); }
  });

  it.each([true, false])('restores all 50 + 50 slots without an extra release on late failure=%s', async reject => {
    vi.useFakeTimers();
    const hold = deferred<void>(), old = deferred<Response>(), active = new AbortController(), queued = new AbortController();
    const next = deferred<void>();
    request.mockImplementation(async (url, init) => {
      if (url === destination && init.method) return old.promise;
      await (url.includes(encodeURIComponent(direct)) ? next.promise : hold.promise);
      return stream(JSON.stringify(live(calendar(single('ordinary')))), url);
    });
    const fills = Array.from({ length: 49 }, (_, i) => display('https://calendar.test/' + i));
    const retired = unavailableFeed(feed(caller(30000, active)));
    const waiting = unavailableFeed(feed(caller(30000, queued)));
    const stale = caller();
    const skipped = unavailableFeed(feed(stale));
    const normal = () => display(direct), forced = () => display(direct, { forceRefresh: true });
    const joins = [normal(), forced()];
    fills.push(...Array.from({ length: 46 }, (_, i) => display('https://calendar.test/' + (i + 49))));
    joins.push(normal(), forced());
    const full = async () => {
      await unavailableFeed(feed());
      await expect(display('https://calendar.test/overflow')).rejects.toMatchObject({ code: 'CALENDAR_IMPORT_QUEUE_FULL' });
    };
    await full();
    await vi.advanceTimersByTimeAsync(751);
    expect(request).toHaveBeenCalledTimes(50);
    queued.abort();
    await waiting;
    fills.push(display('https://calendar.test/95'));
    await full();
    expect(request).toHaveBeenCalledTimes(50);
    stale.check.mockImplementation(() => { throw Error(); });
    active.abort();
    await Promise.all([retired, skipped]);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(51);
    expect(request.mock.calls[50][0]).toBe(destination.split('&forceRefresh')[0]);
    if (reject) old.reject(Error()); else old.resolve(stream());
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(51);
    next.resolve();
    for (const result of await Promise.all(joins)) expect(result.map(getCalendarEventTrackingId)).toEqual(['ordinary']);
    await vi.advanceTimersByTimeAsync(0);
    expect(request.mock.calls[51][0]).toBe(destination);
    expect(request).toHaveBeenCalledTimes(53);
    hold.resolve();
    await Promise.all(fills);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(99);
    expect(vi.getTimerCount()).toBe(0);
    const resume = deferred<void>();
    request.mockClear().mockImplementation(async () => { await resume.promise; return stream(); });
    const fresh = Array.from({ length: 100 }, () => feed());
    await full();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(50);
    resume.resolve();
    expect(await Promise.all(fresh)).toHaveLength(100);
    expect(request).toHaveBeenCalledTimes(100);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('checked practice REST evidence', () => {
  const team = { teamId: target.teamId };
  const parent = 'https://firestore.googleapis.com/v1/' + base + 'teams/t%25';
  const list = parent + '/practiceSessions/s%3F/packetCompletions?pageSize=100';
  const readTime = '2026-01-02T03:04:05.123456789Z';
  const serveOnce = (payload: unknown, status = 200) => request.mockImplementationOnce(async u => response(u, payload, status));
  const completions = () => checked(capture(), caller(), 'rest', { kind: 'completions', ...target });
  const exact = () => checked(capture(), caller(), 'rest', { kind: 'owned', ...target });

  it('keeps an exact timed empty status independent of the authorized list', async () => {
    serveOnce({ documents: [document] });
    expect(await completions()).toEqual({ kind: 'completions', rows: [{ path, id, data: { ...input, status: 'completed' } }] });
    expect(request.mock.calls[0][0]).toBe(list);
    serveOnce([{ readTime }]);
    expect(await exact()).toEqual({ kind: 'owned', rows: [] });
    const [address, sent] = request.mock.calls[1];
    expect(address).toBe(parent + '/practiceSessions/s%3F:runQuery');
    expect(JSON.parse(sent.body)).toEqual({ structuredQuery: {
      from: [{ collectionId: 'packetCompletions' }],
      where: { fieldFilter: { field: { fieldPath: '__name__' }, op: 'EQUAL', value: { referenceValue: name } } }
    } });
  });

  it.each([false, null, {}, 'none'])('rejects supplied non-array page documents %s before delivery', async documents => {
    serveOnce({ documents: [document], nextPageToken: 'next' });
    serveOnce({ documents });
    await expect(completions()).rejects.toThrow('Practice packet unavailable.');
    expect(request.mock.calls.map(([u]) => u)).toEqual([list, list + '&pageToken=next']);
    serveOnce({});
    expect((await completions()).rows).toEqual([]);
  });

  it('keeps the filter and limit for the projected recheck and discards a shadow ID', async () => {
    const winner = { name: base + 'teams/t%/practiceSessions/physical', fields: { eventId: str('ali/as') } };
    const args = { ...team, eventId: 'ali/as' };
    for (const kind of ['initial','recheck'] as const) {
      serveOnce([{ readTime, document: kind === 'initial' ? { ...winner, fields: { ...winner.fields, id: str('shadow') } } : winner }]);
      const result = await checked(capture(), caller(), 'rest', { ...args, kind });
      expect(result).toEqual({ kind, rows: [{ id: 'physical', path: 'teams/t%/practiceSessions/physical', data: { eventId: 'ali/as' } }] });
    }
    const [initial, recheck] = request.mock.calls.map(([address, init]) => {
      expect(address).toBe(parent + ':runQuery');
      return JSON.parse(init.body).structuredQuery;
    });
    expect(initial).toEqual({
      from: [{ collectionId: 'practiceSessions' }],
      where: { fieldFilter: { field: { fieldPath: 'eventId' }, op: 'EQUAL', value: str('ali/as') } }, limit: 1
    });
    expect(recheck).toEqual({ ...initial, select: { fields: ['eventId','homePacketGenerated','homePacketContent'].map(fieldPath => ({ fieldPath })) } });
  });

  it.each([[], [{ done: true }], [{ readTime: '2001-02-29T00:00:00Z' }], [{ document: { ...document, name: name + 'x' } }]].map(payload => ({ payload })))(
    'rejects untimed, malformed or wrong-path exact evidence %j', async ({ payload }) => {
      serveOnce(payload);
      await expect(exact()).rejects.toThrow('Practice packet unavailable.');
    }
  );
  it('follows an empty intermediate page and rejects a nonterminal result at the cap', async () => {
    serveOnce({ nextPageToken: 'empty-page' });
    serveOnce({ documents: [document] });
    expect((await completions()).rows).toHaveLength(1);
    expect(request.mock.calls[1][0]).toBe(list + '&pageToken=empty-page');

    function pages(terminal: boolean) {
      let page = 0;
      request.mockImplementation(async address => {
        const documents = Array.from({ length: 100 }, (_, i) => {
          const childId = String(page * 100 + i);
          return { name: name.slice(0, name.lastIndexOf('/') + 1) + uid + '__' + childId, fields: { ...fields, childId: str(childId) } };
        });
        page++;
        return response(address, { documents, ...((page < 20 || !terminal) && { nextPageToken: String(page) }) });
      });
    }
    pages(true);
    expect((await completions()).rows).toHaveLength(2000);
    pages(false);
    await expect(completions()).rejects.toThrow('Practice packet unavailable.');
  });

  it('rejects disagreement across overlapping projections without issuing a winner GET', async () => {
    const physical = base + 'teams/t%/practiceSessions/standalone';
    const raw = { name: physical, fields: { eventId: str('ali/as'), date: str('2030-01-01') } };
    serveOnce([{ readTime, document: raw }]);
    serveOnce([{ readTime, document: { ...raw, fields: { ...raw.fields, date: str('2030-01-02') } } }]);
    await expect(checked(capture(), caller(), 'rest', {
      ...team, kind: 'candidates', matches: [{ by: 'alias', value: 'ali/as' }, { by: 'id', value: 'standalone' }]
    })).rejects.toThrow('Practice packet unavailable.');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([, init]) => init.method === 'POST')).toBe(true);
  });

  it('refreshes once only after a current explicit 401', async () => {
    serveOnce({}, 401);
    serveOnce([{ readTime }]);
    expect((await exact()).rows).toEqual([]);
    expect(token.mock.calls).toEqual([[false], [true]]);
    token.mockClear();
    serveOnce({}, 401);
    serveOnce({}, 401);
    await expect(exact()).rejects.toThrow('Practice packet unavailable.');
    expect(token.mock.calls).toEqual([[false], [true]]);
  });

  it('does not infer ownership by splitting a colliding composite ID', async () => {
    const childId = 'branch__ball', composite = uid + '__' + childId;
    const row = {
      name: name.slice(0, name.lastIndexOf('/') + 1) + composite,
      fields: { ...fields, parentUserId: str(uid + '__branch'), childId: str('ball') }
    };
    serveOnce({ documents: [row] });
    expect((await completions()).rows[0].id).toBe(composite);
    serveOnce([{ readTime, document: row }]);
    await expect(checked(capture(), caller(), 'rest', { kind: 'owned', ...target, childId })).rejects.toThrow('Practice packet unavailable.');
  });

  it('retires same-UID sign-in and primary-app replacements before delivering stale pages', async () => {
    for (const change of ['same UID', 'primary app']) {
      const started = deferred<void>(), oldPage = deferred<Response>();
      request.mockImplementationOnce(async () => { started.resolve(); return oldPage.promise; });
      const old = completions();
      const refused = expect(old).rejects.toThrow('Practice packet unavailable.');
      const previous = auth.app;
      try {
        await started.promise;
        if (change === 'same UID') replace();
        else auth.app = { ...previous };
        await refused;
      } finally {
        auth.app = previous;
        serveOnce({});
        expect((await completions()).rows).toEqual([]);
        oldPage.resolve(response(list, { documents: [document] }));
      }
    }
  });

});
