import { getTeamBannerUrl } from './adapters/legacyTeamBanner';
import { discoverPublicTeams, getPublicTeamGamesProjection, getPublicTeamProfile, getPublicTeamRosterCount, type PublicTeamProjectedGame, type PublicTeamRosterCount } from './adapters/legacyPublicTeamsDb';
import {
    clearAppDataCache,
    getAppDataCacheInvalidationToken,
    publicTeamsListingCachePrefix,
    subscribeAppDataCacheClear
} from './appDataCache';
import { type ParentHomeTeam } from './homeLogic';
import { computeNativeStandings } from './adapters/legacyNativeStandings';

export const PUBLIC_TEAMS_LISTING_FRESH_TTL_MS = 30 * 1000;
export const PUBLIC_TEAMS_LISTING_MAX_STALE_MS = 5 * 60 * 1000;
const PUBLIC_TEAMS_LISTING_MAX_ENTRIES = 50;
const DEFAULT_PUBLIC_TEAMS_PAGE_SIZE = 24;
const MAX_PUBLIC_TEAMS_PAGE_SIZE = 100;

type PublicTeamsListingCacheEntry = {
    value: PublicTeamsPage;
    freshUntil: number;
    staleUntil: number;
};

type PublicTeamsListingInFlightEntry = {
    promise: Promise<PublicTeamsPage>;
    invalidationToken: string;
    onRefreshCallbacks: Set<(page: PublicTeamsPage) => void>;
    onRefreshErrorCallbacks: Set<(error: unknown) => void>;
};

const publicTeamsListingCache = new Map<string, PublicTeamsListingCacheEntry>();
const publicTeamsListingInFlight = new Map<string, PublicTeamsListingInFlightEntry>();
const publicTeamsKeyLoadGeneration = new Map<string, number>();
const publicTeamsKeyCommittedGeneration = new Map<string, number>();
let publicTeamsLocalInvalidationVersion = 0;

function clearPublicTeamsListingCacheInternal(): void {
    publicTeamsLocalInvalidationVersion += 1;
    publicTeamsListingCache.clear();
    publicTeamsListingInFlight.clear();
    publicTeamsKeyLoadGeneration.clear();
    publicTeamsKeyCommittedGeneration.clear();
}

subscribeAppDataCacheClear?.((prefix) => {
    if (
        !prefix
        || publicTeamsListingCachePrefix.startsWith(prefix)
        || prefix.startsWith(publicTeamsListingCachePrefix)
    ) {
        clearPublicTeamsListingCacheInternal();
    }
});

export function invalidatePublicTeamsListingCache(): void {
    clearPublicTeamsListingCacheInternal();
    clearAppDataCache?.(publicTeamsListingCachePrefix);
}

const PUBLIC_ROSTER_COUNT_CONCURRENCY = 6;
let activePublicRosterCountRequests = 0;
type PendingPublicRosterCountRequest = {
    run: () => void;
    reject: (reason: unknown) => void;
    signal?: AbortSignal;
    abortListener?: () => void;
};
const pendingPublicRosterCountRequests: PendingPublicRosterCountRequest[] = [];

function publicRosterCountAbortError(): Error {
    const error = new Error('Public team roster-count hydration was canceled.');
    error.name = 'AbortError';
    return error;
}

function runNextPublicRosterCountRequests(): void {
    while (activePublicRosterCountRequests < PUBLIC_ROSTER_COUNT_CONCURRENCY) {
        const pendingRequest = pendingPublicRosterCountRequests.shift();
        if (!pendingRequest) return;
        if (pendingRequest.abortListener) {
            pendingRequest.signal?.removeEventListener('abort', pendingRequest.abortListener);
        }
        if (pendingRequest.signal?.aborted) {
            pendingRequest.reject(publicRosterCountAbortError());
            continue;
        }
        pendingRequest.run();
    }
}

