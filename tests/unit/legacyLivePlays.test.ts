import { expect, it, vi } from 'vitest';
import { fixture } from './livePlaysFixture';
import { nativeFixture, user as nativeUser } from './livePlaysNativeFixture';
import { openLegacyLivePlays, type LegacyLivePlaysState } from '../../apps/app/src/lib/adapters/legacyLivePlays';

it('retires synchronous scope loss before sampling and disposes a late subscription once', () => {
  const release = vi.fn(), getBindings = vi.fn(), capturePacketSession = vi.fn();
  const states: LegacyLivePlaysState[] = [];
  const reader = openLegacyLivePlays({
    scope: { uid: 'u', teamId: 't', gameId: 'g', configId: 'c' },
    getBindings, capturePacketSession, assertPacketSession: vi.fn(),
    isCurrent: () => true,
    subscribeScopeLoss(notify) { notify(); return release; },
    emit: state => states.push(state)
  });
  reader.reload();
  reader.close();
  reader.close();
  expect(states.map(s => s.kind)).toEqual(['unavailable']);
  expect(Object.isFrozen(states[0].scope)).toBe(true);
  expect(getBindings).not.toHaveBeenCalled();
  expect(capturePacketSession).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
});

it('refuses unpaired bindings before touching identity and cannot restart after idle scope loss', async () => {
  const f = fixture();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { protocol: 'http:', hostname: 'fixture' } }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('navigator', { onLine: true });
  const states: LegacyLivePlaysState[] = [];
  let loss = () => {};
  const capturePacketSession = vi.fn();
  const getBindings = vi.fn(() => ({ ...f.owner.bindings, onSnapshot: vi.fn() }));
  const reader = openLegacyLivePlays({
    scope: f.context.scope, getBindings, capturePacketSession, assertPacketSession: vi.fn(),
    isCurrent: () => true, subscribeScopeLoss(notify) { loss = notify; return () => {}; },
    emit: state => states.push(state)
  });
  try {
    await vi.waitFor(() => expect(states.map(s => s.kind)).toEqual(['loading', 'unavailable']));
    expect(capturePacketSession).not.toHaveBeenCalled();
    loss();
    expect(states.map(s => s.kind)).toEqual(['loading', 'unavailable', 'unavailable']);
    expect(states.map(s => s.revision)).toEqual([1, 2, 3]);
    const samples = getBindings.mock.calls.length;
    reader.reload();
    expect(getBindings).toHaveBeenCalledTimes(samples);
  } finally {
    reader.close();
    vi.unstubAllGlobals();
    await f.dispose();
  }
});

