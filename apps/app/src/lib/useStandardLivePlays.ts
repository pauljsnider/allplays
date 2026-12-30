import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useHref, useLocation } from 'react-router-dom';
import { isLivePlaysAppUid, subscribeLivePlaysAppUid } from './livePlaysScope';
import type { openStandardLivePlays } from './adapters/legacyLivePlaysHost';
import type { LegacyLivePlaysState } from './adapters/legacyLivePlays';

type Scope = LegacyLivePlaysState['scope'];
type Attempt = { stop?: () => void; admitted: boolean; routeKey: string; revision: number; handle?: ReturnType<typeof openStandardLivePlays> };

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
  const discard = useCallback(() => {
    const attempt = active.current;
    active.current = null;
    attempt?.stop?.();
    attempt?.handle?.close();
  }, []);
  const back = useCallback(() => {
    discard();
    samples.publish(null);
  }, [discard, samples]);
  useLayoutEffect(() => discard, [discard, location.key, href]);

  function open(scope: Scope) {
    if (active.current || !routeMatches() || !isLivePlaysAppUid(scope.uid)) return;
    const attempt: Attempt = { admitted: false, routeKey, revision: 0 };
    active.current = attempt;
    let retired = false;
    let scopeLoss: (() => void) | undefined;
    const current = () => !retired && active.current === attempt && isLivePlaysAppUid(scope.uid) && routeMatches();
    samples.publish({ attempt, lost: false });
    const check = () => {
      if (retired || current()) return;
      retired = true;
      scopeLoss?.();
      if (active.current === attempt) samples.publish({ attempt, lost: true });
      attempt.stop?.();
    };
    const stopUid = subscribeLivePlaysAppUid(scope.uid, check);
    window.addEventListener('hashchange', check);
    window.addEventListener('popstate', check);
    attempt.stop = () => {
      stopUid();
      window.removeEventListener('hashchange', check);
      window.removeEventListener('popstate', check);
    };
    check();
    void import('./adapters/legacyLivePlaysHost').then(({ openStandardLivePlays: bind }) => {
      if (!current()) { check(); return; }
      const handle = bind({
        scope, isCurrent: current,
        subscribeScopeLoss(notify) {
          scopeLoss = notify;
          check();
          return () => { scopeLoss = undefined; };
        },
        emit(state) {
          if (active.current !== attempt || state.revision <= attempt.revision) return;
          const stillCurrent = current();
          const lost = !stillCurrent || (state.kind === 'unavailable' && attempt.admitted);
          attempt.revision = state.revision;
          attempt.admitted ||= state.kind === 'evidence';
          samples.publish({ attempt, state: stillCurrent ? state : undefined, lost });
        }
      });
      if (active.current === attempt) attempt.handle = handle;
      else handle.close();
    }).catch(() => {
      if (active.current !== attempt) return;
      if (current()) samples.publish({ attempt, state: { scope, kind: 'unavailable', revision: 0 }, lost: false });
      else check();
    });
  }

  const visible = sample?.attempt.routeKey === routeKey ? sample : null;
  const state = visible && routeMatches() && (!visible.state || isLivePlaysAppUid(visible.state.scope.uid)) ? visible.state : undefined;
  return {
    open, back, discard, showing: visible !== null, lost: visible?.lost === true,
    state: state?.kind === 'evidence' && state.evidence.expiresAt <= Date.now() ? undefined : state,
    reload() {
      if (routeMatches() && visible && visible.attempt === active.current) active.current.handle?.reload();
    }
  };
}