function getBoundedPublicTeamRosterCount(teamId: string, signal?: AbortSignal): Promise<PublicTeamRosterCount> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(publicRosterCountAbortError());
            return;
        }

        const runRequest = () => {
            activePublicRosterCountRequests += 1;
            void getPublicTeamRosterCount(teamId)
                .then(resolve, reject)
                .finally(() => {
                    activePublicRosterCountRequests -= 1;
                    runNextPublicRosterCountRequests();
                });
        };

        if (activePublicRosterCountRequests < PUBLIC_ROSTER_COUNT_CONCURRENCY) {
            runRequest();
        } else {
            const pendingRequest: PendingPublicRosterCountRequest = { run: runRequest, reject, signal };
            if (signal) {
                pendingRequest.abortListener = () => {
                    const pendingIndex = pendingPublicRosterCountRequests.indexOf(pendingRequest);
                    if (pendingIndex === -1) return;
                    pendingPublicRosterCountRequests.splice(pendingIndex, 1);
                    reject(publicRosterCountAbortError());
                };
                signal.addEventListener('abort', pendingRequest.abortListener, { once: true });
            }
            pendingPublicRosterCountRequests.push(pendingRequest);
        }
    });
}

export type PublicTeamsPage = {
    teams: ParentHomeTeam[];
    nextCursor: unknown | null;
};

export type PublicTeamsPageOptions = {
    searchText?: string;
    locationFilter?: string;
    cursor?: unknown | null;
    pageSize?: number;
    includeRosterCounts?: boolean;
    viewerUserId?: string | null;
    visibilityContext?: string | null;
    staleWhileRevalidate?: boolean;
    forceRefresh?: boolean;
    onBackgroundRefresh?: (page: PublicTeamsPage) => void;
    onBackgroundRefreshError?: (error: unknown) => void;
};

export type PublicTeamProfile = {
    id: string;
    name: string;
    sport: string | null;
    description: string | null;
    photoUrl: string | null;
    bannerUrl?: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    location: string | null;
    leagueUrl: string | null;
    standingsConfig: PublicStandingsConfig | null;
    standings: PublicTeamStandings | null;
};

export type PublicTeamStandings = {
    label: string;
    rows: Array<Record<string, any>>;
    currentRow: Record<string, any> | null;
};

export type PublicStandingsConfig = {
    enabled: boolean;
    rankingMode: 'points' | 'win_pct';
    points: {
        win: number | null;
        tie: number | null;
        loss: number | null;
    } | null;
    maxGoalDiff: number | null;
    tiebreakers: string[];
    twoTeamTiebreakers: string[];
    multiTeamTiebreakers: string[];
};

export type PublicStandingsTournament = {
    divisionName?: string;
    division?: string;
    poolName?: string;
};

export type PublicTeamStandingsInput = {
    id: string;
    date: Date;
    homeTeam: string;
    awayTeam: string;
    homeScore: number;
    awayScore: number;
    status: 'completed';
    tournament?: PublicStandingsTournament;
};

export type PublicTeamRecentResult = {
    id: string;
    date: Date;
    opponent: string;
    teamScore: number;
    opponentScore: number;
    result: 'win' | 'loss' | 'draw';
};

type NormalizedPublicCompletedGame = {
    standings: PublicTeamStandingsInput;
    recentResult: PublicTeamRecentResult;
};

const PUBLIC_TEAM_RECENT_RESULTS_LIMIT = 5;

function normalizePublicTeamSearchText(value: string | null | undefined): string {
    return String(value || '').trim().toLowerCase();
}

function teamLocation(team: { city?: string | null; state?: string | null; zip?: string | null }): string | null {
    if (team.city && team.state) return `${team.city}, ${team.state}`;
    if (team.zip) return team.zip;
    return null;
}

function publicHttpUrl(value: unknown): string | null {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const url = new URL(value.trim());
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
            ? url.toString()
            : null;
    } catch {
        return null;
    }
}

function finiteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function publicStringList(value: unknown, maxItems = 20, maxLength = 40): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, maxLength))
        .filter(Boolean)
        .slice(0, maxItems);
}

function normalizePublicStandingsConfig(value: unknown): PublicStandingsConfig | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const config = value as Record<string, unknown>;
    const points = config.points && typeof config.points === 'object' && !Array.isArray(config.points)
        ? config.points as Record<string, unknown>
        : null;
    const maxGoalDiff = finiteNumber(config.maxGoalDiff);
    return {
        enabled: config.enabled === true,
        rankingMode: config.rankingMode === 'win_pct' ? 'win_pct' : 'points',
        points: points ? {
            win: finiteNumber(points.win),
            tie: finiteNumber(points.tie),
            loss: finiteNumber(points.loss)
        } : null,
        maxGoalDiff: maxGoalDiff !== null && maxGoalDiff > 0 ? maxGoalDiff : null,
        tiebreakers: publicStringList(config.tiebreakers),
        twoTeamTiebreakers: publicStringList(config.twoTeamTiebreakers),
        multiTeamTiebreakers: publicStringList(config.multiTeamTiebreakers)
    };
}

