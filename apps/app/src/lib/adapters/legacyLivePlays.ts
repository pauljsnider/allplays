import { getIdTokenResult, onIdTokenChanged } from '@legacy/vendor/firebase-auth.js';
import * as sdk from '@legacy/vendor/firebase-firestore.js';
import type { capturePacketSession, assertPacketSession, PacketSession } from '../authService';
import { isNativeRuntime } from '../nativeRuntime';
import { createLegacyLivePlaysNative } from './legacyLivePlaysNative';
import {
  preflightLegacyLivePlays,
  admitLegacyLivePlays,
  finishLegacyLivePlays,
  type LegacyLivePlaysContext
} from './legacyLivePlaysEvidence';

type Scope = LegacyLivePlaysContext['scope'];
type Evidence = NonNullable<ReturnType<typeof finishLegacyLivePlays>>;
type State = { scope: Scope; revision: number };
export type LegacyLivePlaysState = State & ({ kind: 'loading' | 'unavailable' } | { kind: 'evidence'; evidence: Evidence });
type Open = {
  scope: Scope;
  getBindings: () => unknown;
  capturePacketSession: typeof capturePacketSession;
  assertPacketSession: typeof assertPacketSession;
  isCurrent: (scope: Scope) => boolean;
  subscribeScopeLoss: (notify: () => void) => () => void;
  emit: (state: LegacyLivePlaysState) => void;
};
type Binding = { [key: string]: unknown; auth: { currentUser: PacketSession['sdk'] }; db: unknown };
type Key = 'user' | 'team' | 'config' | 'game' | 'page' | 'membership';
type Snapshot = {
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
  docs?: Snapshot[];
  size?: number;
  ref?: { path: string };
};
type Slot = { value?: Snapshot; wake?: () => void; stop?: () => void };
const keys = ['user', 'team', 'config', 'game'] as const;
const feedKeys = ['page', 'membership'] as const;
const refs = ['firebaseReadTransport', 'db', 'auth', 'firebaseAuth', 'doc', 'onSnapshot', 'onAuthStateChanged'] as const;
const operations = [
  getIdTokenResult,
  onIdTokenChanged,
  sdk.doc,
  sdk.onSnapshot,
  sdk.collection,
  sdk.query,
  sdk.orderBy,
  sdk.documentId,
  sdk.limit,
  sdk.getDocFromServer,
  sdk.getDocsFromServer,
  sdk.snapshotEqual
];
const confirmed = (s: Snapshot | undefined) =>
  s?.metadata?.fromCache === false && s.metadata.hasPendingWrites === false && (!s.docs || s.docs.every(confirmed));

function equal(key: Key, a: Snapshot, b: Snapshot) {
  if (key === 'membership') {
    const paths = new Set(a.docs?.map((doc) => doc.ref?.path));
    return a.size === b.size && b.docs?.every((doc) => !!doc.ref && paths.has(doc.ref.path));
  }
  if (key === 'page') return a.size === b.size && a.docs?.every((doc, i) => sdk.snapshotEqual(doc, b.docs?.[i]));
  return sdk.snapshotEqual(a, b);
}

