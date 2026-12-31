import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadScheduleStatTrackerConfigsForApp as load } from './scheduleService';
import { resolvePreferredStatConfigId } from '@legacy/live-game-state.js';
import type { AuthUser } from './types';

const io = vi.hoisted(() => {
  const app = { options: { projectId: 'demo-tracker-inventory', apiKey: 'fixture' } };
  return {
    auth: { app, currentUser: null as null | { uid: string; getIdToken: (force: boolean) => Promise<string> } },
    plugin: { addListener: vi.fn(), getCurrentUser: vi.fn(), getIdToken: vi.fn() },
    appCheck: vi.fn(), readDocument: vi.fn(), readRows: vi.fn(), countRows: vi.fn(), waitWrites: vi.fn()
  };
});
vi.mock('./firebaseAuthRuntime', () => ({ auth: io.auth, onAuthStateChanged: vi.fn() }));
vi.mock('@capacitor/core', async importOriginal => ({
  ...await importOriginal<typeof import('@capacitor/core')>(),
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios', isPluginAvailable: () => true }
}));
vi.mock('@capacitor-firebase/authentication', () => ({ FirebaseAuthentication: io.plugin }));
vi.mock('./adapters/legacyFirebaseAppCheck', () => ({
  getGuardedPrimaryAppCheckHeaders: io.appCheck, getPrimaryAppCheckHeaders: vi.fn()
}));
vi.mock('@legacy/firebase.js', async () => ({ ...await import('@legacy/vendor/firebase-firestore.js'), db: { app: io.auth.app } }));
vi.mock('@legacy/firebase.js?v=4433200', async () => ({ ...await import('@legacy/vendor/firebase-firestore.js'), db: { app: io.auth.app } }));
vi.mock('@legacy/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('./adapters/legacyScheduleDb', () => ({
  db: { app: io.auth.app }, readTrackerDocument: io.readDocument, readTrackerRows: io.readRows,
  countTrackerRows: io.countRows, waitForTrackerWrites: io.waitWrites
}));