function normalizePublicStandings(value: unknown): PublicTeamStandings | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const standings = value as Record<string, unknown>;
    const rows = Array.isArray(standings.rows)
        ? standings.rows.filter((row): row is Record<string, any> => Boolean(row) && typeof row === 'object' && !Array.isArray(row))
        : [];
    if (!rows.length) return null;
    const currentRow = standings.currentRow && typeof standings.currentRow === 'object' && !Array.isArray(standings.currentRow)
        ? standings.currentRow as Record<string, any>
        : null;
    return {
        label: typeof standings.label === 'string' ? standings.label : '',
        rows,
        currentRow
    };
}

function publicTournamentText(value: unknown): string {
    return typeof value === 'string' ? value.trim().slice(0, 160) : '';
}

function normalizePublicStandingsTournament(value: unknown): PublicStandingsTournament | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const tournament = value as Record<string, unknown>;
    const normalized: PublicStandingsTournament = {};
    const divisionName = publicTournamentText(tournament.divisionName);
    const division = publicTournamentText(tournament.division);
    const poolName = publicTournamentText(tournament.poolName);
    if (divisionName) normalized.divisionName = divisionName;
    if (division) normalized.division = division;
    if (poolName) normalized.poolName = poolName;
    return Object.keys(normalized).length ? normalized : null;
}

function normalizePublicCompletedGame(
    value: PublicTeamProjectedGame,
    teamId: string,
    teamName: string
): NormalizedPublicCompletedGame | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const hasSourceStatus = Object.prototype.hasOwnProperty.call(value, 'sourceStatus');
    const status = String(hasSourceStatus ? value.sourceStatus || '' : value.status || '').trim().toLowerCase();
    const liveStatus = String(value.liveStatus || '').trim().toLowerCase();
    const type = String(value.type || '').trim().toLowerCase();
    const visibility = String(value.visibility || '').trim().toLowerCase();
    const completedStatuses = ['completed', 'complete', 'final', 'finished'];
    const hasCompletedLifecycle = (completedStatuses.includes(status)
        && (!liveStatus || completedStatuses.includes(liveStatus) || liveStatus === 'scheduled'))
        || (!status && completedStatuses.includes(liveStatus));
    if (!hasCompletedLifecycle) return null;
    if (type && type !== 'game') return null;
    if (visibility === 'private' || value.isPrivate === true || value.private === true || value.deleted === true) return null;
    if (value.teamId && String(value.teamId).trim() !== teamId) return null;

    const id = String(value.id || '').trim();
    const opponent = String(value.opponent || '').trim();
    const teamScore = finiteNumber(value.teamScore);
    const opponentScore = finiteNumber(value.opponentScore);
    const date = new Date(String(value.startsAt || ''));
    if (!id || !teamName || !opponent || teamScore === null || opponentScore === null) return null;
    if (teamScore < 0 || opponentScore < 0 || Number.isNaN(date.getTime())) return null;

    const isHome = value.isHome !== false;
    const tournament = normalizePublicStandingsTournament(value.tournament);
    return {
        standings: {
            id,
            date,
            homeTeam: isHome ? teamName : opponent,
            awayTeam: isHome ? opponent : teamName,
            homeScore: isHome ? teamScore : opponentScore,
            awayScore: isHome ? opponentScore : teamScore,
            status: 'completed',
            ...(tournament ? { tournament } : {})
        },
        recentResult: {
            id,
            date,
            opponent,
            teamScore,
            opponentScore,
            result: teamScore > opponentScore ? 'win' : teamScore < opponentScore ? 'loss' : 'draw'
        }
    };
}

type PublicTeamSearchResult = {
    id: string;
    name: string;
    sport?: string | null;
    photoUrl?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
    appAccess?: boolean;
    webAccess?: boolean;
    isPublic?: boolean;
};

