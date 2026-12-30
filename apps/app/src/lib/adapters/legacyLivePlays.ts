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
type Identity = Pick<NonNullable<PacketSession['sdk']>, 'email' | 'emailVerified'>;
type Active = { session: PacketSession; identity: Identity };
type Native = ReturnType<typeof createLegacyLivePlaysNative>;
type Key = 'user' | 'team' | 'config' | 'game' | 'page' | 'membership';
type Snapshot = {
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
  docs?: Snapshot[];
  size?: number;
  ref?: { path: string };
};
type Slot = { wasConfirmed?: boolean; value?: Snapshot; wake?: () => void; stop?: () => void };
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
    tokenExpiry = 0,
    admissionExpiry = 0;
  let dead = false,
    queued = false,
    kind: LegacyLivePlaysState['kind'] | undefined;
  let pin: Binding | undefined, tokenStop: (() => void) | undefined, scopeStop: (() => void) | undefined;
  let native: Native | undefined, pendingNative: Native | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Active | undefined, cancelWait: (() => void) | undefined;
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

  function detach(targets: readonly Key[], retirePending = false) {
    // Unlink the whole retiring set before calling external disposers. A disposer
    // can close or reload, and must never make us touch the replacement targets.
    const removed = targets.map((key) => {
      const slot = slots.get(key);
      slots.delete(key);
      return slot;
    });
    const pending = retirePending ? pendingNative : undefined;
    if (retirePending) pendingNative = undefined;
    for (const slot of removed) {
      slot?.wake?.();
      dispose(slot?.stop);
    }
    pending?.dispose();
  }
  const currentGeneration = (g: number) => !dead && g === generation;
  function close(notify = false) {
    if (dead) return;
    dead = true;
    advance();
    clearTimeout(timer);
    active = undefined;
    detach([...feedKeys, ...keys], true);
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
  function identityCurrent(session?: PacketSession, identity?: Identity) {
    if (!bound() || (session && !sessionCurrent(session))) return false;
    if (identity) {
      const user = session?.sdk;
      if (!user || user.email !== identity.email || user.emailVerified !== identity.emailVerified) return false;
      if (isNativeRuntime() ? !native?.isCurrent() : !!native) return false;
    }
    return true;
  }
  function targetsExpired(now = Date.now()) {
    return (!!tokenExpiry && now >= tokenExpiry) || (!!admissionExpiry && now >= admissionExpiry);
  }
  function refuse(all = false, failed?: Key) {
    if (dead) return;
    const previous = generation;
    if (!all) {
      try {
        all = !active || !identityCurrent(active.session, active.identity);
      } catch {
        all = true;
      }
    }
    if (!currentGeneration(previous)) return;
    advance();
    const g = generation;
    deadline = admissionExpiry = 0;
    if (all) {
      tokenExpiry = 0;
      active = undefined;
    }
    arm();
    detach(all ? [...feedKeys, ...keys] : failed && !feedKeys.some((key) => key === failed) ? [...feedKeys, failed] : feedKeys, true);
    if (currentGeneration(g)) publish('unavailable');
  }
  function arm() {
    clearTimeout(timer);
    const at = Math.min(deadline || Infinity, tokenExpiry || Infinity, admissionExpiry || Infinity);
    if (!Number.isFinite(at)) return;
    const g = generation;
    timer = setTimeout(
      () => {
        if (!currentGeneration(g) || !scoped() || !currentGeneration(g)) return;
        if (Date.now() < at) arm();
        else refuse(targetsExpired());
      },
      Math.max(0, Math.min(2_147_483_647, at - Date.now()))
    );
  }
  function refresh(reset = false, all = false, authority = false) {
    const previous = generation;
    if (!scoped() || !currentGeneration(previous)) return;
    advance();
    const g = generation;
    if (all) {
      active = undefined;
      tokenExpiry = 0;
    }
    if (all || authority) admissionExpiry = 0;
    if (reset || !deadline) deadline = Date.now() + 10_000;
    arm();
    detach(all ? [...feedKeys, ...keys] : authority ? feedKeys : [], true);
    if (!currentGeneration(g)) return;
    publish('loading');
    if (!currentGeneration(g) || kind !== 'loading' || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!dead && kind === 'loading') void reconcile(generation);
    });
  }

  function trusted(session?: PacketSession, identity?: Identity) {
    return (
      foreground() &&
      (!deadline || Date.now() < deadline) &&
      !targetsExpired() &&
      identityCurrent(session, identity)
    );
  }
  function deliveryCurrent() {
    const g = generation;
    if (!scoped() || g !== generation) return false;
    try {
      if (trusted(active?.session, active?.identity) && !dead && g === generation) return true;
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
          const wasConfirmed = slot.wasConfirmed;
          slot.value = confirmed(value) ? value : undefined;
          if (slot.value) {
            slot.wasConfirmed = true;
            slot.wake?.();
          }
          const changed = previous ? !slot.value || !equal(key, previous, slot.value) : wasConfirmed && !!slot.value;
          if (changed) refresh(false, false, key !== 'page' && key !== 'membership');
        },
        () => {
          const g = generation;
          if (slots.get(key) !== slot || !scoped() || !currentGeneration(g) || slots.get(key) !== slot) return;
          refuse(targetsExpired(), key);
        }
      );
      if (slots.get(key) === slot) slot.stop = stop;
      else dispose(stop);
    } catch (error) {
      if (slots.get(key) === slot) detach([key]);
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
    let sampling = false;
    const live = () => !dead && g === generation && scoped() && g === generation;
    const check = () => {
      if (!live() || !trusted(active?.session, active?.identity) || (session && !sessionCurrent(session)) || !live()) throw Error();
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
        const initialEmail = initial?.email,
          initialVerified = initial?.emailVerified;
        const stop = onIdTokenChanged(
          pin.auth,
          (user: unknown) => {
            if (dead || !listening) return;
            const echo = first && initial === user &&
              initial?.email === initialEmail && initial?.emailVerified === initialVerified;
            first = false;
            if (!echo) refresh(false, true);
          },
          () => {
            if (dead || !listening) return;
            listening = false;
            const remove = tokenStop;
            tokenStop = undefined;
            const retiring = generation;
            dispose(remove);
            if (currentGeneration(retiring)) refuse(true);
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
      sampling = true;
      session = options.capturePacketSession(scope.uid);
      check();
      if (isNativeRuntime() && !native?.isCurrent()) {
        const previous = native;
        native = undefined;
        previous?.dispose();
        check();
        const bridge = createLegacyLivePlaysNative();
        pendingNative = bridge;
        let registered = false;
        if (
          !(await step(() =>
            bridge
              .subscribe(
                () => refresh(false, true),
                () => (registered ? native === bridge && scoped() : pendingNative === bridge && current())
              )
              .then((ok) => {
                if (!ok || pendingNative !== bridge || !current()) return false;
                pendingNative = undefined;
                native = bridge;
                registered = true;
                return true;
              })
          ))
        )
          throw Error();
      }
      const first = await sample();
      check();
      sampling = false;
      active = { session, identity: first };
      tokenExpiry = first.expires;
      arm();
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
      admissionExpiry = admission.expiresAt;
      arm();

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
      } else detach(['membership']);
      const after = {
        page,
        membership,
        game: await get('game'),
        user: await get('user'),
        team: await get('team'),
        config: await get('config')
      };
      sampling = true;
      const last = await sample();
      if (first.email !== last.email || first.emailVerified !== last.emailVerified || (native && !native.isCurrent())) throw Error();
      check();
      sampling = false;
      tokenExpiry = last.expires;
      const evidence = finishLegacyLivePlays(admission.handle, context(last), after, values());
      check();
      if (!evidence) throw Error();
      admissionExpiry = evidence.expiresAt;
      if (targetsExpired()) throw Error();
      deadline = 0;
      arm();
      publish('evidence', evidence);
    } catch {
      if (live()) {
        refuse(sampling || !foreground() || targetsExpired() || !active);
      }
    }
  }

  function environment() {
    const g = generation;
    if (!scoped() || !currentGeneration(g)) return;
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
