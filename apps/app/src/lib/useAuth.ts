import { STANDARD_LIVE_PLAYS_ENABLED } from './standardLivePlaysFlag';
import { setLivePlaysAppUid } from './livePlaysScope';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AuthState, AuthUser, ParentLinkStatus, ProfileHydrationStatus } from './types';
import { clearAuthBootstrapHint, writeAuthBootstrapHint } from './authBootstrapHint';
import { hydrateFirebaseUser, observeFirebaseUser, signOut } from './authService';
import { createLogger } from './logger';

const logger = createLogger('app-auth');

type PerUserCacheResetLoader = () => Promise<() => void>;
type HydratedAuthUser = Awaited<ReturnType<typeof hydrateFirebaseUser>>;

const perUserCacheResetLoaders: PerUserCacheResetLoader[] = [
  async () => (await import('./searchService')).resetAppSearchCache,
  async () => (await import('./chatService')).resetChatAiModel,
  async () => (await import('./gameWrapupService')).resetGameWrapupAiModel,
  async () => (await import('./privateAiService')).resetPrivateAiModel,
  async () => (await import('./gameDayLineupBuilder')).resetLineupAiModel
];

export async function clearPerUserCaches(
  loaders: PerUserCacheResetLoader[] = perUserCacheResetLoaders
) {
  // These module-level caches key on the signed-in user (search results, help
  // roles) or hold generative-model handles tied to the session's Firebase
  // app. Without this, a second user signing in on the same tab/device could
  // briefly see the previous user's cached search results.
  const results = await Promise.allSettled(loaders.map(async (loadReset) => {
    const reset = await loadReset();
    reset();
  }));
  const failures = results
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => result.reason);
  if (failures.length > 0) {
    const cleanupError = new Error('One or more per-user caches could not be reset.');
    Object.assign(cleanupError, { failures });
    throw cleanupError;
  }
}

export function useAuth(): AuthState {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Record<string, unknown> | null>(null);
  const [profileHydration, setProfileHydration] = useState<ProfileHydrationStatus | null>(null);
  const [parentLinkStatus, setParentLinkStatus] = useState<ParentLinkStatus>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hydrationGeneration = useRef(0);
  const hydratedUid = useRef<string | null>(null);

  const clearHydratedUser = useCallback(() => {
    if (STANDARD_LIVE_PLAYS_ENABLED) setLivePlaysAppUid(null);
    hydratedUid.current = null;
    setUser(null);
    setProfile(null);
    setProfileHydration(null);
    setParentLinkStatus(undefined);
    clearAuthBootstrapHint();
  }, []);

  const applyHydratedUser = useCallback((hydrated: HydratedAuthUser) => {
    if (STANDARD_LIVE_PLAYS_ENABLED) setLivePlaysAppUid(hydrated.user.uid);
    hydratedUid.current = hydrated.user.uid;
    setUser(hydrated.user);
    setProfile(hydrated.profile);
    setProfileHydration(hydrated.profileHydration);
    setParentLinkStatus(hydrated.parentLinkStatus);
    writeAuthBootstrapHint(hydrated.user);
  }, []);

  const refresh = useCallback(async () => {
    const generation = ++hydrationGeneration.current;
    setLoading(true);
    setError(null);
    setParentLinkStatus('pending');

    try {
      let unsubscribe: () => void = () => undefined;
      const currentUser = await new Promise<Parameters<typeof hydrateFirebaseUser>[0] | null>((resolve) => {
        unsubscribe = observeFirebaseUser(resolve);
      });
      unsubscribe();
      if (hydrationGeneration.current !== generation) return null;

      if (!currentUser) {
        clearHydratedUser();
        setLoading(false);
        return null;
      }

      if (hydratedUid.current && hydratedUid.current !== currentUser.uid) clearHydratedUser();
      let latestAccessEnrichment: HydratedAuthUser | null = null;
      const hydrated = await hydrateFirebaseUser(currentUser, {
        onAccessEnriched: (enriched) => {
          latestAccessEnrichment = enriched;
          if (hydrationGeneration.current === generation) applyHydratedUser(enriched);
        }
      });
      if (hydrationGeneration.current === generation && !latestAccessEnrichment) {
        applyHydratedUser(hydrated);
      }
      return hydrationGeneration.current === generation ? (latestAccessEnrichment || hydrated).user : null;
    } catch (hydrateError: any) {
      if (hydrationGeneration.current === generation) {
        setError(hydrateError?.message || 'Unable to load account profile.');
        clearHydratedUser();
      }
      return null;
    } finally {
      if (hydrationGeneration.current === generation) setLoading(false);
    }
  }, [applyHydratedUser, clearHydratedUser]);

  useEffect(() => {
    const unsubscribe = observeFirebaseUser(async (firebaseUser) => {
      const generation = ++hydrationGeneration.current;
      setLoading(true);
      setError(null);

      if (!firebaseUser) {
        clearHydratedUser();
        setLoading(false);
        return;
      }

      if (hydratedUid.current && hydratedUid.current !== firebaseUser.uid) clearHydratedUser();
      setParentLinkStatus('pending');
      try {
        let latestAccessEnrichment: HydratedAuthUser | null = null;
        const hydrated = await hydrateFirebaseUser(firebaseUser, {
          onAccessEnriched: (enriched) => {
            latestAccessEnrichment = enriched;
            if (hydrationGeneration.current === generation) applyHydratedUser(enriched);
          }
        });
        if (hydrationGeneration.current === generation && !latestAccessEnrichment) {
          applyHydratedUser(hydrated);
        }
      } catch (hydrateError: any) {
        if (hydrationGeneration.current === generation) {
          setError(hydrateError?.message || 'Unable to load account profile.');
          clearHydratedUser();
        }
      } finally {
        if (hydrationGeneration.current === generation) setLoading(false);
      }
    });

    return () => {
      hydrationGeneration.current += 1;
      if (STANDARD_LIVE_PLAYS_ENABLED) setLivePlaysAppUid(null);
      unsubscribe();
    };
  }, [applyHydratedUser, clearHydratedUser]);

  const signOutAndClear = useCallback(async () => {
    hydrationGeneration.current += 1;
    setError(null);
    if (STANDARD_LIVE_PLAYS_ENABLED) setLivePlaysAppUid(null);
    const cleanup = signOut();
    const cacheCleanup = clearPerUserCaches();
    clearHydratedUser();
    setLoading(false);
    try {
      const [signOutResult, cacheCleanupResult] = await Promise.allSettled([
        cleanup,
        cacheCleanup
      ]);
      if (cacheCleanupResult.status === 'rejected') {
        logger.warn('Per-user cache cleanup did not complete cleanly.', {
          error: cacheCleanupResult.reason
        });
      }
      if (signOutResult.status === 'rejected') {
        logger.warn('Sign-out cleanup did not complete cleanly.', {
          error: signOutResult.reason
        });
      }
    } catch (signOutError: any) {
      logger.warn('Sign-out cleanup did not complete cleanly.', { error: signOutError });
    }
  }, [clearHydratedUser]);

  return useMemo<AuthState>(() => {
    const roles = user?.roles || [];
    return {
      user,
      profile,
      profileHydration,
      parentLinkStatus,
      loading,
      error,
      roles,
      isParent: roles.includes('parent'),
      isCoach: roles.includes('coach'),
      isAdmin: roles.includes('admin') || roles.includes('platformAdmin') || user?.isAdmin === true,
      isPlatformAdmin: roles.includes('platformAdmin'),
      refresh,
      signOut: signOutAndClear
    };
  }, [error, loading, parentLinkStatus, profile, profileHydration, refresh, signOutAndClear, user]);
}