function mapPublicTeam(team: PublicTeamSearchResult, rosterCount: PublicTeamRosterCount | null): ParentHomeTeam {
    return {
        teamId: team.id,
        teamName: team.name,
        role: 'Public',
        sport: team.sport ?? null,
        photoUrl: team.photoUrl ?? null,
        location: teamLocation(team),
        city: team.city ?? null,
        state: team.state ?? null,
        zip: team.zip ?? null,
        appAccess: team.appAccess ?? false,
        webAccess: team.webAccess ?? true,
        isPublic: true,
        publicRosterCount: rosterCount?.count ?? null,
        publicRosterCountCapped: rosterCount?.isCapped ?? false,
        players: [],
        nextEvent: null,
        eventCount: 0,
        upcomingEventCount: 0,
        unreadCount: 0,
        openActions: 0,
    };
}

export async function hydratePublicTeamRosterCounts(teams: ParentHomeTeam[], { signal }: { signal?: AbortSignal } = {}): Promise<ParentHomeTeam[]> {
    const hydratedTeams: ParentHomeTeam[] = [];

    for (let index = 0; index < teams.length; index += PUBLIC_ROSTER_COUNT_CONCURRENCY) {
        if (signal?.aborted) return teams;
        const teamBatch = teams.slice(index, index + PUBLIC_ROSTER_COUNT_CONCURRENCY);
        let mappedBatch: ParentHomeTeam[];
        try {
            mappedBatch = await Promise.all(teamBatch.map(async (team) => {
                try {
                    const rosterCount = await getBoundedPublicTeamRosterCount(team.teamId, signal);
                    if (signal?.aborted) throw publicRosterCountAbortError();
                    return {
                        ...team,
                        publicRosterCount: rosterCount.count,
                        publicRosterCountCapped: rosterCount.isCapped
                    };
                } catch (error) {
                    if (signal?.aborted) throw error;
                    // A legacy roster can contain a document that is not publicly
                    // readable. Preserve that boundary and omit the count instead
                    // of falling back to fetching roster records or showing zero.
                    return {
                        ...team,
                        publicRosterCount: null,
                        publicRosterCountCapped: false
                    };
                }
            }));
        } catch (error) {
            if (signal?.aborted) return teams;
            throw error;
        }
        hydratedTeams.push(...mappedBatch);
    }

    return hydratedTeams;
}

function matchesPublicTeamSearch(team: { name?: string | null; city?: string | null; state?: string | null; zip?: string | null }, searchText: string): boolean {
    const normalizedSearchText = normalizePublicTeamSearchText(searchText);
    if (!normalizedSearchText) {
        return true;
    }

    const normalizedName = normalizePublicTeamSearchText(team.name);
    const normalizedCity = normalizePublicTeamSearchText(team.city);
    const normalizedState = String(team.state || '').trim().toLowerCase();
    const normalizedZip = String(team.zip || '').trim();
    const location = normalizePublicTeamSearchText(teamLocation(team) || '');
    const searchTokens = normalizedSearchText.split(/[\s,]+/).filter(Boolean);
    const teamFields = [normalizedName, normalizedCity, normalizedState, normalizedZip, location].filter(Boolean);
    const combinedFields = teamFields.join(' ');

    if (/^\d{1,5}$/.test(normalizedSearchText)) {
        return normalizedZip.startsWith(normalizedSearchText);
    }

    if (teamFields.some((field) => field.includes(normalizedSearchText))) {
        return true;
    }

    if (/^[a-z]{2}$/.test(normalizedSearchText)) {
        return normalizedState === normalizedSearchText;
    }

    return searchTokens.every((token) => combinedFields.includes(token));
}

function normalizePublicTeamsCacheSearchKey(value: string | null | undefined): string {
    return String(value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
        .slice(0, 120);
}

function normalizePublicTeamsCachePageSize(value: unknown): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return DEFAULT_PUBLIC_TEAMS_PAGE_SIZE;
    return Math.min(Math.max(Math.floor(parsed), 1), MAX_PUBLIC_TEAMS_PAGE_SIZE);
}

function normalizePublicTeamsVisibilityKey(options: Pick<PublicTeamsPageOptions, 'viewerUserId' | 'visibilityContext'>): string {
    const normalizedViewerUid = String(options.viewerUserId ?? '').trim();
    const explicitVisibility = String(options.visibilityContext ?? '').trim();
    const accountKey = normalizedViewerUid ? `user:${normalizedViewerUid}` : 'anonymous';
    return explicitVisibility ? `${accountKey}|${explicitVisibility}` : accountKey;
}