async function harness(run: (h: ReturnType<typeof controls>) => Promise<void>) {
  const sdk = await import('@legacy/vendor/firebase-firestore.js');
  const f = fixture();
  f.data.game.date = Date.now();
  await f.auth.authStateReady();
  const authSdk = await import('@legacy/vendor/firebase-auth.js');
  const realOps = { get: sdk.getDocFromServer, listen: sdk.onSnapshot, page: sdk.getDocsFromServer };
  function controls() {
    const browser = Object.assign(new EventTarget(), { location: { protocol: 'http:', hostname: 'fixture' } });
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const network = { onLine: true };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('document', document);
    vi.stubGlobal('navigator', network);
    const states: LegacyLivePlaysState[] = [];
    const latest = () => states.at(-1);
    const uid = f.context.scope.uid;
    const token = () => ({ expirationTime: new Date(Date.now() + 60_000).toISOString(), claims: { sub: uid, email_verified: false } });
    const user = { uid, email: null as string | null, emailVerified: false, getIdTokenResult: vi.fn(async () => token()) };
    vi.spyOn(authSdk, 'getIdTokenResult').mockImplementation((current, force) => current.getIdTokenResult(force));
    f.auth.currentUser = user;
    let notifyToken = (_value: unknown) => {};
    let failToken = () => {};
    const tokenStop = vi.fn();
    f.auth.onIdTokenChanged = (next: typeof notifyToken, fail: typeof failToken) => {
      notifyToken = next;
      failToken = fail;
      queueMicrotask(() => next(f.auth.currentUser));
      return tokenStop;
    };

    type Sink = { next: (s: unknown) => void; fail: () => void; stop: ReturnType<typeof vi.fn> };
    const observers = new Map<string, Sink>();
    let page = f.feed();
    const key = (target: { path?: string; _query?: { explicitOrderBy: { dir: string }[] } }) =>
      Object.entries(f.paths).find(([, path]) => target.path === path)?.[0] ??
      (target._query?.explicitOrderBy[0].dir === 'desc' ? 'page' : 'membership');
    const read = (name: string) => ({ ...f.authorities(), ...page })[name as keyof ReturnType<typeof f.authorities>];
    const listen = vi.spyOn(sdk, 'onSnapshot').mockImplementation((target, _options, next, fail) => {
      const name = key(target);
      const stop = vi.fn(() => { if (observers.get(name)?.stop === stop) observers.delete(name); });
      expect(observers.has(name), name).toBe(false);
      observers.set(name, { next, fail, stop });
      queueMicrotask(() => next(read(name)));
      return stop;
    });
    const docGet = vi.spyOn(sdk, 'getDocFromServer').mockImplementation(async target => read(key(target)));
    const feedGet = vi.spyOn(sdk, 'getDocsFromServer').mockImplementation(async target => read(key(target)));
    const paired = { ...f.owner.bindings, onSnapshot: listen };
    const bound = vi.fn<() => typeof paired | undefined>(() => paired);
    const binding = bindOwnerWithListener(f.owner.owner, listen);
    let loss = () => {};
    const capturePacketSession = vi.fn(() => ({ uid, sdk: f.auth.currentUser, provider: undefined, epoch: 0, generation: 0 }));
    const assertPacketSession = vi.fn();
    const reader = openLegacyLivePlays({
      scope: f.context.scope,
      getBindings: bound,
      capturePacketSession, assertPacketSession,
      isCurrent: () => true,
      subscribeScopeLoss(notify) { loss = notify; return () => {}; },
      emit: state => states.push(state)
    });
    const check = (state: unknown) => vi.waitFor(() => expect(latest()).toMatchObject(state), { timeout: 700 });
    return {
      f, reader, states, latest, check, listen, tokenStop, user, token, capturePacketSession, assertPacketSession,
      docGet, feedGet, observers, network, document, browser, bound, paired,
      notifyToken: () => notifyToken(f.auth.currentUser), failToken: () => failToken(),
      loss: () => loss(),
      page: (value: typeof page) => { page = value; },
      send: (name: string, value = read(name)) => observers.get(name)?.next(value),
      close() { reader.close(); binding(); }
    };
  }
  function bindOwnerWithListener(owner: Record<string, unknown>, listener: typeof sdk.onSnapshot) {
    // Keep the published tuple identical to this local SDK namespace.
    const previous = owner.onSnapshot;
    owner.onSnapshot = listener;
    return () => { owner.onSnapshot = previous; };
  }
  const h = controls();
  try { await run(h); }
  finally {
    h.close();
    vi.restoreAllMocks();
    expect(sdk.getDocFromServer).toBe(realOps.get);
    expect(sdk.getDocsFromServer).toBe(realOps.page);
    expect(sdk.onSnapshot).toBe(realOps.listen);
    vi.unstubAllGlobals();
    vi.useRealTimers();
    await f.dispose();
  }
}

it('reconfirms both feed targets, drops membership at 20, and refuses an untimed insert after shrinking', async () => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    await h.check({ kind: 'evidence', evidence: { complete: true, rows: [] } });
    expect(h.docGet.mock.calls.map(([r]) => r.path)).toEqual(
      ['user', 'team', 'config', 'game', 'game', 'user', 'team', 'config'].map(key => h.f.paths[key as keyof typeof h.f.paths])
    );
    expect(h.feedGet).toHaveBeenCalledTimes(2);
    expect(h.observers.size).toBe(6);
    const previousMembership = h.observers.get('membership')!;
    const rows = Array.from({ length: 20 }, (_, i) => h.f.row(String(19 - i).padStart(2, '0'), { id: 'duplicate' }));
    h.page(h.f.feed(rows));
    h.send('page');
    expect(h.latest()?.kind).toBe('loading');
    await h.check({ kind: 'evidence', evidence: { complete: false, rows: [...rows].reverse().map(row => ({ id: row.id })) } });
    expect(previousMembership.stop).toHaveBeenCalledTimes(1);
    previousMembership.fail();
    expect(h.latest()?.kind).toBe('evidence');
    rows.shift();
    h.page(h.f.feed(rows));
    h.send('page');
    await h.check({ kind: 'evidence', evidence: { complete: true } });
    expect(h.observers.size).toBe(6);
    h.page(h.f.feed(rows, [...rows, h.f.row('untimed')]));
    h.send('membership');
    expect(h.latest()?.kind).toBe('loading');
    await h.check({ kind: 'unavailable' });
    expect(h.observers.size).toBe(4);
    h.close();
    expect(h.observers.size).toBe(0);
    expect(h.tokenStop).toHaveBeenCalledTimes(1);
  });
});

