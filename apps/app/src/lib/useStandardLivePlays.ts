import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useHref, useLocation } from 'react-router-dom';
import { getLazyChunkRetryUrl } from './lazyPage';
import { isLivePlaysAppUid, subscribeLivePlaysAppUid } from './livePlaysScope';
import type { openStandardLivePlays } from './adapters/legacyLivePlaysHost';
import type { LegacyLivePlaysState } from './adapters/legacyLivePlays';

type Host = typeof import('./adapters/legacyLivePlaysHost');
let alternateHost: Promise<Host> | undefined;
let retryNumber = 0;

function loadHost(retry: boolean, canRetry: () => boolean): Promise<Host> {
  return alternateHost ?? import('./adapters/legacyLivePlaysHost').catch((error: unknown) => {
    if (!retry || !canRetry()) throw error;
    // Browsers remember a failed module URL for this document. Only retry the
    // expected versioned host; keep a successful import for future panels.
    const retryUrl = getLazyChunkRetryUrl(error);
    if (!retryUrl) throw error;
    const url = new URL(retryUrl);
    if (!/\/legacyLivePlaysHost-[A-Za-z0-9_-]+\.js$/.test(url.pathname)) throw error;
    if (!alternateHost) {
      url.searchParams.set('allplays-chunk-retry', String(++retryNumber));
      alternateHost = (import(/* @vite-ignore */ url.href) as Promise<Host>).catch((failure: unknown) => {
        alternateHost = undefined;
        throw failure;
      });
    }
    return alternateHost;
  });
}

type Scope = LegacyLivePlaysState['scope'];
type Attempt = {
  scope: Scope;
  routeKey: string;
  stop?: () => void;
  handle?: ReturnType<typeof openStandardLivePlays>;
  retired: boolean;
};

type Sample = { attempt: Attempt; state?: LegacyLivePlaysState; lost: boolean };
function createSamples() {
  let sample: Sample | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => sample,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    publish(next: Sample | null) {
      if (sample === next) return;
      sample = next;
      for (const notify of listeners) notify();
    }
  };
}

export function useStandardLivePlays() {
  const location = useLocation();
  const href = useHref(location);
  const routeKey = JSON.stringify([location.key, href]);
  const hash = href.includes('#/') ? href.slice(href.indexOf('#/')) : null;
  const routeMatches = () => hash === null || window.location.hash === hash;
  const active = useRef<Attempt | null>(null);
  const samples = useMemo(createSamples, []);
  const sample = useSyncExternalStore(samples.subscribe, samples.read);
  const committedRoute = useRef<string | null>(null);
  const discard = useCallback(() => {
    const attempt = active.current;
    active.current = null;
    samples.publish(null);
    attempt?.stop?.();
    attempt?.handle?.close();
  }, [samples]);
  useLayoutEffect(() => {
    committedRoute.current = routeKey;
    return () => {
      committedRoute.current = null;
      discard();
    };
  }, [discard, routeKey]);

  function open(scope: Scope, retry = false) {
    if (active.current || committedRoute.current !== routeKey || !routeMatches() || !isLivePlaysAppUid(scope.uid)) return;
    const attempt: Attempt = { scope, routeKey, retired: false };
    active.current = attempt;
    const current = () => !attempt.retired && active.current === attempt && committedRoute.current === routeKey
      && isLivePlaysAppUid(scope.uid) && routeMatches();
    let scopeLoss: (() => void) | undefined;
    let pending = true;
    let revision = 0;
    let admitted = false;
    function fail() {
      if (!pending || !current()) return;
      pending = false;
      clearTimeout(timer);
      const handle = attempt.handle;
      attempt.handle = undefined;
      const notify = scopeLoss;
      scopeLoss = undefined;
      samples.publish({ attempt, state: { scope, kind: 'unavailable', revision: 0 }, lost: false });
      notify?.();
      handle?.close();
    }
    const deadline = Date.now() + 10_000;
    const timer = setTimeout(fail, 10_000);
    samples.publish({ attempt, lost: false });
    const check = () => {
      if (active.current !== attempt || attempt.retired || current()) return;
      attempt.retired = true;
      samples.publish({ attempt, lost: true });
      scopeLoss?.();
      attempt.stop?.();
      attempt.handle?.close();
      attempt.handle = undefined;
    };
    const stopUid = subscribeLivePlaysAppUid(scope.uid, check);
    window.addEventListener('hashchange', check);
    window.addEventListener('popstate', check);
    attempt.stop = () => {
      clearTimeout(timer);
      stopUid();
      window.removeEventListener('hashchange', check);
      window.removeEventListener('popstate', check);
    };
    if (attempt.retired) attempt.stop();
    else check();
    const bindingCurrent = () => current() && (pending || !!attempt.handle);
    void loadHost(retry, () => bindingCurrent() && Date.now() < deadline).then(({ openStandardLivePlays: bind }) => {
      if (!bindingCurrent()) { check(); return; }
      if (Date.now() >= deadline) { fail(); return; }
      let settled = false;
      const handle = bind({
        scope, isCurrent: bindingCurrent,
        subscribeScopeLoss(notify) {
          scopeLoss = notify;
          check();
          return () => { if (scopeLoss === notify) scopeLoss = undefined; };
        },
        emit(state) {
          if (!bindingCurrent() || state.revision <= revision) return;
          if (pending && Date.now() >= deadline) { fail(); return; }
          if (state.kind !== 'loading' && pending) {
            settled = true;
            clearTimeout(timer);
            if (attempt.handle) pending = false;
          }
          revision = state.revision;
          const lost = state.kind === 'unavailable' && admitted;
          admitted ||= state.kind === 'evidence';
          samples.publish({ attempt, state, lost });
        }
      });
      if (bindingCurrent()) {
        attempt.handle = handle;
        if (settled) pending = false;
      } else handle.close();
    }).catch(() => {
      if (current()) fail();
      else check();
    });
  }

  const visible = sample?.attempt === active.current && sample?.attempt.routeKey === routeKey ? sample : null;
  const state = visible && !visible.attempt.retired && routeMatches() && isLivePlaysAppUid(visible.attempt.scope.uid)
    ? visible.state : undefined;
  return {
    open, back: discard, discard, showing: visible !== null, lost: visible?.lost === true,
    state: state?.kind === 'evidence' && state.evidence.expiresAt <= Date.now() ? undefined : state,
    reload() {
      const attempt = active.current;
      const latest = samples.read();
      if (!attempt || attempt.retired || attempt.routeKey !== routeKey || !routeMatches() ||
        !isLivePlaysAppUid(attempt.scope.uid) || latest?.attempt !== attempt ||
        !latest.state || latest.state.kind === 'loading') return;
      if (attempt.handle) attempt.handle.reload();
      else if (latest.state.kind === 'unavailable') {
        discard();
        open(attempt.scope, true);
      }
    }
  };
}