function serializeCanonicalJsonValue(value: unknown, seen: WeakSet<object>): string | null {
    if (value === null) return 'null';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'boolean') return String(value);
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
    if (typeof value !== 'object') return null;
    if (seen.has(value)) return null;

    if (Array.isArray(value)) {
        seen.add(value);
        const items: string[] = [];
        for (const item of value) {
            const serialized = serializeCanonicalJsonValue(item, seen);
            if (serialized === null) return null;
            items.push(serialized);
        }
        seen.delete(value);
        return `[${items.join(',')}]`;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        return null;
    }

    seen.add(value);
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const key of keys) {
        if (record[key] === undefined) continue;
        const serialized = serializeCanonicalJsonValue(record[key], seen);
        if (serialized === null) return null;
        entries.push(`${JSON.stringify(key)}:${serialized}`);
    }
    seen.delete(value);
    return `{${entries.join(',')}}`;
}

function serializePublicTeamsCursorKey(cursor: unknown): string | null {
    if (cursor === null || cursor === undefined || cursor === '') return 'null';
    if (typeof cursor === 'string') return `s:${JSON.stringify(cursor)}`;
    if (typeof cursor === 'boolean') return `b:${String(cursor)}`;
    if (typeof cursor === 'number') return Number.isFinite(cursor) ? `n:${String(cursor)}` : null;
    const serializedObject = serializeCanonicalJsonValue(cursor, new WeakSet());
    return serializedObject === null ? null : `o:${serializedObject}`;
}

function getPublicTeamsCacheInvalidationToken(): string {
    const appToken = getAppDataCacheInvalidationToken?.(publicTeamsListingCachePrefix) ?? '0:0';
    return `${appToken}:${publicTeamsLocalInvalidationVersion}`;
}

function buildPublicTeamsListingCacheKey(
    options: Pick<PublicTeamsPageOptions, 'searchText' | 'locationFilter' | 'cursor' | 'pageSize' | 'includeRosterCounts' | 'viewerUserId' | 'visibilityContext'>,
    invalidationToken: string
): string | null {
    const cursorKey = serializePublicTeamsCursorKey(options.cursor);
    if (cursorKey === null) return null;
    const normalizedSearchKey = normalizePublicTeamsCacheSearchKey(options.searchText ?? options.locationFilter);
    const normalizedPageSize = normalizePublicTeamsCachePageSize(options.pageSize);
    const visibilityKey = normalizePublicTeamsVisibilityKey(options);
    return JSON.stringify({
        v: invalidationToken,
        ctx: visibilityKey,
        q: normalizedSearchKey,
        c: cursorKey,
        p: normalizedPageSize,
        r: options.includeRosterCounts === false ? 0 : 1
    });
}

function clonePublicTeamsPage(page: PublicTeamsPage): PublicTeamsPage {
    return {
        teams: page.teams.map((team) => ({
            ...team,
            players: Array.isArray(team.players) ? [...team.players] : []
        })),
        nextCursor: page.nextCursor
    };
}

function readPublicTeamsListingCacheEntry(cacheKey: string, now: number): PublicTeamsListingCacheEntry | undefined {
    const entry = publicTeamsListingCache.get(cacheKey);
    if (!entry) return undefined;
    if (entry.staleUntil <= now) {
        publicTeamsListingCache.delete(cacheKey);
        return undefined;
    }
    publicTeamsListingCache.delete(cacheKey);
    publicTeamsListingCache.set(cacheKey, entry);
    return entry;
}

function writePublicTeamsListingCacheEntry(cacheKey: string, page: PublicTeamsPage, now: number): void {
    const freshUntil = now + PUBLIC_TEAMS_LISTING_FRESH_TTL_MS;
    const staleUntil = freshUntil + PUBLIC_TEAMS_LISTING_MAX_STALE_MS;
    publicTeamsListingCache.delete(cacheKey);
    publicTeamsListingCache.set(cacheKey, {
        value: clonePublicTeamsPage(page),
        freshUntil,
        staleUntil
    });
    while (publicTeamsListingCache.size > PUBLIC_TEAMS_LISTING_MAX_ENTRIES) {
        const oldestKey = publicTeamsListingCache.keys().next().value;
        if (oldestKey === undefined) break;
        publicTeamsListingCache.delete(oldestKey);
        if (!publicTeamsListingInFlight.has(oldestKey)) {
            publicTeamsKeyLoadGeneration.delete(oldestKey);
            publicTeamsKeyCommittedGeneration.delete(oldestKey);
        }
    }
}