it.each(['resolve', 'reject'])('cannot act on a late authority read that will %s after reload', async outcome => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    await h.check({ kind: 'evidence' });
    let settle!: () => void;
    h.docGet.mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle = outcome === 'resolve' ? () => resolve(h.f.authorities().user) : () => reject(Error('retired'));
    }));
    h.reader.reload();
    await vi.waitFor(() => expect(settle).toBeTypeOf('function'));
    h.reader.reload();
    await h.check({ kind: 'evidence' });
    const before = [h.states.length, h.docGet.mock.calls.length, h.feedGet.mock.calls.length];
    settle();
    await Promise.resolve();
    await Promise.resolve();
    expect([h.states.length, h.docGet.mock.calls.length, h.feedGet.mock.calls.length]).toEqual(before);
    h.loss();
    expect(h.latest()?.kind).toBe('unavailable');
    expect(h.observers.size).toBe(0);
  });
});

it('withdraws on identity loss, offline and hidden separately; retries only when allowed', async () => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    await h.check({ kind: 'evidence' });
    h.network.onLine = false;
    h.browser.dispatchEvent(new Event('offline'));
    expect(h.latest()?.kind).toBe('unavailable');
    expect(h.observers.size).toBe(0);
    h.document.visibilityState = 'hidden';
    h.network.onLine = true;
    h.browser.dispatchEvent(new Event('online'));
    expect(h.latest()?.kind).toBe('unavailable');
    h.document.visibilityState = 'visible';
    h.document.dispatchEvent(new Event('visibilitychange'));
    await h.check({ kind: 'evidence' });
    h.f.auth.currentUser = { ...h.user };
    h.user.getIdTokenResult.mockResolvedValueOnce({ ...h.token(), claims: { sub: 'different', email_verified: false } });
    h.notifyToken();
    expect(h.latest()?.kind).toBe('loading');
    const count = h.docGet.mock.calls.length;
    await h.check({ kind: 'unavailable' });
    expect(h.docGet).toHaveBeenCalledTimes(count);
    h.failToken();
    expect(h.tokenStop).toHaveBeenCalledTimes(1);
    h.reader.reload();
    await h.check({ kind: 'evidence' });
  });
});

it('can explicitly retry a refused unpaired open, but never accepts a different tuple', async () => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    h.bound.mockReturnValue(undefined);
    await h.check({ kind: 'unavailable' });
    expect(h.capturePacketSession).not.toHaveBeenCalled();
    expect(h.listen).not.toHaveBeenCalled();
    h.bound.mockReturnValue(h.paired);
    h.reader.reload();
    await h.check({ kind: 'evidence' });
    expect(h.states.map(s => s.kind)).toEqual(['loading', 'unavailable', 'loading', 'evidence']);
    const calls = h.docGet.mock.calls.length;
    for (const field of Object.keys(h.paired)) {
      h.bound.mockReturnValue({ ...h.paired, [field]: {} });
      h.reader.reload();
      await h.check({ kind: 'unavailable' });
      expect(h.observers.size).toBe(0);
      expect(h.docGet).toHaveBeenCalledTimes(calls);
    }
  });
});

it.each([
  ['ordered get', 'feed', 0], ['membership get', 'feed', 1],
  ['before game', 'doc', 3], ['after game', 'doc', 4],
  ['after config', 'doc', 7]
] as const)('scope loss retires a reached %s before settlement', async (_, source, index) => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    await h.check({ kind: 'evidence' });
    const operation = source === 'feed' ? h.feedGet : h.docGet;
    const original = operation.getMockImplementation()!;
    let remaining = index;
    let reject!: (reason: Error) => void;
    operation.mockImplementation((...args) => {
      if (remaining-- !== 0) return original(...args);
      return new Promise((_resolve, rejectRead) => { reject = rejectRead; });
    });
    h.reader.reload();
    await vi.waitFor(() => expect(reject).toBeTypeOf('function'));
    h.loss();
    expect(h.latest()?.kind).toBe('unavailable');
    expect(h.observers.size).toBe(0);
    const before = [h.states.length, h.docGet.mock.calls.length, h.feedGet.mock.calls.length];
    reject(Error('retired test read'));
    h.reader.reload();
    await Promise.resolve();
    await Promise.resolve();
    expect([h.states.length, h.docGet.mock.calls.length, h.feedGet.mock.calls.length]).toEqual(before);
  });
});