export function openLegacyLivePlays(options: Open) {
  const { uid, teamId, gameId, configId } = options.scope;
  const scope = Object.freeze({ uid, teamId, gameId, configId });
  const neutral = { uid: scope.uid, emailVerified: false, email: null };
  const slots = new Map<Key, Slot>();
  let revision = 0,
    generation = 0,
    deadline = 0,
    expiry = 0;
  let dead = false,
    queued = false,
    kind: LegacyLivePlaysState['kind'] | undefined;
  let pin: Binding | undefined, tokenStop: (() => void) | undefined, scopeStop: (() => void) | undefined;
  let native: ReturnType<typeof createLegacyLivePlaysNative> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activeSession: PacketSession | undefined, cancelWait: (() => void) | undefined;
  let browserStop: (() => void) | undefined;

  function advance() {
    generation++;
    const cancel = cancelWait;
    cancelWait = undefined;
    cancel?.();
  }
  function dispose(stop?: () => void) {
    try {
      stop?.();
    } catch {
      /* Dispose the remaining independent handles. */
    }
  }
  function publish(next: 'loading' | 'unavailable' | 'evidence', evidence?: Evidence) {
    if (next === kind && next !== 'evidence') return;
    kind = next;
    const state = { scope, revision: ++revision };
    try {
      options.emit(
        next === 'evidence' && evidence ? { ...state, kind: next, evidence } : { ...state, kind: next as 'loading' | 'unavailable' }
      );
    } catch {
      close();
    }
  }

  function drop(key: Key) {
    const slot = slots.get(key);
    slots.delete(key);
    slot?.wake?.();
    dispose(slot?.stop);
  }
  function detach(all: boolean) {
    feedKeys.forEach(drop);
    if (all) keys.forEach(drop);
  }
  function close(notify = false) {
    if (dead) return;
    dead = true;
    advance();
    clearTimeout(timer);
    activeSession = undefined;
    detach(true);
    dispose(tokenStop);
    dispose(scopeStop);
    dispose(browserStop);
    native?.dispose();
    pin = native = tokenStop = scopeStop = browserStop = undefined;
    if (notify) {
      kind = undefined;
      publish('unavailable');
    }
  }
  function scoped() {
    if (dead) return false;
    try {
      if (options.isCurrent(scope) && !dead) return true;
    } catch {
      /* Invalid scope is terminal. */
    }
    close(true);
    return false;
  }
  function context(session: LegacyLivePlaysContext['session'] = neutral): LegacyLivePlaysContext {
    return {
      scope,
      session,
      now: Date.now(),
      getBindings() {
        const b = options.getBindings() as Binding | undefined;
        return b && (!pin || refs.every((key) => b[key] === pin?.[key])) ? b : undefined;
      }
    };
  }
  function foreground() {
    return document.visibilityState === 'visible' && navigator.onLine === true;
  }
  function sessionCurrent(session: PacketSession) {
    options.assertPacketSession(session, true);
    return (
      session.uid === scope.uid &&
      session.sdk != null &&
      session.sdk === pin?.auth.currentUser &&
      session.sdk.uid === scope.uid &&
      session.provider !== 'rest'
    );
  }
  function bound() {
    return !!pin && !!preflightLegacyLivePlays(context());
  }
  function refuse(all = false) {
    advance();
    clearTimeout(timer);
    deadline = expiry = 0;
    activeSession = undefined;
    detach(all);
    publish('unavailable');
  }
  function arm(at: number) {
    clearTimeout(timer);
    const g = generation;
    timer = setTimeout(
      () => {
        if (g !== generation || !scoped() || g !== generation) return;
        if (Date.now() < at) arm(at);
        else refuse(!deadline || (!!expiry && Date.now() >= expiry));
      },
      Math.max(0, Math.min(2_147_483_647, at - Date.now()))
    );
  }
  function refresh(reset = false, all = false, authority = false) {
    if (!scoped()) return;
    advance();
    activeSession = undefined;
    expiry = 0;
    if (all || authority) detach(all);
    if (dead) return;
    if (reset || !deadline) deadline = Date.now() + 10_000;
    arm(deadline);
    publish('loading');
    if (dead || kind !== 'loading' || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!dead && kind === 'loading') void reconcile(generation);
    });
  }

  function trusted(session: PacketSession | undefined) {
    return (
      foreground() &&
      (!deadline || Date.now() < deadline) &&
      (!expiry || Date.now() < expiry) &&
      bound() &&
      (!session || sessionCurrent(session))
    );
  }
  function deliveryCurrent() {
    const g = generation;
    if (!scoped() || g !== generation) return false;
    try {
      if (trusted(activeSession) && (!native || native.isCurrent()) && !dead && g === generation) return true;
    } catch {
      /* Retire on an unverifiable current delivery. */
    }
    if (!dead && g === generation) refuse(true);
    return false;
  }
  function watch(key: Key, target: unknown) {
    const existing = slots.get(key);
    if (existing) return existing;
    const slot: Slot = {};
    slots.set(key, slot);
    try {
      const stop = sdk.onSnapshot(
        target,
        { includeMetadataChanges: true },
        (value: Snapshot) => {
          if (slots.get(key) !== slot || !deliveryCurrent() || slots.get(key) !== slot) return;
          const previous = slot.value;
          slot.value = confirmed(value) ? value : undefined;
          if (slot.value) slot.wake?.();
          if (!previous || (slot.value && equal(key, previous, slot.value))) return;
          refresh(false, false, key !== 'page' && key !== 'membership');
        },
        () => {
          if (slots.get(key) !== slot || !scoped() || slots.get(key) !== slot) return;
          drop(key);
          refuse();
        }
      );
      if (slots.get(key) === slot) slot.stop = stop;
      else dispose(stop);
    } catch (error) {
      if (slots.get(key) === slot) drop(key);
      throw error;
    }
    return slot;
  }
  const values = () => {
    const get = (key: Key) => slots.get(key)?.value;
    return {
      user: get('user'),
      team: get('team'),
      config: get('config'),
      game: get('game'),
      page: get('page'),
      membership: get('membership')
    };
  };

  async function reconcile(g: number) {
    let session: PacketSession | undefined;
    let identity: Pick<NonNullable<PacketSession['sdk']>, 'email' | 'emailVerified'> | undefined;
    const live = () => !dead && g === generation && scoped() && g === generation;
    const check = () => {
      const user = session?.sdk;
      const matches = !identity || (identity.email === user?.email && identity.emailVerified === user?.emailVerified);
      if (!live() || !trusted(session) || !matches || (identity && isNativeRuntime() && !native?.isCurrent()) || !live()) throw Error();
    };
    const current = () => {
      try {
        check();
        return true;
      } catch {
        return false;
      }
    };
    const step = async <T>(run: () => T | Promise<T>) => {
      check();
      const value = await run();
      check();
      return value;
    };
    const ready = async (key: Key, target: unknown) => {
      check();
      const slot = watch(key, target);
      check();
      if (slot.value) return;
      await new Promise<void>((resolve) => {
        slot.wake = () => {
          slot.wake = undefined;
          resolve();
        };
        cancelWait = slot.wake;
      });
      check();
      cancelWait = slot.wake = undefined;
      if (!slot.value) throw Error();
    };
    const sample = async () => {
      const user = session!.sdk!;
      const token: { claims?: Record<string, unknown>; expirationTime?: unknown } = await step(() => getIdTokenResult(user, false));
      const { claims } = token;
      const expires = typeof token.expirationTime === 'string' ? Date.parse(token.expirationTime) : NaN;
      const { email, emailVerified, uid } = user;
      if (
        !Number.isFinite(expires) ||
        expires <= Date.now() ||
        claims?.sub !== uid ||
        ('user_id' in claims && claims.user_id !== uid) ||
        typeof emailVerified !== 'boolean' ||
        claims.email_verified !== emailVerified ||
        (email === null ? emailVerified || 'email' in claims : typeof email !== 'string' || !email || claims.email !== email)
      )
        throw Error();
      if (email === undefined) throw Error();
      if (native) {
        const bridge = await step(() => native!.sample(current));
        if (!bridge?.active || bridge.uid !== uid || bridge.emailVerified !== emailVerified || (emailVerified && bridge.email !== email))
          throw Error();
      }
      if (user.email !== email || user.emailVerified !== emailVerified) throw Error();
      return { uid, email, emailVerified, expires };
    };

    try {
      if (!live() || !foreground() || operations.some((op) => typeof op !== 'function')) throw Error();
      if (!pin) {
        const b = context().getBindings() as Binding;
        if (!preflightLegacyLivePlays({ ...context(), getBindings: () => b }) || !live()) throw Error();
        pin = Object.fromEntries(refs.map((key) => [key, b[key]])) as Binding;
      }
      check();
      if (!tokenStop) {
        let first = true,
          listening = true;
        const initial = pin.auth.currentUser;
        const stop = onIdTokenChanged(
          pin.auth,
          (user: unknown) => {
            if (dead || !listening) return;
            const echo = first && initial === user;
            first = false;
            if (!echo) refresh(false, true);
          },
          () => {
            if (dead || !listening) return;
            listening = false;
            const remove = tokenStop;
            tokenStop = undefined;
            dispose(remove);
            refuse(true);
          }
        );
        if (dead || !listening) dispose(stop);
        else
          tokenStop = () => {
            listening = false;
            stop();
          };
      }
      check();
      session = options.capturePacketSession(scope.uid);
      check();
      if (isNativeRuntime() && !native?.isCurrent()) {
        native?.dispose();
        const bridge = createLegacyLivePlaysNative();
        native = bridge;
        let registered = false;
        if (
          !(await step(() =>
            bridge
              .subscribe(
                () => refresh(false, true),
                () => native === bridge && (registered ? scoped() : current())
              )
              .then((ok) => {
                registered = ok && current();
                return registered;
              })
          ))
        )
          throw Error();
      }
      const first = await sample();
      check();
      activeSession = session;
      expiry = first.expires;
      arm(Math.min(deadline, expiry));
      identity = first;
      const owner = preflightLegacyLivePlays(context(first));
      check();
      if (!owner) throw Error();

      const { db } = pin;
      const team = `teams/${scope.teamId}`,
        game = `${team}/games/${scope.gameId}`;
      const paths = { user: `users/${scope.uid}`, team, config: `${team}/statTrackerConfigs/${scope.configId}`, game };
      const docs = Object.fromEntries(keys.map((key) => [key, sdk.doc(db, paths[key])]));
      for (const key of keys) {
        check();
        watch(key, docs[key]);
      }
      for (const key of keys) await ready(key, docs[key]);
      const get = (key: (typeof keys)[number]) => step(() => sdk.getDocFromServer(docs[key]));
      const before = { user: await get('user'), team: await get('team'), config: await get('config'), game: await get('game') };
      const admission = admitLegacyLivePlays(owner, context(first), before, values());
      check();
      if (!admission) throw Error();
      expiry = Math.min(expiry, admission.expiresAt);
      arm(Math.min(deadline, expiry));

      const events = sdk.collection(db, game, 'liveEvents');
      const ordered = sdk.query(events, sdk.orderBy('createdAt', 'desc'), sdk.orderBy(sdk.documentId(), 'desc'), sdk.limit(20));
      await ready('page', ordered);
      const page: Snapshot & { size: number } = await step(() => sdk.getDocsFromServer(ordered));
      const watched = values().page;
      if (!confirmed(page) || !watched || !equal('page', page, watched)) throw Error();
      let membership;
      if (page.size < 20) {
        const target = sdk.query(events, sdk.orderBy(sdk.documentId()), sdk.limit(20));
        await ready('membership', target);
        membership = await step(() => sdk.getDocsFromServer(target));
      } else drop('membership');
      const after = {
        page,
        membership,
        game: await get('game'),
        user: await get('user'),
        team: await get('team'),
        config: await get('config')
      };
      const last = await sample();
      if (first.email !== last.email || first.emailVerified !== last.emailVerified || (native && !native.isCurrent())) throw Error();
      const evidence = finishLegacyLivePlays(admission.handle, context(last), after, values());
      check();
      if (!evidence) throw Error();
      expiry = Math.min(last.expires, evidence.expiresAt);
      if (Date.now() >= expiry) throw Error();
      deadline = 0;
      arm(expiry);
      publish('evidence', evidence);
    } catch {
      if (live()) {
        let retain = false;
        try {
          retain = !!identity && trusted(session) && (!native || native.isCurrent());
        } catch {
          /* Uncertain identity means no retained data targets. */
        }
        if (live()) refuse(!retain);
      }
    }
  }

  function environment() {
    if (!scoped()) return;
    if (foreground()) refresh(false, true);
    else refuse(true);
  }
  function reload() {
    refresh(true, true);
  }

  try {
    const stop = options.subscribeScopeLoss(() => close(true));
    if (dead) dispose(stop);
    else scopeStop = stop;
    if (scoped()) {
      const signals = [
        [window, 'online'],
        [window, 'offline'],
        [document, 'visibilitychange']
      ] as const;
      browserStop = () => signals.forEach(([target, event]) => target.removeEventListener(event, environment));
      for (const [target, event] of signals) target.addEventListener(event, environment);
      reload();
    }
  } catch {
    close(true);
  }
  return { reload, close: () => close() };
}