async function fetchUncachedPublicTeamsPage({
    normalizedSearchText,
    cursor,
    pageSize,
    includeRosterCounts
}: {
    normalizedSearchText: string;
    cursor: unknown | null;
    pageSize: number;
    includeRosterCounts: boolean;
}): Promise<PublicTeamsPage> {
    const result = await discoverPublicTeams({
        searchText: normalizedSearchText,
        cursor,
        pageSize
    });
    const matchingTeams = result.teams
        .filter((team: { name?: string | null; city?: string | null; state?: string | null; zip?: string | null }) => matchesPublicTeamSearch(team, normalizedSearchText));
    const lightweightTeams = matchingTeams.map((team: PublicTeamSearchResult) => mapPublicTeam(team, null));
    const teams = includeRosterCounts
        ? await hydratePublicTeamRosterCounts(lightweightTeams)
        : lightweightTeams;

    return {
        teams,
        nextCursor: result.nextCursor || null
    };
}

function startPublicTeamsListingRequest({
    cacheKey,
    invalidationToken,
    normalizedSearchText,
    cursor,
    pageSize,
    includeRosterCounts,
    onBackgroundRefresh,
    onBackgroundRefreshError
}: {
    cacheKey: string;
    invalidationToken: string;
    normalizedSearchText: string;
    cursor: unknown | null;
    pageSize: number;
    includeRosterCounts: boolean;
    onBackgroundRefresh?: (page: PublicTeamsPage) => void;
    onBackgroundRefreshError?: (error: unknown) => void;
}): PublicTeamsListingInFlightEntry {
    const onRefreshCallbacks = new Set<(page: PublicTeamsPage) => void>();
    const onRefreshErrorCallbacks = new Set<(error: unknown) => void>();
    if (onBackgroundRefresh) onRefreshCallbacks.add(onBackgroundRefresh);
    if (onBackgroundRefreshError) onRefreshErrorCallbacks.add(onBackgroundRefreshError);

    const inFlightEntry: PublicTeamsListingInFlightEntry = {
        promise: Promise.resolve({ teams: [], nextCursor: null }),
        invalidationToken,
        onRefreshCallbacks,
        onRefreshErrorCallbacks
    };

    const loadGeneration = (publicTeamsKeyLoadGeneration.get(cacheKey) ?? 0) + 1;
    publicTeamsKeyLoadGeneration.set(cacheKey, loadGeneration);

    inFlightEntry.promise = fetchUncachedPublicTeamsPage({
        normalizedSearchText,
        cursor,
        pageSize,
        includeRosterCounts
    }).then((page) => {
        if (publicTeamsListingInFlight.get(cacheKey) === inFlightEntry) {
            publicTeamsListingInFlight.delete(cacheKey);
        }
        if (
            invalidationToken === getPublicTeamsCacheInvalidationToken()
            && loadGeneration >= (publicTeamsKeyCommittedGeneration.get(cacheKey) ?? 0)
        ) {
            publicTeamsKeyCommittedGeneration.set(cacheKey, loadGeneration);
            writePublicTeamsListingCacheEntry(cacheKey, page, Date.now());
            onRefreshCallbacks.forEach((callback) => {
                try {
                    callback(clonePublicTeamsPage(page));
                } catch {
                    // Ignore subscriber errors during background fanout.
                }
            });
        }
        return page;
    }).catch((error) => {
        if (publicTeamsListingInFlight.get(cacheKey) === inFlightEntry) {
            publicTeamsListingInFlight.delete(cacheKey);
        }
        if (invalidationToken === getPublicTeamsCacheInvalidationToken()) {
            onRefreshErrorCallbacks.forEach((callback) => {
                try {
                    callback(error);
                } catch {
                    // Ignore subscriber error callbacks.
                }
            });
        }
        throw error;
    });

    publicTeamsListingInFlight.set(cacheKey, inFlightEntry);
    return inFlightEntry;
}