it.each(['age', 'token'] as const)('withdraws at idle %s expiry without delivery', async kind => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await harness(async h => {
    const now = Date.now();
    h.f.data.game.date = kind === 'age' ? now - 259_200_000 + 1000 : now;
    if (kind === 'token') h.user.getIdTokenResult.mockResolvedValue({
      ...h.token(), expirationTime: new Date(now + 1000).toISOString()
    });
    await h.check({ kind: 'evidence' });
    await vi.advanceTimersByTimeAsync(now + 999 - Date.now());
    expect(h.latest()?.kind).toBe('evidence');
    await vi.advanceTimersByTimeAsync(kind === 'age' ? 2 : 1);
    expect(h.latest()?.kind).toBe('unavailable');
    expect(h.observers.size).toBe(0);
  });
});

it('does not extend a stalled load deadline with game or token churn', async () => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    await h.check({ kind: 'evidence' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let held = 0;
    const start = Date.now();
    h.docGet.mockImplementation(() => { held++; return new Promise(() => {}); });
    h.reader.reload();
    await vi.advanceTimersByTimeAsync(1000);
    expect(held).toBe(1);
    h.f.data.game = { ...h.f.data.game, homeScore: 1 };
    h.send('game');
    await vi.advanceTimersByTimeAsync(4000);
    expect(held).toBe(2);
    h.notifyToken();
    await vi.advanceTimersByTimeAsync(start + 9999 - Date.now());
    expect(held).toBe(3);
    expect(h.latest()?.kind).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    expect(h.latest()?.kind).toBe('unavailable');
    expect(h.states.map(s => s.kind)).toEqual(['loading', 'evidence', 'loading', 'unavailable']);
    await vi.advanceTimersByTimeAsync(4000);
    expect(held).toBe(3);
  });
});

it.each(['age', 'token'] as const)('retires retained watches at %s expiry during a stalled feed refresh', async kind => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await harness(async h => {
    const now = Date.now();
    h.f.data.game.date = kind === 'age' ? now - 259_200_000 + 1000 : now;
    if (kind === 'token') h.user.getIdTokenResult.mockResolvedValue({
      ...h.token(), expirationTime: new Date(now + 1000).toISOString()
    });
    await h.check({ kind: 'evidence' });
    let settle!: () => void;
    h.user.getIdTokenResult.mockImplementationOnce(() => new Promise(resolve => {
      settle = () => resolve(h.token());
    }));
    h.page(h.f.feed([h.f.row('late')]));
    h.send('page');
    await vi.advanceTimersByTimeAsync(0);
    expect(settle).toBeTypeOf('function');
    expect(h.latest()?.kind).toBe('loading');
    expect(h.observers.size).toBe(6);
    await vi.advanceTimersByTimeAsync(now + 1001 - Date.now());
    expect(h.states.map(s => s.kind)).toEqual(['loading', 'evidence', 'loading', 'unavailable']);
    expect(h.observers.size).toBe(0);
    const calls = h.docGet.mock.calls.length;
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.docGet.mock.calls).toHaveLength(calls);
    expect(h.latest()?.kind).toBe('unavailable');
  });
});

it.each(['reject', 'mismatch'] as const)('retires all targets after final token %s and recovers on identity delivery', async outcome => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    h.user.getIdTokenResult.mockResolvedValueOnce(h.token());
    if (outcome === 'reject') h.user.getIdTokenResult.mockRejectedValueOnce(Error('test token rejection'));
    else h.user.getIdTokenResult.mockResolvedValueOnce({ ...h.token(), claims: { sub: 'different', email_verified: false } });
    await h.check({ kind: 'unavailable' });
    expect(h.feedGet).toHaveBeenCalledTimes(2);
    expect(h.observers.size).toBe(0);
    expect(h.tokenStop).not.toHaveBeenCalled();
    h.notifyToken();
    await h.check({ kind: 'evidence' });
    expect(h.observers.size).toBe(6);
  });
});

it.each(['close', 'reload'] as const)('honors reentrant %s during terminal feed cleanup', async action => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    await h.check({ kind: 'evidence' });
    const page = h.observers.get('page')!;
    const membership = h.observers.get('membership')!;
    const stop = page.stop.getMockImplementation()!;
    page.stop.mockImplementation(() => { stop(); h.reader[action](); });
    membership.fail();
    if (action === 'reload') await h.check({ kind: 'evidence', revision: 4 });
    expect(h.states.map(s => s.kind)).toEqual(action === 'close'
      ? ['loading', 'evidence'] : ['loading', 'evidence', 'loading', 'evidence']);
    expect(h.observers.size).toBe(action === 'close' ? 0 : 6);
    expect(page.stop).toHaveBeenCalledTimes(1);
    expect(membership.stop).toHaveBeenCalledTimes(1);
  });
});