const project = 'demo-tracker-inventory', uid = 'actor', team = 'fixture-team';
const prefix = `projects/${project}/databases/(default)/documents/`;
const path = `teams/${team}`, configs = path + '/statTrackerConfigs';
const fixtureEmail = 'fixture@inventory.invalid';
const denied = 'Tracker inventory unavailable.';
const user = { uid, isAdmin: true, coachOf: [team], email: fixtureEmail, emailVerified: true } as unknown as AuthUser;
const request = (isCurrent = () => true) => load(team, user, { purpose: 'single-create', isCurrent });
const next = 'opaque inner space +/=';
const fetchMock = vi.fn();
const doc = (p: string, fields: Record<string, unknown>) => ({ name: prefix + p, fields });
const str = (stringValue: string) => ({ stringValue });
const bool = (booleanValue: boolean) => ({ booleanValue });
const owned = { ownerId: str(uid), sport: str(' BaSkEtBaLl ') };
const other = { ...owned, ownerId: str('different') };
const row = (id: string, fields: Record<string, unknown> = { name: str(' Setup ') }) => doc(configs + '/' + id, fields);
const jwt = (claims: Record<string, unknown> = {}) => 'e30.' + Buffer.from(JSON.stringify({
  sub: uid, user_id: uid, aud: project, iss: 'https://securetoken.google.com/' + project,
  exp: Math.floor(Date.now() / 1000) + 3600, email: fixtureEmail, email_verified: true, ...claims
})).toString('base64url') + '.fixture';
const sessionKey = 'allplays-native-auth-session';
const nativeSession = (provider: 'native-plugin' | 'rest', token = jwt()) => {
  localStorage.setItem(sessionKey, JSON.stringify({
    uid, provider, email: 'ignored', emailVerified: false,
    ...(provider === 'rest' && { idToken: token, refreshToken: 'fixture', expirationTime: Date.now() + 3600000 })
  }));
};
function reply(url: string, payload: unknown, status = 200) {
  return { url, status, ok: status >= 200 && status < 300, redirected: false, json: async () => payload };
}
type Responder = (url: string, call: number, init: RequestInit) => unknown;
function transport(respond: Responder = url => reply(url, route(url) === path ? doc(path, owned) : {})) {
  const dispatched: { url: URL; init: RequestInit }[] = [];
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    dispatched.push({ url: new URL(url), init });
    return respond(url, dispatched.length - 1, init);
  });
  return dispatched;
}
function route(url: string | URL) {
  return decodeURIComponent(new URL(url).pathname.split('/documents/')[1] ?? '');
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  localStorage.removeItem(sessionKey);
  vi.resetAllMocks();
  io.auth.currentUser = null;
  nativeSession('native-plugin');
  io.plugin.addListener.mockResolvedValue({ remove: vi.fn() });
  io.plugin.getCurrentUser.mockResolvedValue({ user: { uid } });
  io.plugin.getIdToken.mockImplementation(async () => ({ token: jwt() }));
  io.appCheck.mockImplementation(async headers => ({ ...headers, 'X-Firebase-AppCheck': 'fixture' }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.removeItem(sessionKey);
});

describe('verified schedule tracker inventory: real session guard and raw native reads', () => {
  it.each(['native-plugin', 'rest'] as const)('checks the exact team before and after ordered paging (%s)', async provider => {
    nativeSession(provider);
    const ids = ['0', 'z', 'é', '\uE000', '\u{10000}'];
    const preset = { id: str('0'), name: str(' Setup '), baseType: str(' Basketball '),
      columns: { arrayValue: { values: [str(' PTS '), str('PTS')] } },
      isBasketball: bool(true), statDefinitions: { arrayValue: { values: [
        { mapValue: { fields: { label: str('Fixture'), formula: { nullValue: null } } } }
      ] } } };
    const calls = transport((url, i) => reply(url,
      route(url) === path ? doc(path, owned) : i === 1
        ? { documents: [row('0', preset), row('z')], nextPageToken: next }
        : { documents: ids.slice(2).map(id => row(id)) }));
    const result = await request();
    expect(result).toEqual({ sport: 'BaSkEtBaLl', capped: false, options: ids.map(id => ({
      id, name: 'Setup', baseType: id === '0' ? 'Basketball' : null, columns: id === '0' ? ['PTS', 'PTS'] : []
    })) });
    expect(calls.map(({ url }) => route(url))).toEqual([path, configs, configs, path]);
    expect(calls.slice(1, 3).map(({ url }) => Object.fromEntries(url.searchParams))).toEqual([
      { pageSize: '100' }, { pageSize: '98', pageToken: next }
    ]);
    for (const { init } of calls) {
      expect(init).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'error', headers: { 'X-Firebase-AppCheck': 'fixture' } });
      expect(init.signal?.aborted).toBe(true);
    }
    expect(resolvePreferredStatConfigId({ configs: result.options, team: { sport: result.sport } })).toBe('0');
    expect(resolvePreferredStatConfigId({ configs: result.options.slice(0, 2), team: { sport: 'soccer' } })).toBeNull();
    if (provider === 'rest') expect(io.plugin.getIdToken).not.toHaveBeenCalled();
  });

  it.each([
    ['uid owner', owned, { email_verified: false }, null, true],
    ['padded verified admin', { ...other, adminEmails: { arrayValue: { values: [str(' ' + fixtureEmail + ' ')] } } }, {}, null, true],
    ['legacy owner, no uid', { ownerEmail: str(fixtureEmail.toUpperCase()) }, {}, null, true],
    ['legacy owner, blank uid', { ownerId: str(''), ownerEmailLower: str(fixtureEmail) }, {}, null, true],
    ['global admin', other, {}, bool(true), true],
    ['readable parent, stale app admin/coachOf', other, {}, bool(false), false],
    ['unverified matching admin', { ...other, adminEmails: { arrayValue: { values: [str(fixtureEmail)] } } }, { email_verified: 'true' }, bool(false), false],
    ['excess admin padding', { ...other, adminEmails: { arrayValue: { values: [str('  ' + fixtureEmail)] } } }, {}, bool(false), false],
    ['legacy email with canonical owner', { ...other, ownerEmail: str(fixtureEmail) }, {}, bool(false), false],
    ['conflicting legacy emails', { ownerEmail: str(fixtureEmail), ownerEmailLower: str('other@inventory.invalid') }, {}, bool(false), false],
    ['profile flag as string', other, {}, str('true'), false],
    ['missing profile', other, {}, null, false]
  ] as const)('%s uses current team and credential facts', async (_label, teamFields, claims, admin, allowed) => {
    io.plugin.getIdToken.mockResolvedValue({ token: jwt(claims) });
    const calls = transport(url => {
      const key = route(url);
      if (key === path) return reply(url, doc(path, teamFields));
      if (key === configs) return reply(url, {});
      return admin === null ? reply(url, {}, 404) : reply(url, doc('users/' + uid, { isAdmin: admin }));
    });
    const result = request();
    if (allowed) await expect(result).resolves.toMatchObject({ options: [], capped: false });
    else await expect(result).rejects.toThrow(denied);
    const proof = admin !== null || !allowed ? [path, 'users/' + uid] : [path];
    expect(calls.map(({ url }) => route(url))).toEqual(allowed ? [...proof, configs, ...proof] : proof);
  });

  it.each([
    { sub: 'different' }, { user_id: 'different' }, { aud: 'different' }, { exp: 1 }, { iss: 'different' }
  ])('refuses credentials with invalid principal evidence (%j)', async claims => {
    io.plugin.getIdToken.mockResolvedValue({ token: jwt(claims) });
    const calls = transport();
    await expect(request()).rejects.toThrow(denied);
    expect(calls).toHaveLength(0);
  });

  it.each(['lost admin', 'archived', 'sport changed', 'wrong team', 'missing', 'denied'])('rejects fresh team proof failure: %s', async mode => {
    let listed = false;
    const calls = transport(url => {
      if (route(url) === configs) { listed = true; return reply(url, {}); }
      if (route(url) === 'users/' + uid) return reply(url, doc('users/' + uid, { isAdmin: bool(!listed) }));
      if (mode === 'lost admin') return reply(url, doc(path, other));
      if (!listed) return reply(url, doc(path, owned));
      if (mode === 'archived') return reply(url, doc(path, { ...owned, archived: bool(true) }));
      if (mode === 'sport changed') return reply(url, doc(path, { ...owned, sport: str('soccer') }));
      if (mode === 'wrong team') return reply(url, doc(path + '-other', owned));
      return reply(url, {}, mode === 'missing' ? 404 : 403);
    });
    await expect(request()).rejects.toThrow(denied);
    expect(calls.map(({ url }) => route(url))).toEqual(mode === 'lost admin' ?
      [path, 'users/' + uid, configs, path, 'users/' + uid] : [path, configs, path]);
  });

  it.each([0, 1, 99, 100, 101])('bounds the raw window of %s fixtures with shrinking requests', async size => {
    const rows = Array.from({ length: size }, (_, i) => row(String(i).padStart(3, '0')));
    const calls = transport((url, i) => route(url) === path ? reply(url, doc(path, owned)) :
      reply(url, i === 1 ? { documents: rows.slice(0, 99), ...(size > 99 && { nextPageToken: next }) } :
        { documents: rows.slice(99, 100), ...(size > 100 && { nextPageToken: 'unused' }) }));
    const output = await request();
    expect(output.options).toHaveLength(Math.min(size, 100));
    expect(output.capped).toBe(size >= 100);
    expect(calls.filter(({ url }) => route(url) === configs).map(({ url }) => url.searchParams.get('pageSize'))).toEqual(size > 99 ? ['100', '1'] : ['100']);
  });

  it('follows a verified empty page and up to 100 short pages, with a hard budget', async () => {
    const calls = transport((url, i) => reply(url, route(url) === path ? doc(path, owned) :
      { documents: i === 1 ? [] : [row(String(i).padStart(3, '0'))], nextPageToken: 'token-' + i }));
    await expect(request()).rejects.toThrow(denied);
    expect(calls.filter(({ url }) => route(url) === configs)).toHaveLength(100);
    const retry = transport((url, i) => reply(url, route(url) === path ? doc(path, owned) :
      { documents: [row(String(i).padStart(3, '0'))], nextPageToken: 'token-' + i }));
    await expect(request()).resolves.toMatchObject({ capped: true, options: expect.any(Array) });
    expect(retry.filter(({ url }) => route(url) === configs)).toHaveLength(100);
  });

  const validRow = row('b');
  it.each([
    null, [], { documents: null }, { error: {} }, { nextPageToken: null }, { nextPageToken: 3 },
    { nextPageToken: ' padded ' }, { nextPageToken: '' }, { nextPageToken: next },
    { documents: [row('a')] }, { documents: [row('0')] },
    { documents: [{ ...validRow, name: validRow.name.replace(project, 'different') }] },
    { documents: [{ ...validRow, name: validRow.name.replace(team, 'different') }] },
    { documents: [{ ...validRow, updateTime: '2026-02-31T00:00:00.000Z' }] },
    { documents: [row('b', { label: str('Named only by label') })] },
    { documents: [row('b', { name: str('B'), id: str('wrong') })] },
    { documents: [row('b', { name: str('B'), baseType: { referenceValue: 'not-a-null' } })] },
    { documents: [row('b', { name: str('B'), columns: { arrayValue: { values: null } } })] },
    { documents: [row('b', { name: str('B'), columns: { arrayValue: { values: [{ stringValue: 'PTS', booleanValue: true }] } } })] },
    { documents: [row('b', { name: str('B'), statDefinitions: { arrayValue: { values: [{ nullValue: null }] } } })] }
  ])('discards every row after an invalid continuation (%j)', async invalid => {
    const calls = transport((url, i) => reply(url, route(url) === path ? doc(path, owned) :
      i === 1 ? { documents: [row('a')], nextPageToken: next } : invalid));
    await expect(request()).rejects.toThrow(denied);
    expect(calls.map(({ url }) => route(url))).toEqual([path, configs, configs]);
  });

  it.each([100, 101])('validates the cap page, even when no next page is needed (%s rows)', async size => {
    const rows = Array.from({ length: size }, (_, i) => row(String(i).padStart(3, '0')));
    const calls = transport(url => reply(url, route(url) === path ? doc(path, owned) :
      { documents: rows, nextPageToken: 4 }));
    await expect(request()).rejects.toThrow(denied);
    expect(calls).toHaveLength(2);
  });

  it.each(['ok', 'changed claims', 'wrong destination', 'redirect', 'twice', '403', 'bad json', 'network'])('guards 401 resend: %s', async mode => {
    const token = jwt(), renewed = jwt({ exp: Math.floor(Date.now() / 1000) + 7200 });
    io.plugin.getIdToken.mockImplementation(async ({ forceRefresh }) => ({
      token: forceRefresh ? mode === 'changed claims' ? jwt({ email_verified: false }) : renewed : token
    }));
    const calls = transport((url, i, init) => {
      if (route(url) === path) return reply(url, doc(path, owned));
      if (mode === 'network') throw new Error('offline');
      if (mode === 'bad json') return { ...reply(url, {}), json: async () => JSON.parse('invalid') };
      if (mode === 'redirect') return { ...reply(url, {}, 401), redirected: true };
      if (mode === 'wrong destination') return reply(url + '#wrong', {}, 401);
      if (mode === '403') return reply(url, {}, 403);
      if (i === 1 || mode === 'twice') return reply(url, {}, 401);
      expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + renewed });
      return reply(url, {});
    });
    if (mode === 'ok') {
      await expect(request()).resolves.toMatchObject({ options: [] });
      expect(calls.map(({ url }) => route(url))).toEqual([path, configs, configs, path]);
    } else await expect(request()).rejects.toThrow(denied);
    expect(io.plugin.getIdToken.mock.calls.filter(([{ forceRefresh }]) => forceRefresh)).toHaveLength(
      ['ok', 'changed claims', 'twice'].includes(mode) ? 1 : 0
    );
    if (mode === 'changed claims') expect(calls).toHaveLength(2);
  });

  it('uses only the confirmed refreshed bearer on the volatile REST provider', async () => {
    const old = jwt(), fresh = jwt({ exp: Math.floor(Date.now() / 1000) + 7200 });
    nativeSession('rest', old);
    const calls = transport((url, i, init) => {
      if (new URL(url).hostname === 'securetoken.googleapis.com') {
        expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
        return reply(url, { user_id: uid, id_token: fresh, expires_in: '7200' });
      }
      expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + (i < 2 ? old : fresh) });
      if (route(url) === path) return reply(url, doc(path, owned));
      return i === 1 ? reply(url, {}, 401) : reply(url, { documents: [row('0')] });
    });
    await expect(request()).resolves.toMatchObject({ options: [{ id: '0' }] });
    expect(calls.map(({ url }) => route(url))).toEqual([path, configs, '', configs, path]);
    expect(io.plugin.getIdToken).not.toHaveBeenCalled();
  });

  it.each(['token', 'App Check', 'fetch', 'profile'] as const)('retires the native route held at %s', async stage => {
    vi.useFakeTimers();
    const blocked = deferred<never>(), started = deferred<void>();
    const hold = () => { started.resolve(); return blocked.promise; };
    if (stage === 'token') io.plugin.getIdToken.mockImplementationOnce(hold);
    if (stage === 'App Check') io.appCheck.mockImplementationOnce(hold);
    const calls = transport((url, i) => {
      if (stage === 'fetch' && i === 0) return hold();
      if (stage === 'profile' && i === 0) return reply(url, doc(path, other));
      if (stage === 'profile' && i === 1) return hold();
      return route(url) === path ? reply(url, doc(path, owned)) : reply(url, { documents: [row('new')] });
    });
    let generation = Symbol();
    const old = generation;
    const failure = expect(request(() => generation === old)).rejects.toThrow(denied);
    await started.promise;
    generation = Symbol();
    await vi.advanceTimersByTimeAsync(100);
    await failure;
    const before = calls.length;
    await expect(request()).resolves.toMatchObject({ options: [{ id: 'new' }] });
    blocked.reject(Error('retired'));
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map(({ url }) => route(url)).slice(before)).toEqual([path, configs, path]);
    expect(calls).toHaveLength(before + 3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['generation', 'deadline', 'body rejection'] as const)('retires held body and isolates retry: %s', async mode => {
    vi.useFakeTimers();
    const body = deferred<unknown>(), started = deferred<void>();
    let generation = 0;
    const calls = transport((url, i) => {
      if (route(url) === path) return reply(url, doc(path, owned));
      return i === 1 ? { ...reply(url, {}), json: () => { started.resolve(); return body.promise; } } :
        reply(url, { documents: [row('new')] });
    });
    const failure = expect(request(() => generation === 0)).rejects.toThrow(denied);
    await started.promise;
    if (mode === 'deadline') await vi.advanceTimersByTimeAsync(15000);
    else {
      generation++;
      await vi.advanceTimersByTimeAsync(100);
    }
    await failure;
    expect(calls[1].init.signal?.aborted).toBe(true);
    await expect(request(() => generation === (mode === 'deadline' ? 0 : 1))).resolves.toMatchObject({ options: [{ id: 'new' }] });
    if (mode === 'body rejection') body.reject(Error('retired'));
    else body.resolve({ documents: [row('old')], nextPageToken: 'stale' });
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map(({ url }) => route(url))).toEqual([path, configs, path, configs, path]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('verified schedule tracker inventory: SDK route ownership', () => {
  const data = (id: string) => ({ path: configs + '/' + id, id, data: { name: 'Fixture' } });
  beforeEach(() => {
    const token = jwt();
    io.auth.currentUser = { uid, getIdToken: vi.fn(async () => token) };
    io.readDocument.mockResolvedValue({ path, id: team, data: { ownerId: uid, sport: ' Volleyball ' } });
    io.waitWrites.mockResolvedValue(undefined);
  });

  it.each([0, 1, 99, 100])('uses the stored order and exact count for %s rows without the native provider', async count => {
    io.readRows.mockResolvedValue(Array.from({ length: count }, (_, i) => data(String(i).padStart(3, '0'))));
    io.countRows.mockResolvedValue(count === 100 ? 99 : count);
    const report = await request();
    expect(report.options).toHaveLength(count);
    expect(report).toMatchObject({ sport: 'Volleyball', capped: count === 100 });
    expect(io.readDocument.mock.calls).toEqual([[path], [path]]);
    expect(io.countRows.mock.calls).toEqual([[configs, 100, count === 100 ? '099' : undefined]]);
    const [first, before, after] = io.waitWrites.mock.invocationCallOrder;
    expect(io.readDocument.mock.invocationCallOrder[0]).toBeGreaterThan(first);
    expect(io.readRows.mock.invocationCallOrder[0]).toBeGreaterThan(before);
    expect(io.countRows.mock.invocationCallOrder[0]).toBeGreaterThan(after);
    expect(io.plugin.getIdToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['shifted cap', 'rejected SDK', 'wrong count', 'token changed'])('never falls back or returns an empty success: %s', async mode => {
    io.readRows.mockResolvedValue(Array.from({ length: 100 }, (_, i) => data(String(i + 1).padStart(3, '0'))));
    io.countRows.mockResolvedValue(mode === 'shifted cap' ? 100 : '99');
    if (mode === 'rejected SDK') io.readRows.mockRejectedValueOnce(Error('offline'));
    if (mode === 'token changed') vi.mocked(io.auth.currentUser!.getIdToken).mockResolvedValueOnce(jwt({ email_verified: false }));
    await expect(request()).rejects.toThrow(denied);
    if (mode === 'shifted cap') expect(io.countRows.mock.calls).toEqual([[configs, 100, '100']]);
    if (mode === 'token changed') expect(io.readRows).not.toHaveBeenCalled();
    expect(io.plugin.getIdToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['first barrier', 'second barrier', 'query', 'post-list barrier', 'count', 'final team'])('retires a same-UID session held at %s', async stage => {
    vi.useFakeTimers();
    const blocked = deferred<unknown>(), started = deferred<void>();
    const hold = () => { started.resolve(); return blocked.promise; };
    io.readRows.mockResolvedValue([data('new')]);
    io.countRows.mockResolvedValue(1);
    if (stage === 'query') io.readRows.mockImplementationOnce(hold);
    else if (stage === 'count') io.countRows.mockImplementationOnce(hold);
    else if (stage === 'final team') io.readDocument.mockImplementationOnce(io.readDocument.getMockImplementation()!).mockImplementationOnce(hold);
    else {
      if (stage !== 'first barrier') io.waitWrites.mockResolvedValueOnce(undefined);
      if (stage === 'post-list barrier') io.waitWrites.mockResolvedValueOnce(undefined);
      io.waitWrites.mockImplementationOnce(hold);
    }
    const failed = expect(request()).rejects.toThrow(denied);
    await started.promise;
    io.auth.currentUser = { uid, getIdToken: vi.fn(async () => jwt()) };
    await vi.advanceTimersByTimeAsync(100);
    await failed;
    await expect(request()).resolves.toMatchObject({ options: [{ id: 'new' }] });
    const calls = [io.readDocument.mock.calls.length, io.readRows.mock.calls.length, io.countRows.mock.calls.length];
    blocked.reject(Error('retired'));
    await vi.advanceTimersByTimeAsync(1);
    expect([io.readDocument.mock.calls.length, io.readRows.mock.calls.length, io.countRows.mock.calls.length]).toEqual(calls);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