export function getCachedPublicTeamsPage({
    searchText,
    locationFilter,
    cursor = null,
    pageSize = DEFAULT_PUBLIC_TEAMS_PAGE_SIZE,
    includeRosterCounts = true,
    viewerUserId = null,
    visibilityContext = null
}: Pick<PublicTeamsPageOptions, 'searchText' | 'locationFilter' | 'cursor' | 'pageSize' | 'includeRosterCounts' | 'viewerUserId' | 'visibilityContext'> = {}): PublicTeamsPage | null {
    const invalidationToken = getPublicTeamsCacheInvalidationToken();
    const cacheKey = buildPublicTeamsListingCacheKey({
        searchText,
        locationFilter,
        cursor,
        pageSize,
        includeRosterCounts,
        viewerUserId,
        visibilityContext
    }, invalidationToken);
    if (!cacheKey) return null;
    const entry = readPublicTeamsListingCacheEntry(cacheKey, Date.now());
    return entry ? clonePublicTeamsPage(entry.value) : null;
}

export async function getPublicTeamsPage({
    searchText,
    locationFilter,
    cursor = null,
    pageSize = DEFAULT_PUBLIC_TEAMS_PAGE_SIZE,
    includeRosterCounts = true,
    viewerUserId = null,
    visibilityContext = null,
    staleWhileRevalidate = false,
    forceRefresh = false,
    onBackgroundRefresh,
    onBackgroundRefreshError
}: PublicTeamsPageOptions = {}): Promise<PublicTeamsPage> {
    const normalizedSearchText = String(searchText ?? locationFilter ?? '').trim();
    const invalidationToken = getPublicTeamsCacheInvalidationToken();
    const cacheKey = buildPublicTeamsListingCacheKey({
        searchText: normalizedSearchText,
        cursor,
        pageSize,
        includeRosterCounts,
        viewerUserId,
        visibilityContext
    }, invalidationToken);

    if (!cacheKey) {
        return fetchUncachedPublicTeamsPage({
            normalizedSearchText,
            cursor,
            pageSize,
            includeRosterCounts
        });
    }

    const now = Date.now();
    const existing = readPublicTeamsListingCacheEntry(cacheKey, now);
    const inFlight = publicTeamsListingInFlight.get(cacheKey);

    if (!forceRefresh && existing && existing.freshUntil > now) {
        return clonePublicTeamsPage(existing.value);
    }

    if (!forceRefresh && staleWhileRevalidate && existing && existing.staleUntil > now) {
        if (inFlight && inFlight.invalidationToken === invalidationToken) {
            if (onBackgroundRefresh) inFlight.onRefreshCallbacks.add(onBackgroundRefresh);
            if (onBackgroundRefreshError) inFlight.onRefreshErrorCallbacks.add(onBackgroundRefreshError);
        } else {
            const refreshEntry = startPublicTeamsListingRequest({
                cacheKey,
                invalidationToken,
                normalizedSearchText,
                cursor,
                pageSize,
                includeRosterCounts,
                onBackgroundRefresh,
                onBackgroundRefreshError
            });
            refreshEntry.promise.catch(() => undefined);
        }
        return clonePublicTeamsPage(existing.value);
    }

    if (!forceRefresh && inFlight && inFlight.invalidationToken === invalidationToken) {
        return inFlight.promise.then(clonePublicTeamsPage);
    }

    const requestEntry = startPublicTeamsListingRequest({
        cacheKey,
        invalidationToken,
        normalizedSearchText,
        cursor,
        pageSize,
        includeRosterCounts
    });
    return requestEntry.promise.then(clonePublicTeamsPage);
}

export async function getPublicTeamsByLocation(locationFilter?: string): Promise<ParentHomeTeam[]> {
    const result = await getPublicTeamsPage({ searchText: locationFilter });
    return result.teams;
}

export async function getPublicTeamDetail(teamId: string): Promise<PublicTeamProfile> {
    const normalizedTeamId = String(teamId || '').trim();
    if (!normalizedTeamId) throw new Error('Team ID is required.');
    const team = await getPublicTeamProfile(normalizedTeamId);
    const status = String(team?.status || '').trim().toLowerCase();
    if (String(team?.id || '').trim() !== normalizedTeamId || !team?.name || team.isPublic !== true || team.active === false || team.archived === true || ['archived', 'inactive', 'disabled'].includes(status)) {
        throw new Error('Public team not found.');
    }
    return {
        id: String(team.id),
        name: String(team.name),
        sport: team.sport ? String(team.sport) : null,
        description: team.description ? String(team.description) : null,
        photoUrl: team.photoUrl ? String(team.photoUrl) : null,
        bannerUrl: getTeamBannerUrl(team.bannerUrl),
        city: team.city ? String(team.city) : null,
        state: team.state ? String(team.state) : null,
        zip: team.zip ? String(team.zip) : null,
        location: teamLocation(team),
        leagueUrl: publicHttpUrl(team.leagueUrl),
        standingsConfig: normalizePublicStandingsConfig(team.standingsConfig),
        standings: normalizePublicStandings(team.standings)
    };
}