it('reopens on the first reconfirmed authority snapshot after a timeout', async () => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    await h.check({ kind: 'evidence' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    h.send('game', { metadata: { fromCache: true, hasPendingWrites: false } });
    await vi.advanceTimersByTimeAsync(10_001);
    expect(h.latest()?.kind).toBe('unavailable');
    expect(h.observers.size).toBe(4);
    h.f.data.game = { ...h.f.data.game, homeScore: 5 };
    h.send('game');
    expect(h.latest()?.kind).toBe('loading');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.states.map(s => s.kind)).toEqual(['loading', 'evidence', 'loading', 'unavailable', 'loading', 'evidence']);
    expect(h.observers.size).toBe(6);
  });
});

it.each(['email', 'emailVerified'] as const)('withdraws on an identical snapshot after in-place %s drift', async field => {
  await harness(async h => {
    await h.check({ kind: 'evidence' });
    if (field === 'email') h.user.email = 'changed@example.invalid';
    else h.user.emailVerified = true;
    h.send('game');
    expect(h.latest()?.kind).toBe('unavailable');
    expect(h.observers.size).toBe(0);
    h.user.email = null;
    h.user.emailVerified = false;
    h.notifyToken();
    await h.check({ kind: 'evidence' });
  });
});

it.each(['read success', 'read rejection', 'deadline', 'listener error'] as const)(
  'retires all watches when identity drifts before %s', async boundary => {
    await harness(async h => {
      await h.check({ kind: 'evidence' });
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      let settle!: () => void;
      if (boundary !== 'listener error') {
        const original = h.docGet.getMockImplementation()!;
        h.docGet.mockImplementationOnce(target => new Promise((resolve, reject) => {
          settle = () => boundary === 'read rejection' ? reject(Error('test get rejection')) : resolve(original(target));
        }));
        h.page(h.f.feed([h.f.row('refresh')]));
        h.send('page');
        await vi.advanceTimersByTimeAsync(0);
        expect(settle).toBeTypeOf('function');
        expect(h.observers.size).toBe(6);
      }
      if (boundary.startsWith('read')) {
        h.user.email = 'changed@example.invalid';
        settle();
        await vi.advanceTimersByTimeAsync(0);
      } else {
        h.f.auth.currentUser = { ...h.user };
        if (boundary === 'deadline') await vi.advanceTimersByTimeAsync(10_001);
        else h.observers.get('membership')!.fail();
      }
      expect(h.latest()?.kind).toBe('unavailable');
      expect(h.observers.size).toBe(0);
      h.f.auth.currentUser = h.user;
      h.user.email = null;
      h.notifyToken();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.latest()?.kind).toBe('evidence');
      expect(h.observers.size).toBe(6);
      if (boundary === 'deadline') {
        const count = h.docGet.mock.calls.length;
        settle();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.docGet.mock.calls).toHaveLength(count);
        expect(h.latest()?.kind).toBe('evidence');
      }
    });
  }
);

