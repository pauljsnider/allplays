import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Search, XCircle, Loader2, Users } from 'lucide-react';
import { type ParentHomeTeam } from '../lib/homeLogic';
import { TeamAvatar, TeamLauncherChip, Status } from './TeamSummaryPrimitives';
import { getCachedPublicTeamsPage, getPublicTeamsPage, hydratePublicTeamRosterCounts, type PublicTeamsPage } from '../lib/publicTeamsService';
import { resolveZip } from '../lib/utils';

type PendingSearchMode = 'browse' | 'search';

export function formatPublicTeamGroupHeading(location?: string | null) {
  const trimmed = String(location || '').trim();
  if (!trimmed) return 'Location not listed';
  const resolved = resolveZip(trimmed);
  // A bare ZIP label reads like the search was a ZIP search (#5418). Say what it is: where the team is based.
  return resolved.startsWith('ZIP: ') ? `Teams based in ZIP ${resolved.slice(5)}` : `Teams based in ${resolved}`;
}

export function formatPublicTeamResultsSummary(count: number, searchText?: string | null) {
  const query = String(searchText || '').trim();
  const noun = `team${count === 1 ? '' : 's'}`;
  return query ? `${count} ${noun} matching "${query}"` : `${count} public ${noun}`;
}

function publicTeamRequestKey(searchText?: string | null) {
  const trimmedSearchText = searchText?.trim();
  return trimmedSearchText ? `search:${trimmedSearchText}` : 'browse';
}