export type GetPublicTeamStandingsOptions = {
    team?: PublicTeamProfile | null;
};

const inFlightPublicCompletedGames = new Map<string, Promise<NormalizedPublicCompletedGame[]>>();

function getNormalizedPublicCompletedGames(teamId: string): Promise<NormalizedPublicCompletedGame[]> {
    const normalizedTeamId = String(teamId || '').trim();
    if (!normalizedTeamId) return Promise.reject(new Error('Team ID is required.'));

    const existingRequest = inFlightPublicCompletedGames.get(normalizedTeamId);
    if (existingRequest) return existingRequest;

    const request = (async () => {
        const projection = await getPublicTeamGamesProjection(normalizedTeamId);
        const projectionTeamId = String(projection?.team?.id || '').trim();
        const teamName = String(projection?.team?.name || '').trim();
        if (projectionTeamId !== normalizedTeamId || !teamName) {
            throw new Error('Public team not found.');
        }
        return (Array.isArray(projection.games) ? projection.games : [])
            .map((game) => normalizePublicCompletedGame(game, normalizedTeamId, teamName))
            .filter((game): game is NormalizedPublicCompletedGame => game !== null);
    })();

    const trackedRequest = request.finally(() => {
        if (inFlightPublicCompletedGames.get(normalizedTeamId) === trackedRequest) {
            inFlightPublicCompletedGames.delete(normalizedTeamId);
        }
    });
    inFlightPublicCompletedGames.set(normalizedTeamId, trackedRequest);
    return trackedRequest;
}

export async function getPublicTeamStandingsInputs(teamId: string): Promise<PublicTeamStandingsInput[]> {
    return (await getNormalizedPublicCompletedGames(teamId)).map((game) => game.standings);
}

/** Build the privacy-safe subset of native standings rows for the configured mode. */
export function buildPublicTeamStandings(
    teamName: string,
    standingsConfig: PublicStandingsConfig | null,
    games: PublicTeamStandingsInput[]
): PublicTeamStandings | null {
    if (!teamName || !standingsConfig?.enabled) return null;

    const rows = computeNativeStandings(games, standingsConfig)
        .map((row: Record<string, any>) => standingsConfig.rankingMode === 'win_pct'
            ? {
                rank: row.rank,
                team: row.team,
                record: row.record,
                winPct: row.winPct
            }
            : {
                rank: row.rank,
                team: row.team,
                record: row.record,
                points: row.points
            });

    return {
        label: standingsConfig.rankingMode === 'win_pct' ? 'Win percentage' : 'Points table',
        rows,
        currentRow: rows.find((row: { team: unknown }) => row.team === teamName) || null
    };
}

export async function getPublicTeamStandings(
    teamId: string,
    options?: GetPublicTeamStandingsOptions
): Promise<PublicTeamStandings | null> {
    const normalizedTeamId = String(teamId || '').trim();
    if (!normalizedTeamId) throw new Error('Team ID is required.');
    const preloadedTeam = options?.team;
    const hasPreloadedProfile = Boolean(
        preloadedTeam
        && String(preloadedTeam.id || '').trim() === normalizedTeamId
        && String(preloadedTeam.name || '').trim()
        && preloadedTeam.standingsConfig !== undefined
    );
    const team = hasPreloadedProfile
        ? (preloadedTeam as PublicTeamProfile)
        : await getPublicTeamDetail(normalizedTeamId);
    const standingsConfig = team.standingsConfig;
    if (!standingsConfig?.enabled) return null;
    const games = await getPublicTeamStandingsInputs(normalizedTeamId);
    return buildPublicTeamStandings(team.name, standingsConfig, games);
}

export async function getPublicTeamRecentResults(teamId: string): Promise<PublicTeamRecentResult[]> {
    return (await getNormalizedPublicCompletedGames(teamId))
        .map((game) => game.recentResult)
        .sort((left, right) => right.date.getTime() - left.date.getTime() || left.id.localeCompare(right.id))
        .slice(0, PUBLIC_TEAM_RECENT_RESULTS_LIMIT);
}