it.each([
  ['offline', 'listener error'],
  ['hidden', 'listener error'],
  ['offline', 'deadline with late success'],
  ['hidden', 'deadline with late rejection']
] as const)('retires all watches while %s before browser notification on %s', async (environment, boundary) => {
  await harness(async h => {
    await h.check({ kind: 'evidence' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const retired = [...h.observers.values()];
    expect(retired).toHaveLength(6);
    const original = h.docGet.getMockImplementation()!;
    let settle: (() => void) | undefined;
    if (boundary !== 'listener error') {
      h.docGet.mockImplementationOnce(target => new Promise((resolve, reject) => {
        settle = () => boundary === 'deadline with late rejection' ? reject(Error('late get rejection')) : resolve(original(target));
      }));
      h.page(h.f.feed([h.f.row('refresh')]));
      h.send('page');
      await vi.advanceTimersByTimeAsync(0);
      expect(settle).toBeTypeOf('function');
    }

    if (environment === 'offline') h.network.onLine = false;
    else h.document.visibilityState = 'hidden';
    if (boundary === 'listener error') h.observers.get('membership')!.fail();
    else await vi.advanceTimersByTimeAsync(10_001);

    expect(h.latest()).toEqual({ kind: 'unavailable', revision: h.states.length, scope: h.f.context.scope });
    expect([...h.observers.keys()]).toEqual([]);
    for (const observer of retired) expect(observer.stop).toHaveBeenCalledTimes(1);
    expect(h.tokenStop).not.toHaveBeenCalled();

    const reads = h.docGet.mock.calls.length;
    if (environment === 'offline') {
      h.network.onLine = true;
      h.browser.dispatchEvent(new Event('online'));
    } else {
      h.document.visibilityState = 'visible';
      h.document.dispatchEvent(new Event('visibilitychange'));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(h.latest()?.kind).toBe('evidence');
    expect(h.observers.size).toBe(6);
    expect(h.docGet).toHaveBeenCalledTimes(reads + 8);

    const recovered = h.latest();
    for (const observer of retired) observer.fail();
    settle?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.latest()).toBe(recovered);
    expect(h.observers.size).toBe(6);
    expect(h.docGet).toHaveBeenCalledTimes(reads + 8);
  });
});

it.each(['deadline', 'offline', 'hidden', 'reload', 'registration rejection'] as const)(
  'retires a partial native registration on %s without touching recovery or unrelated handles', async boundary => {
    await harness(async h => {
      await h.check({ kind: 'evidence' });
      const device = nativeFixture();
      Object.assign(device.host, { location: { protocol: 'https:', hostname: 'localhost' } });
      device.bridge();
      device.currentUser = { user: { ...nativeUser, uid: h.user.uid, emailVerified: false, email: null } };
      device.claims = { expirationTime: Date.now() + 60_000, claims: { sub: h.user.uid, email_verified: false } };
      const send = device.cap.nativeCallback.bind(device.cap);
      const unrelated = send('App', 'addListener', { eventName: 'appStateChange' }, () => {});
      let held = false;
      let finish!: () => void;
      let late: string | undefined;
      device.cap.nativeCallback = (...args: Parameters<typeof send>) => {
        if (!held && args[1] === 'addListener' && args[2].eventName === 'authStateChange') {
          held = true;
          if (boundary !== 'registration rejection') late = send(...args);
          return new Promise((resolve, reject) => {
            finish = () => boundary === 'registration rejection' ? reject(Error('test registration rejection')) : resolve(late);
          });
        }
        return send(...args);
      };
      const removed = (id: string) => device.calls.filter(call => call.methodName === 'removeListener' && call.options.callbackId === id);
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      h.reader.reload();
      await vi.advanceTimersByTimeAsync(0);
      expect(finish).toBeTypeOf('function');
      const acquired = [...device.owned.keys()].find(id => id !== unrelated && id !== late)!;
      expect(acquired).toBeDefined();
      if (boundary === 'deadline') await vi.advanceTimersByTimeAsync(10_001);
      else if (boundary === 'reload') h.reader.reload();
      else if (boundary === 'offline') {
        h.network.onLine = false;
        h.browser.dispatchEvent(new Event('offline'));
      } else if (boundary === 'hidden') {
        h.document.visibilityState = 'hidden';
        h.document.dispatchEvent(new Event('visibilitychange'));
      } else {
        finish();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(removed(acquired)).toHaveLength(1);
      expect(device.owned.has(unrelated)).toBe(true);
      if (boundary !== 'reload') {
        expect(h.latest()?.kind).toBe('unavailable');
        expect(h.observers.size).toBe(0);
        h.network.onLine = true;
        h.document.visibilityState = 'visible';
        h.reader.reload();
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(h.latest()?.kind).toBe('evidence');
      expect(device.owned.size).toBe(late ? 5 : 4);
      if (late) {
        const states = h.states.length;
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(removed(late)).toHaveLength(1);
        expect(h.states).toHaveLength(states);
      }
      expect(device.owned.size).toBe(4);
      h.reader.close();
      expect([...device.owned.keys()]).toEqual([unrelated]);
      expect(removed(acquired)).toHaveLength(1);
      if (late) expect(removed(late)).toHaveLength(1);
    });
  }
);

it.each(['android', 'ios'] as const)('requires native %s bridge identity and resamples on activity change', async platform => {
  await harness(async h => {
    h.f.data.game.date = Date.now();
    const device = nativeFixture(platform);
    Object.assign(device.host, {
      location: { protocol: platform === 'android' ? 'https:' : 'capacitor:', hostname: 'localhost' },
      addEventListener: h.browser.addEventListener.bind(h.browser),
      removeEventListener: h.browser.removeEventListener.bind(h.browser)
    });
    await h.check({ kind: 'unavailable' });
    expect(h.listen).not.toHaveBeenCalled();
    device.bridge();
    const nativeOwner = { ...nativeUser, uid: h.user.uid, emailVerified: false, email: null };
    device.currentUser = { user: nativeOwner };
    device.claims = { expirationTime: Date.now() + 60_000, claims: { sub: h.user.uid, email_verified: false } };
    h.reader.reload();
    await h.check({ kind: 'evidence' });
    expect(device.owned.size).toBe(3);
    const notify = (name: string) => {
      const listener = [...device.owned.values()].find(call => call.options.eventName === name)!;
      device.reply(listener, {});
    };
    device.state = { isActive: false };
    notify('appStateChange');
    expect(h.latest()?.kind).toBe('loading');
    await h.check({ kind: 'unavailable' });
    const count = h.docGet.mock.calls.length;
    expect(h.observers.size).toBe(0);
    device.state = { isActive: true };
    device.currentUser = { user: nativeUser };
    notify('appStateChange');
    await h.check({ kind: 'unavailable' });
    expect(h.docGet).toHaveBeenCalledTimes(count);
    device.currentUser = { user: nativeOwner };
    notify('authStateChange');
    await h.check({ kind: 'evidence' });
    h.reader.close();
    expect(device.owned.size).toBe(0);
  });
});

it.skipIf(process.env.LIVE_PLAYS_AUTH_SMOKE !== '1')('confirms and retires a real Auth and Firestore emulator session', async () => {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const dbHost = process.env.FIRESTORE_EMULATOR_HOST;
  const projectId = 'demo-live-plays';
  expect(process.env.GCLOUD_PROJECT).toBe(projectId);
  for (const endpoint of [authHost, dbHost, process.env.FIREBASE_EMULATOR_HUB]) {
    expect(endpoint).toMatch(/^127\.0\.0\.1:\d+$/);
  }

  const { randomUUID } = await import('node:crypto');
  const { JSDOM } = await import('jsdom');
  const apps = await import('@legacy/vendor/firebase-app.js');
  const authSdk = await import('@legacy/vendor/firebase-auth.js');
  const sdk = await import('@legacy/vendor/firebase-firestore.js');
  const adminSdk = await import('firebase/firestore');
  const { initializeTestEnvironment } = await import('@firebase/rules-unit-testing');
  const { bindOwner } = await import('./livePlaysFixture');
  const suffix = randomUUID();
  const email = [suffix, 'fixture.invalid'].join('@');
  const password = 'emulator-only-password';
  const teamId = `classic-${suffix}`;
  const gameId = 'game', configId = 'volleyball';
  const team = `teams/${teamId}`, game = `${team}/games/${gameId}`, config = `${team}/statTrackerConfigs/${configId}`;
  const port = Number(dbHost!.split(':')[1]);
  const env = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port } });
  const dom = new JSDOM('', { url: 'http://127.0.0.1' });
  const created: string[] = [];
  let cleanup: (() => void) | undefined;
  let reader: ReturnType<typeof openLegacyLivePlays> | undefined;
  const app = apps.initializeApp({ projectId, apiKey: 'emulator-only' });
  const auth = authSdk.initializeAuth(app, { persistence: authSdk.inMemoryPersistence });
  const db = sdk.initializeFirestore(app, { experimentalForceLongPolling: true });
  try {
    vi.stubGlobal('XMLHttpRequest', dom.window.XMLHttpRequest);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('navigator', dom.window.navigator);
    Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'visible' });
    authSdk.connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
    sdk.connectFirestoreEmulator(db, '127.0.0.1', port);
    const { user } = await authSdk.createUserWithEmailAndPassword(auth, email, password);
    const uid: string = user.uid;
    const binding = bindOwner(db, auth);
    cleanup = binding.restore;
    vi.doMock('../../apps/app/src/lib/firebaseAuthRuntime', () => ({ ...authSdk, auth }));
    vi.doMock('@legacy/firebase.js', () => binding.bindings);
    const { openStandardLivePlays } = await import('../../apps/app/src/lib/adapters/legacyLivePlaysHost');
    const { isLivePlaysCandidate, livePlaysCandidateHints } = await import('../../apps/app/src/lib/adapters/livePlaysEligibility');
    expect(isLivePlaysCandidate('volleyball', { baseType: 'basketball' })).toBe(true);
    async function create(path: string, fields: Record<string, unknown>) {
      await env.withSecurityRulesDisabled(async (ctx) => {
        const store = ctx.firestore();
        const ref = adminSdk.doc(store, path);
        await adminSdk.runTransaction(store, async tx => {
          expect((await tx.get(ref)).exists()).toBe(false);
          tx.set(ref, fields);
        });
        created.push(path);
      });
    }
    await create(team, { ownerId: uid, isPublic: false });
    await create(config, {});
    await create(game, { sport: 'volleyball', date: Date.now(), statTrackerConfigId: configId, liveStatus: 'live' });

    const candidate = livePlaysCandidateHints(
      { uid, email, emailVerified: user.emailVerified, displayName: '', roles: [] },
      { ownerId: uid, sport: 'basketball' }, { id: gameId, livePlaysSportHint: 'volleyball' }, new Date()
    );
    expect(candidate).toEqual({ livePlaysManagerHint: true, livePlaysSportHint: 'volleyball' });
    let loss = () => {};
    const states: LegacyLivePlaysState[] = [];
    reader = openStandardLivePlays({
      scope: { uid, teamId, gameId, configId },
      isCurrent: () => true,
      subscribeScopeLoss(notify) { loss = notify; return () => {}; },
      emit: state => states.push(state)
    });
    const latest = () => states.at(-1);
    const check = (state: unknown) => vi.waitFor(() => expect(latest()).toMatchObject(state), { timeout: 9000 });
    await check({ kind: 'evidence', evidence: { complete: true, rows: [] } });

    await create(`${game}/liveEvents/late`, { type: 'volleyball', createdAt: adminSdk.Timestamp.now() });
    await check({ kind: 'evidence', evidence: { complete: true, rows: [{ id: 'late', origin: 'unproven' }] } });
    expect(states.map(state => state.kind)).toEqual(['loading', 'evidence', 'loading', 'evidence']);
    await authSdk.signOut(auth);
    await check({ kind: 'unavailable' });
    await authSdk.signInWithEmailAndPassword(auth, email, password);
    reader.reload();
    await check({ kind: 'evidence' });
    loss();
    expect(latest()).toEqual({ kind: 'unavailable', scope: { uid, teamId, gameId, configId }, revision: states.length });
    reader.reload();
    expect(latest()?.kind).toBe('unavailable');

    // The mounted app owns the scope independently of SDK auth delivery.
    reader.close();
    const { createElement } = await import('react');
    const { HashRouter } = await import('react-router-dom');
    const { act, renderHook } = await import('@testing-library/react/pure');
    const { setLivePlaysAppUid } = await import('../../apps/app/src/lib/livePlaysScope');
    const { useStandardLivePlays } = await import('../../apps/app/src/lib/useStandardLivePlays');
    dom.window.history.replaceState({}, '', '#/schedule/synthetic/fixture/track');
    const scope = { uid, teamId, gameId, configId };
    setLivePlaysAppUid(uid);
    const mounted = renderHook(useStandardLivePlays, {
      wrapper: ({ children }) => createElement(HashRouter, null, children)
    });
    try {
      act(() => mounted.result.current.open(scope));
      await vi.waitFor(() => expect(mounted.result.current.state?.kind).toBe('evidence'), { timeout: 9000 });
      act(() => {
        setLivePlaysAppUid('replacement-account');
        setLivePlaysAppUid(uid);
      });
      expect(auth.currentUser?.uid).toBe(uid);
      expect(mounted.result.current.state).toBeUndefined();
      expect(mounted.result.current.lost).toBe(true);
      act(() => mounted.result.current.back());
      expect(mounted.result.current.showing).toBe(false);
      act(() => mounted.result.current.open(scope));
      await vi.waitFor(() => expect(mounted.result.current.state?.kind).toBe('evidence'), { timeout: 9000 });
      // Change the URL without a hashchange event or SDK notification.
      dom.window.history.pushState({}, '', '#/schedule/synthetic/different/track');
      act(() => mounted.result.current.reload());
      act(() => dom.window.dispatchEvent(new dom.window.Event('popstate')));
      expect(mounted.result.current.state).toBeUndefined();
    } finally {
      mounted.unmount();
      setLivePlaysAppUid(null);
    }
  } finally {
    reader?.close();
    cleanup?.();
    vi.doUnmock('@legacy/firebase.js');
    vi.doUnmock('../../apps/app/src/lib/firebaseAuthRuntime');
    try {
      if (!auth.currentUser) await authSdk.signInWithEmailAndPassword(auth, email, password).catch(() => {});
      if (auth.currentUser) await authSdk.deleteUser(auth.currentUser);
    } finally {
      try {
        await env.withSecurityRulesDisabled(async ctx => {
          for (const path of created.reverse()) await adminSdk.deleteDoc(adminSdk.doc(ctx.firestore(), path));
        });
      } finally {
        await env.cleanup();
        await sdk.terminate(db);
        await apps.deleteApp(app);
        dom.window.close();
        vi.unstubAllGlobals();
      }
    }
  }
}, 75_000);