export function PublicTeamSearch({
  autoBrowseOnMount = false,
  showBackLink = false,
  showRosterCounts = true,
  pageSize = 24,
  viewerUserId = null
}: {
  autoBrowseOnMount?: boolean;
  showBackLink?: boolean;
  showRosterCounts?: boolean;
  pageSize?: number;
  viewerUserId?: string | null;
}) {
  const normalizedViewerUserId = viewerUserId?.trim() || null;
  const initialCachedPageRef = useRef<PublicTeamsPage | null | undefined>(undefined);
  if (initialCachedPageRef.current === undefined) {
    initialCachedPageRef.current = autoBrowseOnMount
      ? getCachedPublicTeamsPage({
          searchText: undefined,
          cursor: null,
          includeRosterCounts: false,
          ...(pageSize === 24 ? {} : { pageSize }),
          ...(normalizedViewerUserId ? { viewerUserId: normalizedViewerUserId } : {})
        })
      : null;
  }
  const initialCachedPage = initialCachedPageRef.current;

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [publicTeams, setPublicTeams] = useState<ParentHomeTeam[]>(() => initialCachedPage?.teams ?? []);
  const [loading, setLoading] = useState<boolean>(false);
  const [appending, setAppending] = useState(false);
  const [pageNotice, setPageNotice] = useState(
    initialCachedPage?.nextCursor && !initialCachedPage.teams.length
      ? 'No matches on this page. Keep looking.'
      : ''
  );
  const [error, setError] = useState<string>('');
  const [activeSearchQuery, setActiveSearchQuery] = useState<string | null>(null);
  const [pendingSearchQuery, setPendingSearchQuery] = useState<string | null>(null);
  const [pendingMode, setPendingMode] = useState<PendingSearchMode | null>(null);
  const [pendingRequestKey, setPendingRequestKey] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState<boolean>(() => Boolean(initialCachedPage));
  const [nextCursor, setNextCursor] = useState<unknown | null>(() => initialCachedPage?.nextCursor ?? null);
  const [rosterCountsLoading, setRosterCountsLoading] = useState<Set<string>>(() => (
    showRosterCounts && initialCachedPage
      ? new Set(initialCachedPage.teams.map((team) => team.teamId))
      : new Set()
  ));
  const autoBrowseTriggeredRef = useRef(false);
  const previousViewerUserIdRef = useRef<string | null>(normalizedViewerUserId);
  const latestRequestIdRef = useRef(0);
  const rosterHydrationGenerationRef = useRef(0);
  const rosterHydrationAbortControllerRef = useRef<AbortController | null>(null);
  const appendPendingRef = useRef(false);
  const pendingRequestKeyRef = useRef<string | null>(null);

  const applyTeamsPage = useCallback((
    result: PublicTeamsPage,
    {
      submittedSearchText,
      append,
      rosterHydrationGeneration,
      rosterHydrationAbortController
    }: {
      submittedSearchText: string | undefined;
      append: boolean;
      rosterHydrationGeneration: number;
      rosterHydrationAbortController: AbortController | null;
    }
  ) => {
    const discoveredTeamIds = new Set(result.teams.map((team) => team.teamId));
    if (showRosterCounts) {
      setRosterCountsLoading((current) => append
        ? new Set([...current, ...discoveredTeamIds])
        : discoveredTeamIds);
    }
    setError('');
    setHasSearched(true);
    setPublicTeams((current) => append ? [...current, ...result.teams] : result.teams);
    setNextCursor(result.nextCursor);
    setPageNotice(result.nextCursor && !result.teams.length ? 'No matches on this page. Keep looking.' : '');
    setActiveSearchQuery(submittedSearchText || null);
    if (showRosterCounts) void hydratePublicTeamRosterCounts(result.teams, {
      signal: rosterHydrationAbortController?.signal
    })
      .then((hydratedTeams) => {
        if (rosterHydrationGeneration !== rosterHydrationGenerationRef.current) {
          return;
        }
        const hydratedById = new Map(hydratedTeams.map((team) => [team.teamId, {
          publicRosterCount: team.publicRosterCount,
          publicRosterCountCapped: team.publicRosterCountCapped
        }]));
        setPublicTeams((current) => current.map((team) => {
          const hydratedCount = hydratedById.get(team.teamId);
          return hydratedCount ? { ...team, ...hydratedCount } : team;
        }));
      })
      .finally(() => {
        if (rosterHydrationGeneration !== rosterHydrationGenerationRef.current) {
          return;
        }
        setRosterCountsLoading((current) => {
          const next = new Set(current);
          discoveredTeamIds.forEach((teamId) => next.delete(teamId));
          return next;
        });
      });
  }, [showRosterCounts]);

  const fetchPublicTeams = useCallback(async ({ searchText, cursor = null, append = false }: { searchText?: string; cursor?: unknown | null; append?: boolean } = {}) => {
    const submittedSearchText = searchText?.trim() || undefined;
    const requestKey = publicTeamRequestKey(submittedSearchText);
    if (append ? appendPendingRef.current || pendingRequestKeyRef.current !== null
      : pendingRequestKeyRef.current === requestKey) {
      return;
    }

    appendPendingRef.current = append;
    setAppending(append);
    setPageNotice('');
    const requestId = latestRequestIdRef.current + 1;
    latestRequestIdRef.current = requestId;
    const startRosterHydration = (isAppend: boolean) => {
      const generation = isAppend
        ? rosterHydrationGenerationRef.current
        : rosterHydrationGenerationRef.current + 1;
      const abortController = isAppend
        ? rosterHydrationAbortControllerRef.current
        : new AbortController();
      if (!isAppend) {
        rosterHydrationAbortControllerRef.current?.abort();
        rosterHydrationAbortControllerRef.current = abortController;
        rosterHydrationGenerationRef.current = generation;
      }
      return { generation, abortController };
    };

    const baseRequestOptions = {
      searchText: submittedSearchText,
      cursor,
      includeRosterCounts: false,
      ...(pageSize === 24 ? {} : { pageSize }),
      ...(normalizedViewerUserId ? { viewerUserId: normalizedViewerUserId } : {})
    };

    const handleBackgroundRefresh = !append
      ? (refreshedPage: PublicTeamsPage) => {
          if (requestId !== latestRequestIdRef.current) {
            return;
          }
          const { generation, abortController } = startRosterHydration(false);
          applyTeamsPage(refreshedPage, {
            submittedSearchText,
            append: false,
            rosterHydrationGeneration: generation,
            rosterHydrationAbortController: abortController
          });
        }
      : undefined;

    const cachedPage = !append ? getCachedPublicTeamsPage(baseRequestOptions) : null;
    if (cachedPage) {
      setLoading(false);
      setPendingSearchQuery(null);
      setPendingMode(null);
      pendingRequestKeyRef.current = null;
      setPendingRequestKey(null);
      const { generation, abortController } = startRosterHydration(false);
      applyTeamsPage(cachedPage, {
        submittedSearchText,
        append: false,
        rosterHydrationGeneration: generation,
        rosterHydrationAbortController: abortController
      });
      void getPublicTeamsPage({
        ...baseRequestOptions,
        staleWhileRevalidate: true,
        onBackgroundRefresh: handleBackgroundRefresh
      }).catch(() => undefined);
      return;
    }

    const { generation: rosterHydrationGeneration, abortController: rosterHydrationAbortController } = startRosterHydration(append);
    setLoading(true);
    if (!append) {
      setError('');
      setPendingSearchQuery(submittedSearchText || null);
      setPendingMode(submittedSearchText ? 'search' : 'browse');
      pendingRequestKeyRef.current = requestKey;
      setPendingRequestKey(requestKey);
    }
    setHasSearched(true);
    try {
      const result = await getPublicTeamsPage(
        append
          ? baseRequestOptions
          : {
              ...baseRequestOptions,
              staleWhileRevalidate: true,
              onBackgroundRefresh: handleBackgroundRefresh
            }
      );
      if (requestId !== latestRequestIdRef.current) {
        return;
      }
      applyTeamsPage(result, {
        submittedSearchText,
        append,
        rosterHydrationGeneration,
        rosterHydrationAbortController
      });
    } catch (err: any) {
      if (requestId !== latestRequestIdRef.current) {
        return;
      }
      if (append) {
        setPageNotice('Could not load more teams. Try again.');
      } else {
        setError(err?.message || 'Failed to fetch public teams.');
        setPublicTeams([]);
        setNextCursor(null);
      }
    } finally {
      if (requestId === latestRequestIdRef.current) {
        appendPendingRef.current = false;
        setAppending(false);
        setLoading(false);
        setPendingSearchQuery(null);
        setPendingMode(null);
        pendingRequestKeyRef.current = null;
        setPendingRequestKey(null);
      }
    }
  }, [applyTeamsPage, normalizedViewerUserId, pageSize]);

  const handleSearch = () => {
    const trimmedQuery = searchQuery.trim();
    if (!trimmedQuery) {
      return;
    }
    if (loading && pendingRequestKey === publicTeamRequestKey(trimmedQuery)) {
      return;
    }

    void fetchPublicTeams({ searchText: trimmedQuery });
  };

  const handleBrowseAll = () => {
    void fetchPublicTeams();
  };

  const handleLoadMore = () => {
    if (!nextCursor) return;
    void fetchPublicTeams({ searchText: activeSearchQuery || undefined, cursor: nextCursor, append: true });
  };

  const handleClear = () => {
    latestRequestIdRef.current += 1;
    appendPendingRef.current = false;
    setAppending(false);
    setPageNotice('');
    rosterHydrationGenerationRef.current += 1;
    rosterHydrationAbortControllerRef.current?.abort();
    rosterHydrationAbortControllerRef.current = null;
    setSearchQuery('');
    setPublicTeams([]);
    setError('');
    setActiveSearchQuery(null);
    setPendingSearchQuery(null);
    setPendingMode(null);
    pendingRequestKeyRef.current = null;
    setPendingRequestKey(null);
    setHasSearched(false);
    setLoading(false);
    setNextCursor(null);
    setRosterCountsLoading(new Set());
  };

  useEffect(() => {
    if (previousViewerUserIdRef.current === normalizedViewerUserId) {
      return;
    }
    previousViewerUserIdRef.current = normalizedViewerUserId;
    latestRequestIdRef.current += 1;
    appendPendingRef.current = false;
    setAppending(false);
    setPageNotice('');
    rosterHydrationGenerationRef.current += 1;
    rosterHydrationAbortControllerRef.current?.abort();
    rosterHydrationAbortControllerRef.current = null;
    pendingRequestKeyRef.current = null;
    setPendingRequestKey(null);
    setPendingSearchQuery(null);
    setPendingMode(null);
    setError('');
    setPublicTeams([]);
    setNextCursor(null);
    setRosterCountsLoading(new Set());
    if (autoBrowseOnMount) {
      autoBrowseTriggeredRef.current = false;
    } else {
      setActiveSearchQuery(null);
      setHasSearched(false);
      setLoading(false);
    }
  }, [autoBrowseOnMount, normalizedViewerUserId]);

  useEffect(() => {
    if (!autoBrowseOnMount || autoBrowseTriggeredRef.current) {
      return;
    }
    autoBrowseTriggeredRef.current = true;
    void fetchPublicTeams();
  }, [autoBrowseOnMount, fetchPublicTeams]);

  useEffect(() => () => {
    latestRequestIdRef.current += 1;
    autoBrowseTriggeredRef.current = false;
    pendingRequestKeyRef.current = null;
    rosterHydrationGenerationRef.current += 1;
    rosterHydrationAbortControllerRef.current?.abort();
    rosterHydrationAbortControllerRef.current = null;
  }, []);

  const groupedTeams = useMemo(() => {
    const groups: Record<string, ParentHomeTeam[]> = {};
    publicTeams.forEach(team => {
      const resolvedLocation = formatPublicTeamGroupHeading(team.location);
      if (!groups[resolvedLocation]) {
        groups[resolvedLocation] = [];
      }
      groups[resolvedLocation].push(team);
    });
    return groups;
  }, [publicTeams]);

  const trimmedSearchQuery = searchQuery.trim();
  const isDuplicatePendingSearch = loading && Boolean(trimmedSearchQuery) && pendingRequestKey === publicTeamRequestKey(trimmedSearchQuery);
  const loadingStatusCopy = pendingMode === 'search' && pendingSearchQuery
    ? `Searching public teams for "${pendingSearchQuery}".`
    : 'Browsing teams across all regions.';

  return (
    <section className="app-card p-3 sm:p-4 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-gray-950 sm:text-2xl">Discover Public Teams</h2>
          <p className="mt-1 text-xs font-semibold text-gray-500 sm:text-sm">Browse public teams and open their public-safe profile.</p>
        </div>
        {showBackLink ? (
          <Link to="/teams" className="ghost-button !min-h-10 !px-3 text-sm">
            Back to Teams
          </Link>
        ) : null}
      </div>

      <div className="flex gap-2">
        <label className="sr-only" htmlFor="public-team-location-search">Search by team, city, state, or zip</label>
        <input
          id="public-team-location-search"
          type="text"
          className="auth-input flex-1 !min-h-10 !px-3 !py-2 text-sm"
          placeholder="Search by team, city, state, or zip"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              handleSearch();
            }
          }}
        />
        <button
          type="button"
          className="primary-button !min-h-10 !px-3 text-sm"
          onClick={handleSearch}
          disabled={loading && (!trimmedSearchQuery || isDuplicatePendingSearch)}
          aria-label="Search public teams"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Search className="h-4 w-4" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">Search</span>
        </button>
        {searchQuery || activeSearchQuery || pendingSearchQuery ? (
          <button
            type="button"
            className="ghost-button !min-h-10 !px-3 text-sm"
            onClick={handleClear}
            aria-label="Clear public team search"
          >
            <XCircle className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Clear</span>
          </button>
        ) : null}
      </div>

      {!hasSearched && !loading ? (
        <div className="rounded-xl border border-dashed border-gray-300 bg-gray-50 p-6 text-center">
          <Users className="mx-auto h-8 w-8 text-gray-400" aria-hidden="true" />
          <div className="mt-3 text-sm font-black text-gray-900">Search for public teams near you</div>
          <div className="mt-1 text-xs font-semibold text-gray-500">Search by team name, city, state, or zip code, or browse all public teams.</div>
          <button
            type="button"
            className="ghost-button mt-4 !min-h-10 !px-3 text-sm"
            onClick={handleBrowseAll}
            disabled={loading}
          >
            Browse all public teams
          </button>
        </div>
      ) : loading && !appending && !publicTeams.length ? (
        <div className="app-card p-6 text-center">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary-600" aria-hidden="true" />
          <div className="mt-3 text-sm font-black text-gray-900">Loading public teams</div>
          <div className="mt-1 text-xs font-semibold text-gray-500">{loadingStatusCopy}</div>
        </div>
      ) : error ? (
        <Status tone="error" message={error} />
      ) : Object.keys(groupedTeams).length ? (
        <div className="space-y-4">
          <p className="text-sm font-bold text-gray-700" aria-live="polite">{formatPublicTeamResultsSummary(publicTeams.length, activeSearchQuery)}</p>
          {Object.entries(groupedTeams).map(([location, teams]) => (
            <div key={location} className="space-y-2">
              <h3 className="text-lg font-black text-gray-950">{location}</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {teams.map(team => (
                  <PublicTeamCard key={team.teamId} team={team} rosterCountLoading={rosterCountsLoading.has(team.teamId)} showRosterCount={showRosterCounts} />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : !nextCursor ? (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-center">
          <div className="text-sm font-semibold text-gray-500">
            No public teams found {activeSearchQuery ? `for "${activeSearchQuery}"` : ''}. Try a different search or browse all public teams.
          </div>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <button
              type="button"
              className="primary-button w-full justify-center !min-h-10 !px-4 text-sm sm:w-auto"
              onClick={handleBrowseAll}
              disabled={loading && pendingRequestKey === publicTeamRequestKey(undefined)}
            >
              Browse all public teams
            </button>
            <button
              type="button"
              className="ghost-button w-full justify-center !min-h-10 !px-4 text-sm sm:w-auto"
              onClick={handleClear}
            >
              Clear search
            </button>
          </div>
        </div>
      ) : null}
      <p role="status" className={pageNotice ? 'mt-4 text-center text-sm font-semibold text-gray-700' : 'sr-only'}>
        {pageNotice}
      </p>
      {nextCursor && !error ? (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            className="ghost-button !min-h-10 !px-4 text-sm"
            onClick={handleLoadMore}
            disabled={loading}
          >
            {appending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            <span>Load more teams</span>
          </button>
        </div>
      ) : null}
    </section>
  );
}

function PublicTeamCard({ team, rosterCountLoading, showRosterCount }: { team: ParentHomeTeam; rosterCountLoading: boolean; showRosterCount: boolean }) {
  const hasRosterCount = typeof team.publicRosterCount === 'number';
  const rosterCountLabel = rosterCountLoading
    ? 'Loading roster count'
    : hasRosterCount
    ? `${team.publicRosterCount}${team.publicRosterCountCapped ? '+' : ''} player${team.publicRosterCount === 1 && !team.publicRosterCountCapped ? '' : 's'}`
    : 'Roster count unavailable';

  return (
    <article className="min-w-0 rounded-2xl border border-gray-200 bg-white p-3 shadow-sm">
      <div className="flex min-w-0 items-center gap-3">
        <TeamAvatar name={team.teamName} photoUrl={team.photoUrl} />
        <span className="min-w-0 flex-1">
          <span className="truncate text-sm font-black text-gray-950">{team.teamName}</span>
          <span className="mt-0.5 block truncate text-xs font-semibold text-gray-500">{team.location || 'Location Unknown'}</span>
          {showRosterCount ? <span className="mt-1 flex min-w-0 flex-wrap gap-1.5">
            <TeamLauncherChip label={rosterCountLabel} />
          </span> : null}
        </span>
      </div>

      <Link
        to={`/teams/${encodeURIComponent(team.teamId)}/public`}
        className="primary-button mt-3 w-full justify-center !min-h-11 text-sm"
      >
        View {team.teamName} public team
      </Link>
    </article>
  );
}
