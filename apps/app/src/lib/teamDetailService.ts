import { PLAYER_STAT_CONFIG_ERROR, validatePlayerStatConfig } from './adapters/legacyStatConfig';
import { getTeamBannerUrl } from './adapters/legacyTeamBanner';
import { readParentPlayer, readParentTeam, readParentRoster } from './adapters/parentAccessDb';
import {
  addTeamAdminEmail,
  applyRosterCsvImportOperations,
  buildPlayerLeaderboardSnapshot,
  buildRosterStatisticsTable,
  buildTeamStaffPermissionsViewModel,
  buildTrackingStatusPayload,
  calculateSeasonRecord,
  collectRosterParentContacts,
  collection,
  computeNativeStandings,
  createConfig,
  db,
  deactivatePlayer,
  deleteLegacyImageUpload,
  deleteTeam,
  describeScheduleReminderWindow,
  doc,
  getAdSpaceSponsors,
  getAggregatedStatsForGames,
  getConfigs,
  getDoc,
  getDocs,
  getGames,
  getLocalAttractionSponsors,
  getPlayerTrackingStatuses,
  getPlayerPrivateProfile,
  getPlayers,
  getPlayersWithPrivateRosterContacts,
  getPublicTrackingItems,
  getRosterFieldDefinitions,
  getTeam,
  getTeamScorePair,
  getVisiblePlayerTrackingSummary,
  functions,
  grantScorekeeperAccess,
  grantTeamMediaManagerAccess,
  grantVideographerAccess,
  hasFullTeamAccess,
  httpsCallable,
  inviteAdmin,
  inviteExistingTeamAdmin,
  inviteParent,
  listSeasonLabels,
  mergeStandardRosterFieldDefinitions,
  normalizeAdminEmailList,
  normalizeScheduleNotificationSettings,
  normalizeStatTrackerConfig,
  normalizeTrackingStatus,
  query,
  queueInviteEmail,
  reactivatePlayer,
  revokeScorekeeperAccess,
  revokeTeamMediaManagerAccess,
  revokeVideographerAccess,
  selectAnalyticsConfig,
  sendInviteEmail,
  serverTimestamp,
  setDoc,
  setTeamTrackingStatus,
  splitRosterProfileValuesByVisibility,
  summarizeTrackingStatus,
  updateConfig,
  updateDoc,
  updateTeam,
  uploadPlayerPhoto,
  uploadTeamPhoto,
  validateRosterProfileValues,
  where
} from './adapters/legacyTeamDetail';
import { isTeamActive, type TeamVisibilityRecord } from './adapters/legacyTeamVisibility';
import { firebaseAuth, getNativeAuthIdToken } from './authService';
import {
  aggregateCoverageAwareSeasonStats,
  aggregateCoverageAwareTeamStats,
  getCoverageAwareStatValue,
  getDiamondPublicPlayerStatsCollectionPath,
  getManagerDiamondStatCatalog,
  getPublicDiamondStatCatalog,
  isDiamondV2Game,
  resolveDiamondManagerStatDocuments,
  resolveDiamondManagerTeamStatDocument,
  resolveDiamondPublicStatDocuments,
  resolveDiamondPublicTeamStatDocument,
  type CoverageAwareStatPresentation
} from './adapters/legacyDiamondStatPresentation';
import {
  DIAMOND_MANAGER_STATS_MAX_GAMES,
  DIAMOND_MANAGER_STATS_MAX_PLAYERS,
  loadDiamondManagerStats,
  type DiamondManagerStatsReadResult
} from './diamondManagerStatsService';
import { buildActivationPinnedDiamondPresentationConfig, currentDiamondStatConfigMatchesActivation } from './diamondStatConfigSnapshot';
import { buildPublicTeamGamesIcsUrl as buildPublicTeamGamesIcsUrlFromRuntime } from './calendarFeedUrls';
import { getPrimaryAppCheckHeaders } from './adapters/legacyFirebaseAppCheck';
import { isRetryableReadTransportError, raceFirstSuccessfulRead } from './adapters/legacyHedgedRead';
import {
  clearAppDataCache,
  publicTeamsListingCachePrefix,
  getParentHomeSecondaryCacheKey,
  getParentScheduleScopeCacheKey,
  getParentScheduleSummaryCacheKey,
  getTeamsSummaryBootstrapCacheKey,
  invalidateCachedAppData
} from './appDataCache';
import { buildAppAcceptInviteUrl } from './inviteUrls';
import { createLogger } from './logger';
import { getNativeRestDedupKey, loadDedupedNativeRestRequest, shouldDedupNativeRestRequest } from './nativeRestDedup';
import { isNativeRuntime as isNativeAppRuntime } from './nativeRuntime';
import { loadProfileDocument } from './profileService';
import {
  getParentScopeLinkKeys,
  isActiveParentPlayer,
  mergeParentAccessUser,
  parseParentPlayerKey,
  playerListsParent,
  withParentAccessRetry
} from './parentAccessScope';
import { listNativeFirestoreCollectionPages, nativeFirestoreListDefaultPageSize } from './nativeFirestoreListPager';
import { trackerId, trackerRestPage, trackerRestRow } from './scheduleTrackerInventory';
import { normalizeOptionalHttpUrl, parseTeamLivestreamInput } from './teamLinks';
import { normalizePracticeTitle, type ParentScheduleEvent } from './scheduleLogic';
import type { AuthUser } from './types';

const primaryDataTimeoutMs = 5000;
const restReadHedgeDelayMs = 750;
const optionalCalendarTimeoutMs = 1500;
const logger = createLogger('team-detail-service');
const diamondPublicStatReadConcurrency = 8;
const seasonStatsReadConcurrency = 2;
const diamondStatConfigUnavailableMessage = 'Diamond statistic definitions are temporarily unavailable. Refresh to retry.';

type DiamondPublicStatsStatus = 'not-requested' | 'complete' | 'partial' | 'unavailable';

export type TeamDetailPlayer = {
  id: string;
  name: string;
  number: string;
  photoUrl: string | null;
  photoPath?: string | null;
  position: string;
  ageClassification?: string;
  isLinked: boolean;
  active: boolean;
  parentContacts?: TeamRosterParentContact[];
};

export type TeamRosterParentContact = {
  userId?: string;
  name?: string;
  email?: string;
  phone?: string;
  relation: string;
  status?: string;
  source?: string;
  storage?: string;
};

export type TeamScorekeeperGrantTarget = {
  userId: string;
  name: string;
  email: string;
  playerNames: string[];
  isGranted: boolean;
};

export type TeamRosterParentInviteSummary = {
  playerId: string;
  status: 'none' | 'pending' | 'accepted';
  acceptedParentCount: number;
  pendingInviteCount: number;
  latestPendingCode: string;
};

export type TeamRosterFieldDefinition = {
  key: string;
  label: string;
  type: 'text' | 'menu' | 'checkbox' | 'date';
  section: string;
  required: boolean;
  options: Array<{ value: string; label: string }>;
  description: string;
  visibility: string;
  active: boolean;
  sortOrder: number;
};

export type CreateRosterPlayerForAppInput = {
  name: string;
  number?: string;
  photoFile?: File | null;
  rosterFieldValues?: Record<string, unknown>;
};

export type RosterImportPlannedOperationForApp = {
  type: 'add' | 'update' | 'deactivate' | 'reactivate';
  action?: 'add' | 'update' | 'deactivate' | 'reactivate';
  playerId?: string;
  payload?: Record<string, any>;
  privateRosterFields?: Record<string, any> | null;
  privateFamilyContacts?: {
    parents?: Array<Record<string, any>>;
    contacts?: Array<Record<string, any>>;
  } | null;
  familyContacts?: Array<Record<string, any>>;
  inviteRequests?: Array<{
    email: string;
    displayName?: string;
    relation?: string;
    phone?: string;
  }>;
  providedFields?: Array<Record<string, any>>;
  providedContacts?: Array<Record<string, any>>;
  reason?: string;
  errors?: string[];
  precondition?: {
    playerId?: string;
    playerFingerprint?: string;
  };
};

export type RosterImportApplyResultForApp = {
  savedOperations: RosterImportPlannedOperationForApp[];
  deactivatedCount: number;
  reactivatedCount: number;
  invitationSummary: {
    linked: number;
    emailed: number;
    retryable: number;
    failed: number;
    retryableRecipients: string[];
    failedRecipients: string[];
  };
  inviteResults: Array<{
    playerId: string;
    email: string;
    status: 'linked' | 'emailed' | 'code-created' | 'failed';
    emailStatus: 'emailed' | 'retryable' | 'failed';
    code?: string;
    error?: string;
  }>;
};

export type RosterImportContextForApp = {
  fields: TeamRosterFieldDefinition[];
  players: Array<Record<string, any>>;
};

export type TeamDetailEvent = {
  id: string;
  type: 'game' | 'practice';
  title: string;
  date: Date;
  location: string;
  locationDetail?: string | null;
  opponent: string;
  status: string;
  liveStatus: string;
  visibility: string;
  isPrivate: boolean;
  isPublic: boolean;
  shareable: boolean;
  publicCalendar: boolean;
  homeScore: number | null;
  awayScore: number | null;
  isCancelled: boolean;
  isDbGame?: boolean;
  sourceLabel?: string | null;
  statTrackerConfigId: string;
  statTrackerConfigLabel: string;
  statTrackerConfigBaseType: string;
  statTrackerConfigExists: boolean;
  statTrackerConfigIsBasketball: boolean;
};

export type TeamDetailStatTrackerConfig = {
  invalidSource?: boolean;
  id: string;
  name: string;
  baseType: string;
  isBasketball: boolean;
  columnCount: number;
  columnNames: string[];
  columns: string[];
  statDefinitions: Array<Record<string, unknown>>;
  assignedUpcomingGames: Array<{
    gameId: string;
    title: string;
    date: Date;
  }>;
};

export type TeamDetailLeaderboard = {
  id: string;
  label: string;
  leaders: Array<{
    playerId: string;
    playerName: string;
    playerNumber: string;
    photoUrl: string | null;
    canOpenProfile?: boolean;
    rank: number;
    formattedValue: string;
  }>;
  statVisibility?: 'public' | 'manager-internal';
  qualificationLabel?: string | null;
};

export type TeamDetailRosterStatisticsTable = {
  seasonLabel: string;
  columns: Array<{ id: string; label: string; format?: string; precision?: number }>;
  rows: Array<{
    playerId: string;
    playerName: string;
    playerNumber: string;
    canOpenProfile?: boolean;
    values: Record<
      string,
      {
        value: number | null;
        formattedValue: string;
        available?: boolean;
        observed?: boolean;
        status?: string;
      }
    >;
  }>;
  teamStats?: {
    columns: Array<{ id: string; label: string; format?: string; precision?: number }>;
    values: Record<
      string,
      {
        value: number | null;
        formattedValue: string;
        available?: boolean;
        observed?: boolean;
        status?: string;
      }
    >;
    presentation: CoverageAwareStatPresentation;
  };
  diamond?: {
    hasDiamond: boolean;
    pending: boolean;
    sourceRevisions: readonly number[];
    requestedStatVisibility?: 'public' | 'manager-internal';
    statVisibility?: 'public' | 'manager-internal';
    privateStatsStatus?: 'not-requested' | 'complete' | 'partial' | 'unavailable';
    privateStatsReason?: string | null;
    publicStatsStatus?: DiamondPublicStatsStatus;
  };
};

export type TeamDetailTrackingSummary = {
  playerId: string;
  playerName: string;
  photoUrl: string | null;
  items: Array<{
    id: string;
    title: string;
    description: string;
    isComplete: boolean;
  }>;
};

export type TeamDetailAnalyticsGame = {
  id: string;
  date: Date;
  dateLabel: string;
  seasonLabel: string;
  opponent: string;
  pointsFor: number;
  pointsAgainst: number;
  differential: number;
  result: 'W' | 'L' | 'T';
};

export type TeamDetailAnalyticsSnapshot = {
  seasonLabel: string;
  completedGameCount: number;
  recentWins: number;
  recentLosses: number;
  recentTies: number;
  averagePointsFor: number;
  averagePointsAgainst: number;
  scoreDifferential: number;
  recentForm: TeamDetailAnalyticsGame[];
  progression: TeamDetailAnalyticsGame[];
};

export type TeamDetailAnalytics = TeamDetailAnalyticsSnapshot & {
  availableSeasons: string[];
  seasons: TeamDetailAnalyticsSnapshot[];
};

export type TeamDetailSponsor = {
  id: string;
  name: string;
  description: string;
  imageUrl: string | null;
  websiteUrl: string | null;
};

export type TeamStaffPermissionsSummary = {
  staff: Array<{ label: string; role: string }>;
  pendingInvites: string[];
  helperPermissions: Array<{
    key: string;
    title: string;
    grants: string[];
    emptyText: string;
  }>;
  scorekeepingMode: string;
  scorekeeperGrantTargets: TeamScorekeeperGrantTarget[];
  teamMediaManagerGrantTargets: TeamScorekeeperGrantTarget[];
  videographerGrantTargets: TeamScorekeeperGrantTarget[];
  hasAnyStaff: boolean;
};

export type InviteTeamAdminForAppResult = {
  email: string;
  status: 'sent' | 'existing_user' | 'fallback_code';
  code: string | null;
  teamName: string | null;
  acceptInviteUrl: string | null;
  reason?: string;
};

export type CreateRosterParentInviteForAppResult = {
  code: string;
  inviteUrl: string;
  status: 'pending' | 'accepted';
  email: string | null;
  emailQueued: boolean;
  emailDeduplicated: boolean;
  emailSent: boolean;
  emailError: string | null;
  existingUser: boolean;
  autoLinked: boolean;
  created: boolean;
  reused: boolean;
  teamName: string | null;
  playerName: string | null;
};

export type RetryRosterParentInviteEmailForAppResult = {
  code: string;
  email: string;
  emailQueued: true;
  emailDeduplicated: boolean;
  teamName: string | null;
  playerName: string | null;
};

export type TeamScheduleNotificationSettings = {
  enabled: boolean;
  reminderHours: 24 | 48 | 72;
  delivery: 'team_chat';
  hasExplicitReminderHours: boolean;
  summary: string;
};

export type UpdateTeamSettingsForAppInput = {
  name: string;
  description?: string;
  sport?: string;
  zip?: string;
  isPublic?: boolean;
  leagueUrl?: string;
  streamUrl?: string;
  photoFile?: File | null;
};

export type UpsertStatTrackerConfigForAppInput = {
  name: string;
  baseType: string;
  columns: string[];
  statDefinitions: Array<Record<string, unknown>>;
};

export type TeamDetailModel = {
  team: {
    id: string;
    currentSeasonId: string;
    ownerId: string;
    name: string;
    sport: string;
    photoUrl: string | null;
    bannerUrl?: string | null;
    description: string;
    zip: string;
    isPublic: boolean;
    isExplicitlyPublic: boolean;
    active: boolean;
    leagueUrl: string | null;
    bracketUrl: string | null;
    streamUrl: string | null;
    websiteUrl: string;
    editTeamUrl: string;
    mediaUrl: string;
    registrationProvider: Array<{ label: string; value: string; copyable?: boolean }>;
    scheduleNotifications: TeamScheduleNotificationSettings;
  };
  players: TeamDetailPlayer[];
  inactivePlayers: TeamDetailPlayer[];
  linkedPlayers: TeamDetailPlayer[];
  upcomingEvents: TeamDetailEvent[];
  recentResults: TeamDetailEvent[];
  nextEvent: TeamDetailEvent | null;
  record: {
    label: string;
    wins: number;
    losses: number;
    ties: number;
    gamesPlayed: number;
    winPercentage: number | null;
  };
  standings: {
    enabled: boolean;
    label: string;
    rows: Array<Record<string, any>>;
    currentRow: Record<string, any> | null;
  };
  leaderboards: TeamDetailLeaderboard[];
  trackingSummaries: TeamDetailTrackingSummary[];
  teamAnalytics: TeamDetailAnalytics;
  rosterStatistics?: {
    seasonLabel: string;
    availableSeasons: string[];
    unavailableSeasons: string[];
    seasons: TeamDetailRosterStatisticsTable[];
  };
  sponsors: TeamDetailSponsor[];
  statTrackerConfigs: TeamDetailStatTrackerConfig[];
  canManageTeam: boolean;
  canManageAdmins: boolean;
  canUsePrivateCalendarSync: boolean;
  staffPermissions: TeamStaffPermissionsSummary | null;
  counts: {
    games: number;
    practices: number;
    completedGames: number;
  };
};

export type TeamTrackingAdminPlayerStatus = {
  playerId: string;
  playerName: string;
  playerNumber: string;
  photoUrl: string | null;
  complete: boolean;
};

export type TeamTrackingAdminItem = {
  id: string;
  name: string;
  description: string;
  visibility: 'private' | 'public';
  status: 'active' | 'archived';
  active: boolean;
  archived: boolean;
  playerStatuses: TeamTrackingAdminPlayerStatus[];
  completionSummary: {
    total: number;
    complete: number;
    incomplete: number;
  };
};

export type TeamTrackingItemForAppInput = {
  name: string;
  description?: string;
  visibility?: 'private' | 'public';
  status?: 'active' | 'archived';
};

export type TeamDetailInsightsPayload = {
  leaderboards: TeamDetailLeaderboard[];
  trackingSummaries: TeamDetailTrackingSummary[];
  teamAnalytics: TeamDetailAnalytics;
  rosterStatistics: {
    seasonLabel: string;
    availableSeasons: string[];
    unavailableSeasons: string[];
    seasons: TeamDetailRosterStatisticsTable[];
  };
};

export type TeamDetailSponsorsPayload = {
  sponsors: TeamDetailSponsor[];
};

type TeamDetailBaseSnapshot = {
  teamId: string;
  team: any;
  players: any[];
  games: any[];
  configs: any[];
  gamesLoaded: boolean;
  configsLoaded: boolean;
};

type WebAuthSession = NonNullable<typeof firebaseAuth.currentUser>;

function requireCurrentTeamSession(session: WebAuthSession) {
  if (firebaseAuth.currentUser !== session) throw new Error('Team detail sign-in changed.');
}

type FirestoreDocument = Record<string, any> & { id: string };

// Replacing a token retires even reads that reused the previous snapshot.
const configGenerations = new Map<string, symbol>();
function configGeneration(teamId: string) {
  const key = cleanString(teamId);
  if (!configGenerations.has(key)) configGenerations.set(key, Symbol());
  return configGenerations.get(key)!;
}

const teamDetailBaseSnapshotCache = new Map<string, TeamDetailBaseSnapshot>();
const teamDetailInsightsCache = new Map<string, { user: AuthUser | null; session: WebAuthSession | null; request: Promise<TeamDetailInsightsPayload> }>();
const privilegedTeamPlayersCache = new Map<string, Promise<any[]>>();
type RelevantTeamMembersCacheEntry = {
  inviteStateKey: string;
  parentInviteStateKey: string;
  baseMembersPromise: Promise<any[]> | null;
  baseMembers: any[];
  membersById: Map<string, any>;
  membersByEmail: Map<string, any>;
  loadedInviteEmails: Set<string>;
  inviteEmailPromises: Map<string, Promise<void>>;
};

const relevantTeamMembersCache = new Map<string, RelevantTeamMembersCacheEntry>();

export function __resetTeamDetailBaseSnapshotCacheForTests() {
  configGenerations.clear();
  teamDetailBaseSnapshotCache.clear();
  teamDetailInsightsCache.clear();
  privilegedTeamPlayersCache.clear();
  relevantTeamMembersCache.clear();
}

export function invalidateTeamDetailBaseSnapshotCache(teamId: string) {
  const normalizedTeamId = cleanString(teamId);
  teamDetailBaseSnapshotCache.delete(normalizedTeamId);
  for (const cacheKey of teamDetailInsightsCache.keys()) {
    if (cacheKey.startsWith(`${normalizedTeamId}::`)) {
      teamDetailInsightsCache.delete(cacheKey);
    }
  }
  for (const cacheKey of privilegedTeamPlayersCache.keys()) {
    if (cacheKey.startsWith(`${normalizedTeamId}::`)) {
      privilegedTeamPlayersCache.delete(cacheKey);
    }
  }
  for (const cacheKey of relevantTeamMembersCache.keys()) {
    if (cacheKey === normalizedTeamId || cacheKey.startsWith(`${normalizedTeamId}::`)) {
      relevantTeamMembersCache.delete(cacheKey);
    }
  }
}

function canManageTeamAdmins(user: AuthUser | null, team: any) {
  if (!user || !team) return false;
  // Delegates owner/adminEmails/isAdmin checks to the legacy source of truth
  // (js/team-access.js) so this stays in sync with the legacy site instead of drifting.
  return (
    hasFullTeamAccess(user, team) ||
    user?.isPlatformAdmin === true ||
    (Array.isArray(user?.roles) && (user.roles.includes('admin') || user.roles.includes('platformAdmin')))
  );
}

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = primaryDataTimeoutMs): Promise<T> {
  let timeoutId: number | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) window.clearTimeout(timeoutId);
  });
}

function isNativeRuntime() {
  return isNativeAppRuntime();
}

function getProjectId() {
  const projectId = firebaseAuth.app?.options?.projectId;
  if (!projectId) throw new Error('Firebase project ID is missing.');
  return projectId;
}

function cacheTeamDetailBaseSnapshot(snapshot: TeamDetailBaseSnapshot) {
  teamDetailBaseSnapshotCache.set(cleanString(snapshot.teamId), {
    teamId: cleanString(snapshot.teamId),
    team: snapshot.team,
    players: Array.isArray(snapshot.players) ? snapshot.players : [],
    games: Array.isArray(snapshot.games) ? snapshot.games : [],
    configs: Array.isArray(snapshot.configs) ? snapshot.configs : [],
    gamesLoaded: snapshot.gamesLoaded === true,
    configsLoaded: snapshot.configsLoaded === true
  });
}

async function loadTeamDetailBaseSnapshot(
  teamId: string,
  options: { savedConfigId?: string; includeGamesAndConfigs?: boolean; user?: AuthUser | null; refreshTeam?: boolean } = {}
): Promise<TeamDetailBaseSnapshot & { accessUser: AuthUser | null; recoverySession?: WebAuthSession }> {
  const normalizedTeamId = cleanString(teamId);
  const generation = configGeneration(normalizedTeamId);
  const includeGamesAndConfigs = options.includeGamesAndConfigs !== false;
  const cachedSnapshot = teamDetailBaseSnapshotCache.get(normalizedTeamId);
  if (!options.savedConfigId && !options.refreshTeam && !options.user?.uid && cachedSnapshot?.team && (!includeGamesAndConfigs || (cachedSnapshot.gamesLoaded && cachedSnapshot.configsLoaded))) {
    return { ...cachedSnapshot, accessUser: null };
  }

  const [{ team, players, accessUser, linkedPlayersOnly, recoverySession }, games, configs] = await Promise.all([
    loadTeamDetailRoster(normalizedTeamId, options.user, cachedSnapshot, false, options.refreshTeam),
    includeGamesAndConfigs
      ? cachedSnapshot?.gamesLoaded
        ? Promise.resolve(cachedSnapshot.games)
        : loadTeamGames(normalizedTeamId)
      : Promise.resolve(cachedSnapshot?.games || []),
    includeGamesAndConfigs
      ? cachedSnapshot?.configsLoaded && !options.savedConfigId
        ? Promise.resolve(cachedSnapshot.configs)
        : loadTeamConfigs(normalizedTeamId, options.savedConfigId)
      : Promise.resolve(cachedSnapshot?.configs || [])
  ]);

  const snapshot = {
    teamId: normalizedTeamId,
    team,
    players: Array.isArray(players) ? players : [],
    games: Array.isArray(games) ? games : [],
    configs: Array.isArray(configs) ? configs : [],
    gamesLoaded: includeGamesAndConfigs ? true : cachedSnapshot?.gamesLoaded === true,
    configsLoaded: includeGamesAndConfigs ? true : cachedSnapshot?.configsLoaded === true
  };
  // This team-only cache cannot hold scoped, private or recovered data.
  if (recoverySession) requireCurrentTeamSession(recoverySession);
  if (!linkedPlayersOnly && !recoverySession && team && (isNativeRuntime() || team.isPublic !== false)) {
    const current = teamDetailBaseSnapshotCache.get(normalizedTeamId);
    if (configGenerations.get(normalizedTeamId) !== generation) {
      // A newer save, verified list or cache reset owns this team's snapshot.
      if (options.savedConfigId) throw new Error('Settings refresh superseded.');
    } else if (!includeGamesAndConfigs) {
      cacheTeamDetailBaseSnapshot({ ...snapshot, configs: current?.configs ?? [], configsLoaded: !!current?.configsLoaded });
    } else {
      if (options.savedConfigId) configGenerations.set(normalizedTeamId, Symbol());
      cacheTeamDetailBaseSnapshot(snapshot);
    }
  }
  // Caller-specific access must never enter the shared team cache.
  return { ...snapshot, accessUser, recoverySession };
}

export async function loadTeamScorePreviews(teamId: string, isCurrent: () => boolean) {
  const { team, games, configs } = await loadTeamDetailBaseSnapshot(teamId);
  if (!isCurrent()) return [];
  const { getTeamScorePreviews } = await import('./adapters/legacyPlayerReplay');
  return getTeamScorePreviews({ teamId, team, games: games.filter(game => !isDiamondV2Game(game)), configs, isCurrent });
}

function getFirestoreBaseUrl() {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(getProjectId())}/databases/(default)/documents`;
}

async function getNativeHeaders(requestUrl: string, forceRefresh = false, session?: WebAuthSession) {
  const token = session ? await session.getIdToken(forceRefresh) : await getNativeAuthIdToken(forceRefresh);
  if (!token) throw new Error('Native auth token is unavailable.');
  return getPrimaryAppCheckHeaders(
    {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    requestUrl
  );
}

async function nativeFirestoreRequest(path: string, init: RequestInit = {}, session?: WebAuthSession, strictJson = false) {
  const url = `${getFirestoreBaseUrl()}${path}`;
  const runRequest = async () => {
    const method = String(init.method || 'GET').toUpperCase();
    const isReadOnly = method === 'GET' || path.includes(':runQuery');
    const execute = async (forceRefresh: boolean) => {
      if (session) requireCurrentTeamSession(session);
      const headers = await getNativeHeaders(url, forceRefresh, session);
      if (session) requireCurrentTeamSession(session);
      return withTimeout(
        fetch(url, {
          ...init,
          headers: {
            ...headers,
            ...(init.headers || {})
          }
        }),
        'Firestore REST request'
      );
    };
    let response = await execute(!isReadOnly);
    if (response.status === 401) {
      response = await execute(true);
    }
    const payload = (session || strictJson) && response.ok ? await response.json() : await response.json().catch(() => ({}));
    if (session) requireCurrentTeamSession(session);
    if (!response.ok) {
      const error = new Error(payload?.error?.message || `Firestore request failed (${response.status}).`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return payload;
  };
  return !session && init.cache !== 'no-store' && shouldDedupNativeRestRequest(path, init)
    ? loadDedupedNativeRestRequest(getNativeRestDedupKey(url, init), runRequest)
    : runRequest();
}

function decodeFirestoreValue(value: any): any {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue || 0);
  if ('doubleValue' in value) return Number(value.doubleValue || 0);
  if ('timestampValue' in value) return new Date(value.timestampValue);
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue?.values || []).map((entry: any) => decodeFirestoreValue(entry));
  if ('mapValue' in value) return decodeFirestoreFields(value.mapValue?.fields || {});
  return null;
}

function decodeFirestoreFields(fields: Record<string, any> = {}) {
  return Object.keys(fields).reduce<Record<string, any>>((acc, key) => {
    acc[key] = decodeFirestoreValue(fields[key]);
    return acc;
  }, {});
}

function decodeFirestoreDocument(document: any): FirestoreDocument | null {
  if (!document?.name) return null;
  return {
    id: String(document.name).split('/').pop() || '',
    ...decodeFirestoreFields(document.fields || {})
  };
}

async function nativeGetDocument(path: string, init?: RequestInit) {
  try {
    return decodeFirestoreDocument(await nativeFirestoreRequest(`/${path}`, init));
  } catch (error: any) {
    if (error?.status === 404) return null;
    throw error;
  }
}

async function nativeListCollection(path: string) {
  const documents = await listNativeFirestoreCollectionPages(path, nativeFirestoreRequest);
  return documents.map((document: any) => decodeFirestoreDocument(document)).filter(Boolean) as FirestoreDocument[];
}

function encodeFirestoreValue(value: any): Record<string, unknown> {
  if (value === null || value === undefined) return { nullValue: 'NULL_VALUE' };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map((entry) => encodeFirestoreValue(entry)) } };
  if (typeof value === 'object') {
    return {
      mapValue: {
        fields: Object.keys(value).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
          acc[key] = encodeFirestoreValue(value[key]);
          return acc;
        }, {})
      }
    };
  }
  return { stringValue: String(value) };
}

async function nativePatchDocument(path: string, data: Record<string, unknown>) {
  const fields = Object.keys(data).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
    acc[key] = encodeFirestoreValue(data[key]);
    return acc;
  }, {});
  const params = new URLSearchParams();
  Object.keys(data).forEach((key) => params.append('updateMask.fieldPaths', key));
  const suffix = params.toString() ? `?${params.toString()}` : '';
  await nativeFirestoreRequest(`/${path}${suffix}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields })
  });
}

async function nativeCreateDocument(path: string, data: Record<string, unknown>) {
  const fields = Object.keys(data).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
    acc[key] = encodeFirestoreValue(data[key]);
    return acc;
  }, {});
  return nativeFirestoreRequest(`/${path}`, { method: 'POST', body: JSON.stringify({ fields }) });
}

async function nativeRunQuery(collectionId: string, fieldPath: string, op: 'EQUAL' | 'ARRAY_CONTAINS', value: string) {
  const payload = await nativeFirestoreRequest(':runQuery', {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op,
            value: { stringValue: value }
          }
        }
      }
    })
  });

  return Array.isArray(payload)
    ? (payload.map((entry: any) => decodeFirestoreDocument(entry.document)).filter(Boolean) as FirestoreDocument[])
    : [];
}

async function readWithNativeFallback<T>(label: string, primary: () => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  const result = await raceFirstSuccessfulRead({
    primary,
    fallback,
    label,
    fallbackDelayMs: restReadHedgeDelayMs,
    primaryTimeoutMs: primaryDataTimeoutMs,
    shouldFallbackAfterPrimaryError: (error) => isNativeRuntime() || isRetryableReadTransportError(error)
  });
  if (result.source === 'fallback') {
    logger.warn('Falling back to REST.', {
      label,
      error: result.primaryError || new Error(`${label} SDK read exceeded the REST hedge delay.`)
    });
  }
  return result.value;
}

async function writeWithNativeFallback<T>(label: string, primary: () => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  try {
    return await withTimeout(Promise.resolve(primary()), label);
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logger.warn('Falling back to REST.', { label, error });
    return fallback();
  }
}

async function loadTeamDocument(teamId: string, verifyParentAccess = false) {
  return readWithNativeFallback(
    `team ${teamId}`,
    () => verifyParentAccess ? readParentTeam(teamId) : Promise.resolve(getTeam(teamId, { includeInactive: true })),
    () => nativeGetDocument(`teams/${encodeURIComponent(teamId)}`)
  );
}

async function loadNativeTeamDocument(teamId: string) {
  // Do not share an in-flight read or reuse a cached owner for a fresh access check.
  return nativeGetDocument(`teams/${encodeURIComponent(teamId)}`, { cache: 'no-store' });
}

async function refreshNativeTeamProjection(teamId: string, team: FirestoreDocument | null) {
  // A signed-out WebView can return either null or a public projection without ownerId.
  if (team?.ownerId) return team;
  try {
    return await loadNativeTeamDocument(teamId);
  } catch (error) {
    logger.warn('Unable to refresh team with native authentication.', { teamId, error });
    // A public viewer may legitimately lack access to the private team document.
    return team;
  }
}

/**
 * Returns the watchable URL for a team's configured live stream (YouTube or
 * Twitch), or null when no stream is configured. Reads only the team
 * document, reusing the team-detail base-snapshot cache when the team page
 * already loaded it, so the game detail page can surface the stream without
 * loading the full team detail model (#5248). Failures resolve to null so a
 * stream read can never block the event page.
 */
export async function loadTeamStreamUrl(teamId: string): Promise<string | null> {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) return null;
  try {
    const cachedTeam = teamDetailBaseSnapshotCache.get(normalizedTeamId)?.team;
    const team = cachedTeam || (await loadTeamDocument(normalizedTeamId));
    return getStreamUrl(team);
  } catch (error) {
    logger.warn('Unable to load team stream URL.', {
      operation: 'team-stream-url-load',
      teamId: normalizedTeamId,
      error
    });
    return null;
  }
}

async function recoverAuthoritativeManagedTeam(teamId: string, user: AuthUser | null, team: Record<string, any> | null) {
  if (!user?.uid || hasFullTeamAccess(user, team)) return team;
  if (isNativeRuntime()) return team;
  const hasStaffRole =
    Array.isArray(user.roles) && user.roles.some((role) => role === 'coach' || role === 'admin' || role === 'platformAdmin');
  const isPotentialManager =
    hasStaffRole || (Array.isArray(user.coachOf) && user.coachOf.length > 0) || user.isAdmin === true || user.isPlatformAdmin === true;
  if (!isPotentialManager) return team;

  const authoritativeTeam = await nativeGetDocument(`teams/${encodeURIComponent(teamId)}`).catch((error) => {
    logger.warn('Unable to verify authoritative team management access.', {
      operation: 'team-management-access-recovery',
      teamId,
      error
    });
    return null;
  });
  if (!authoritativeTeam || !hasFullTeamAccess(user, authoritativeTeam)) return team;

  const cachedSnapshot = teamDetailBaseSnapshotCache.get(cleanString(teamId));
  if (cachedSnapshot && authoritativeTeam.isPublic !== false) {
    cacheTeamDetailBaseSnapshot({ ...cachedSnapshot, team: authoritativeTeam });
  }
  return authoritativeTeam;
}

// Recovered authority uses no HTTP cache or cross-session REST coalescing.
async function recoverDeniedManagedRoster(teamId: string, user: AuthUser, session: WebAuthSession) {
  const path = `teams/${teamId}`;
  if (!teamId || teamId.includes('/') || teamId === '.' || teamId === '..') return null;
  const prefix = `projects/${getProjectId()}/databases/(default)/documents/`;
  const request = (url: string) =>
    withTimeout(nativeFirestoreRequest(url, { cache: 'no-store' }, session), 'Private team recovery');
  function exactDocument(value: any, path: string): FirestoreDocument {
    if (value?.name !== prefix + path || !value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields)) {
      throw new Error('Invalid private team recovery document.');
    }
    return { ...decodeFirestoreFields(value.fields), id: path.split('/').pop()! };
  }
  const encodedTeamPath = `teams/${encodeURIComponent(teamId)}`;
  const [teamRecord, profileRecord] = await Promise.all([
    request(`/${encodedTeamPath}`),
    request(`/users/${encodeURIComponent(session.uid)}`)
  ]);
  const team = exactDocument(teamRecord, path);
  const profile = exactDocument(profileRecord, `users/${session.uid}`);
  const manager = {
    ...user,
    email: session.emailVerified ? session.email || '' : '',
    emailVerified: session.emailVerified,
    isAdmin: profile.isAdmin === true
  };
  if (!hasFullTeamAccess(manager, team)) return null;

  const playerPath = `${path}/players/`;
  const seenPlayers = new Set<string>();
  const players = await listNativeFirestoreCollectionPages(`${encodedTeamPath}/players`, async (pagePath) => {
    const page = await request(pagePath);
    if (!page || typeof page !== 'object' || Array.isArray(page) ||
        Object.keys(page).some((key) => key !== 'documents' && key !== 'nextPageToken') ||
        ('documents' in page && !Array.isArray(page.documents)) ||
        ('nextPageToken' in page && typeof page.nextPageToken !== 'string')) {
      throw new Error('Invalid private roster page.');
    }
    return {
      nextPageToken: page.nextPageToken,
      documents: (page.documents || []).map((row: any) => {
        const playerId = typeof row?.name === 'string' && row.name.startsWith(prefix + playerPath)
          ? row.name.slice((prefix + playerPath).length)
          : '';
        if (!playerId || playerId.includes('/') || seenPlayers.has(playerId)) throw new Error('Invalid private roster player.');
        seenPlayers.add(playerId);
        return exactDocument(row, playerPath + playerId);
      })
    };
  });
  requireCurrentTeamSession(session);
  return { team, players, manager, profile };
}

async function loadTeamPlayers(teamId: string, verifyParentAccess = false) {
  return readWithNativeFallback(
    `team players ${teamId}`,
    () => verifyParentAccess ? readParentRoster(teamId) : Promise.resolve(getPlayers(teamId, { includeInactive: true })),
    async () => {
      const documents = await listNativeFirestoreCollectionPages(`teams/${encodeURIComponent(teamId)}/players`, nativeFirestoreRequest);
      return documents.map((document: any) => decodeFirestoreDocument(document)).filter(Boolean) as FirestoreDocument[];
    }
  );
}

async function loadPrivateTeamPlayersViaRest(teamId: string, publicPlayers: any[]) {
  return Promise.all(
    (Array.isArray(publicPlayers) ? publicPlayers : []).map(async (player) => {
      const playerId = cleanString(player?.id);
      if (!playerId) return player;
      const privateProfile = await nativeGetDocument(
        `teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(playerId)}/private/profile`
      );
      return {
        ...player,
        photoPath: privateProfile?.photoPath || player?.photoPath || null,
        photoOwnershipLoaded: true,
        privateProfileRosterFields:
          privateProfile?.rosterFields && typeof privateProfile.rosterFields === 'object' ? privateProfile.rosterFields : {},
        privateProfileParents: Array.isArray(privateProfile?.parents) ? privateProfile.parents : [],
        privateProfileContacts: Array.isArray(privateProfile?.contacts) ? privateProfile.contacts : []
      };
    })
  );
}

async function loadPrivilegedTeamPlayers(
  teamId: string, user: AuthUser | null, team: any, publicPlayers: any[], session?: WebAuthSession
) {
  if (!hasFullTeamAccess(user, team)) return publicPlayers;

  const normalizedTeamId = cleanString(teamId);
  const actorId = cleanString(user?.uid);
  if (!normalizedTeamId || !actorId) return publicPlayers;

  if (session) {
    requireCurrentTeamSession(session);
    const players = await withTimeout(getPlayersWithPrivateRosterContacts(normalizedTeamId, {
      includeInactive: true, players: publicPlayers
    }), 'Private roster contacts');
    requireCurrentTeamSession(session);
    return players;
  }

  const cacheKey = `${normalizedTeamId}::${actorId}`;
  const cachedPlayers = privilegedTeamPlayersCache.get(cacheKey);
  if (cachedPlayers) return cachedPlayers;

  const playersPromise = readWithNativeFallback(
    `private roster contacts ${normalizedTeamId}`,
    () =>
      Promise.resolve(
        getPlayersWithPrivateRosterContacts(normalizedTeamId, {
          includeInactive: true,
          players: publicPlayers
        })
      ),
    () => loadPrivateTeamPlayersViaRest(normalizedTeamId, publicPlayers)
  ).catch((error) => {
    privilegedTeamPlayersCache.delete(cacheKey);
    throw error;
  });
  privilegedTeamPlayersCache.set(cacheKey, playersPromise);
  return playersPromise;
}

async function loadTeamGames(teamId: string) {
  return readWithNativeFallback(
    `team games ${teamId}`,
    () => Promise.resolve(getGames(teamId)),
    async () => nativeListCollection(`teams/${encodeURIComponent(teamId)}/games`)
  );
}

function configDocumentId(teamId: string, document: any) {
  const prefix = `projects/${getProjectId()}/databases/(default)/documents/teams/${teamId}/statTrackerConfigs/`;
  const id = typeof document?.name === 'string' && document.name.startsWith(prefix) ? document.name.slice(prefix.length) : '';
  return trackerId(id) ? id : '';
}

// Acknowledgement reads must establish completeness before winning the read hedge.
async function loadSavedConfigs(teamId: string, savedId: string) {
  const unavailable = new Error('Unable to refresh stat configurations.');
  function verified(rows: { id: string; data: unknown }[]) {
    const ids = new Set(rows.map((row) => row.id));
    if (!ids.has(savedId) || ids.size !== rows.length) throw unavailable;
    return rows.map(({ id, data }) => {
      if (!trackerId(id) || !data || typeof data !== 'object' || Array.isArray(data)) throw unavailable;
      const valid = validatePlayerStatConfig(data);
      return normalizeStatTrackerConfig({ ...data, id, ...(!valid && { invalidSource: true, statDefinitions: [] }) });
    });
  }
  return readWithNativeFallback(
    `saved team configs ${teamId}`,
    async () => {
      const snapshot = await getDocs(query(collection(db, `teams/${teamId}/statTrackerConfigs`)));
      if (snapshot.metadata?.fromCache !== false || snapshot.metadata?.hasPendingWrites !== false) throw unavailable;
      return verified(snapshot.docs.map((doc: any) => ({ id: doc.id, data: doc.data() })));
    },
    async () => {
      const root = `projects/${getProjectId()}/databases/(default)/documents/`;
      const parent = `teams/${teamId}/statTrackerConfigs`;
      const seen = new Set<string>();
      const rows = await listNativeFirestoreCollectionPages(`teams/${encodeURIComponent(teamId)}/statTrackerConfigs`, async (path) => {
        const raw = await nativeFirestoreRequest(path, { cache: 'no-store' }, undefined, true);
        const page = trackerRestPage(raw, nativeFirestoreListDefaultPageSize);
        const documents = page.documents.map((doc) => {
          const row = trackerRestRow(doc, root, parent);
          if (seen.has(row.id)) throw unavailable;
          seen.add(row.id);
          return row;
        });
        return { ...page, documents };
      });
      return verified(rows);
    }
  );
}

async function loadTeamConfigs(teamId: string, savedConfigId?: string) {
  if (savedConfigId) return loadSavedConfigs(teamId, savedConfigId);
  return readWithNativeFallback(
    `team configs ${teamId}`,
    () => Promise.resolve(getConfigs(teamId)),
    async () => nativeListCollection(`teams/${encodeURIComponent(teamId)}/statTrackerConfigs`)
  );
}

async function loadTeamTrackingItems(teamId: string) {
  const normalizedTeamId = cleanString(teamId);
  return readWithNativeFallback(
    `team tracking items ${normalizedTeamId}`,
    async () => {
      const itemSnapshot = await getDocs(collection(db, `teams/${normalizedTeamId}/trackingItems`));
      return (itemSnapshot.docs as any[]).map((itemDoc) => ({ id: itemDoc.id, ...itemDoc.data() }));
    },
    async () => nativeListCollection(`teams/${encodeURIComponent(normalizedTeamId)}/trackingItems`)
  );
}

async function loadTeamTrackingStatuses(teamId: string, itemId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedItemId = cleanString(itemId);
  return readWithNativeFallback(
    `team tracking statuses ${normalizedTeamId}/${normalizedItemId}`,
    async () => {
      const statusSnapshot = await getDocs(collection(db, `teams/${normalizedTeamId}/trackingItems/${normalizedItemId}/memberTracking`));
      return (statusSnapshot.docs as any[]).map((statusDoc) => ({
        id: statusDoc.id,
        ...statusDoc.data()
      }));
    },
    async () =>
      nativeListCollection(
        `teams/${encodeURIComponent(normalizedTeamId)}/trackingItems/${encodeURIComponent(normalizedItemId)}/memberTracking`
      )
  );
}

function getExpirationTime(expiresAt: any): number | null {
  if (expiresAt == null) return null;
  if (typeof expiresAt?.toMillis === 'function') return expiresAt.toMillis();
  if (expiresAt instanceof Date) return expiresAt.getTime();
  const expiresAtMs = Number(expiresAt);
  return Number.isFinite(expiresAtMs) ? expiresAtMs : null;
}

function isPendingAdminInvite(invite: any) {
  if (invite?.type !== 'admin_invite') return false;
  if (invite.used === true || invite.revoked === true || invite.active === false) return false;
  const status = cleanString(invite.status).toLowerCase();
  if (status && !['active', 'pending'].includes(status)) return false;
  const expiresAtMs = getExpirationTime(invite.expiresAt);
  return expiresAtMs == null || Date.now() < expiresAtMs;
}

async function loadPendingAdminInvites(teamId: string) {
  return readWithNativeFallback(
    `pending admin invites ${teamId}`,
    async () => {
      const snapshot = await getDocs(query(collection(db, 'accessCodes'), where('teamId', '==', teamId)));
      return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
    },
    async () => nativeRunQuery('accessCodes', 'teamId', 'EQUAL', teamId)
  ).then((invites: any[]) => (Array.isArray(invites) ? invites : []).filter(isPendingAdminInvite));
}

function isPendingParentInvite(invite: any) {
  if (invite?.type !== 'parent_invite') return false;
  if (invite.used === true || invite.revoked === true || invite.active === false) return false;
  const status = cleanString(invite.status).toLowerCase();
  if (status && !['active', 'pending'].includes(status)) return false;
  const expiresAtMs = getExpirationTime(invite.expiresAt);
  return expiresAtMs == null || Date.now() < expiresAtMs;
}

function isRetryableParentInviteEmail(invite: any) {
  if (invite?.type !== 'parent_invite') return false;
  if (invite.revoked === true || invite.active === false) return false;
  const status = cleanString(invite.status).toLowerCase();
  if (['removed', 'cancelled', 'revoked'].includes(status)) return false;
  if (invite.used === true || status === 'accepted') return true;
  const expiresAtMs = getExpirationTime(invite.expiresAt);
  return expiresAtMs == null || Date.now() < expiresAtMs;
}

async function loadParentInvites(teamId: string) {
  return readWithNativeFallback(
    `parent invites ${teamId}`,
    async () => {
      const snapshot = await getDocs(query(collection(db, 'accessCodes'), where('teamId', '==', teamId)));
      return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
    },
    async () => nativeRunQuery('accessCodes', 'teamId', 'EQUAL', teamId)
  ).then((invites: any[]) => (Array.isArray(invites) ? invites : []));
}

async function loadPendingParentInvites(teamId: string) {
  return loadParentInvites(teamId).then((invites: any[]) => invites.filter(isPendingParentInvite));
}

async function loadUserById(userId: string) {
  const normalizedUserId = cleanString(userId);
  if (!normalizedUserId) return null;

  return readWithNativeFallback(
    `user ${normalizedUserId}`,
    async () => {
      const snapshot = await getDoc(doc(db, 'users', normalizedUserId));
      return snapshot.exists() ? { id: snapshot.id, ...(snapshot.data() || {}) } : null;
    },
    async () => nativeGetDocument(`users/${encodeURIComponent(normalizedUserId)}`)
  );
}

async function loadUsersByEmail(email: string) {
  const normalizedEmail = cleanString(email).toLowerCase();
  if (!normalizedEmail) return [] as any[];

  return readWithNativeFallback(
    `users by email ${normalizedEmail}`,
    async () => {
      const snapshot = await getDocs(query(collection(db, 'users'), where('email', '==', normalizedEmail)));
      return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
    },
    async () => nativeRunQuery('users', 'email', 'EQUAL', normalizedEmail)
  );
}

async function loadUsersByParentTeamId(teamId: string) {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) return [] as any[];

  return readWithNativeFallback(
    `users by parentTeamIds ${normalizedTeamId}`,
    async () => {
      const snapshot = await getDocs(query(collection(db, 'users'), where('parentTeamIds', 'array-contains', normalizedTeamId)));
      return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
    },
    async () => nativeRunQuery('users', 'parentTeamIds', 'ARRAY_CONTAINS', normalizedTeamId)
  );
}

async function loadUsersByParentPlayerKey(parentPlayerKey: string) {
  const normalizedParentPlayerKey = cleanString(parentPlayerKey);
  if (!normalizedParentPlayerKey) return [] as any[];

  return readWithNativeFallback(
    `users by parentPlayerKeys ${normalizedParentPlayerKey}`,
    async () => {
      const snapshot = await getDocs(
        query(collection(db, 'users'), where('parentPlayerKeys', 'array-contains', normalizedParentPlayerKey))
      );
      return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
    },
    async () => nativeRunQuery('users', 'parentPlayerKeys', 'ARRAY_CONTAINS', normalizedParentPlayerKey)
  );
}

function collectRelevantTeamMemberUserIds(team: any, players: any[] = []) {
  const userIds = new Set<string>();
  const addUserId = (value: any) => {
    const normalizedValue = cleanString(value);
    if (normalizedValue) userIds.add(normalizedValue);
  };

  addUserId(team?.ownerId);
  getSelectedPermissionIds(team, 'scorekeeping').forEach(addUserId);
  getSelectedPermissionIds(team, 'teamMediaManagement').forEach(addUserId);
  getSelectedPermissionIds(team, 'videography').forEach(addUserId);

  (Array.isArray(players) ? players : []).forEach((player) => {
    getPlayerLinkedUserIds(player).forEach(addUserId);
  });

  return [...userIds];
}

function collectRelevantTeamMemberEmails(team: any, players: any[] = [], invites: any[] = []) {
  const emails = new Set<string>();
  const addEmail = (value: any) => {
    const normalizedValue = cleanString(value).toLowerCase();
    if (normalizedValue.includes('@')) emails.add(normalizedValue);
  };

  addEmail(team?.ownerEmail);
  normalizeAdminEmailList(team?.adminEmails).forEach(addEmail);
  (Array.isArray(invites) ? invites : []).forEach((invite) => addEmail(invite?.email));

  (Array.isArray(players) ? players : []).forEach((player) => {
    (Array.isArray(player?.parents) ? player.parents : []).forEach((parent: any) => {
      addEmail(parent?.email);
    });
  });

  return [...emails];
}

function createRelevantTeamMembersCacheEntry(): RelevantTeamMembersCacheEntry {
  return {
    inviteStateKey: '',
    parentInviteStateKey: '',
    baseMembersPromise: null,
    baseMembers: [],
    membersById: new Map<string, any>(),
    membersByEmail: new Map<string, any>(),
    loadedInviteEmails: new Set<string>(),
    inviteEmailPromises: new Map<string, Promise<void>>()
  };
}

function buildRelevantTeamMemberInviteStateKey(pendingAdminInvites: any[] = [], pendingParentInvites: any[] = []) {
  return [...pendingAdminInvites, ...pendingParentInvites]
    .map((invite) =>
      [
        cleanString(invite?.type).toLowerCase(),
        cleanString(invite?.email).toLowerCase(),
        cleanString(invite?.playerId),
        cleanString(invite?.code).toUpperCase()
      ].join(':')
    )
    .filter(Boolean)
    .sort()
    .join('|');
}

function resetRelevantTeamMembersCacheEntry(
  entry: RelevantTeamMembersCacheEntry,
  inviteStateKey: string,
  options: { resetBaseMembers?: boolean; parentInviteStateKey?: string } = {}
) {
  entry.inviteStateKey = inviteStateKey;
  if (typeof options.parentInviteStateKey === 'string') entry.parentInviteStateKey = options.parentInviteStateKey;
  if (options.resetBaseMembers) {
    entry.baseMembersPromise = null;
    entry.baseMembers = [];
  }
  entry.membersById.clear();
  entry.membersByEmail.clear();
  mergeRelevantTeamMembers(entry, entry.baseMembers);
  entry.loadedInviteEmails.clear();
  entry.inviteEmailPromises.clear();
}

function mergeRelevantTeamMembers(entry: RelevantTeamMembersCacheEntry, members: any[] = []) {
  (Array.isArray(members) ? members : []).forEach((member) => {
    const normalizedUserId = cleanString(member?.id || member?.uid);
    const normalizedEmail = cleanString(member?.email).toLowerCase();
    if (normalizedUserId && !entry.membersById.has(normalizedUserId)) entry.membersById.set(normalizedUserId, member);
    if (normalizedEmail && !entry.membersByEmail.has(normalizedEmail)) entry.membersByEmail.set(normalizedEmail, member);
  });
}

function getCachedRelevantTeamMembers(entry: RelevantTeamMembersCacheEntry) {
  return Array.from(new Set([...entry.membersById.values(), ...entry.membersByEmail.values()]));
}

async function loadRelevantTeamMembers({
  team,
  players = [],
  pendingAdminInvites = [],
  pendingParentInvites = []
}: {
  team: any;
  players?: any[];
  pendingAdminInvites?: any[];
  pendingParentInvites?: any[];
}) {
  const normalizedTeamId = cleanString(team?.id || team?.teamId);
  if (!normalizedTeamId) return [];

  let cacheEntry = relevantTeamMembersCache.get(normalizedTeamId);
  if (!cacheEntry) {
    cacheEntry = createRelevantTeamMembersCacheEntry();
    relevantTeamMembersCache.set(normalizedTeamId, cacheEntry);
  }

  const inviteStateKey = buildRelevantTeamMemberInviteStateKey(pendingAdminInvites, pendingParentInvites);
  const parentInviteStateKey = buildRelevantTeamMemberInviteStateKey([], pendingParentInvites);
  if (cacheEntry.parentInviteStateKey !== parentInviteStateKey) {
    resetRelevantTeamMembersCacheEntry(cacheEntry, inviteStateKey, { resetBaseMembers: true, parentInviteStateKey });
  } else if (cacheEntry.inviteStateKey !== inviteStateKey) {
    resetRelevantTeamMembersCacheEntry(cacheEntry, inviteStateKey, { parentInviteStateKey });
  }

  const userIds = collectRelevantTeamMemberUserIds(team, players);
  const emails = collectRelevantTeamMemberEmails(team, players, [...pendingAdminInvites, ...pendingParentInvites]);
  const parentPlayerKeys = (Array.isArray(players) ? players : [])
    .map((player) => {
      const playerId = cleanString(player?.id || player?.playerId);
      return normalizedTeamId && playerId ? `${normalizedTeamId}::${playerId}` : '';
    })
    .filter(Boolean);

  if (!cacheEntry.baseMembersPromise) {
    cacheEntry.baseMembersPromise = Promise.all([
      Promise.all(userIds.map((userId) => loadUserById(userId).catch(() => null))),
      loadUsersByParentTeamId(normalizedTeamId).catch(() => []),
      Promise.all(parentPlayerKeys.map((parentPlayerKey) => loadUsersByParentPlayerKey(parentPlayerKey).catch(() => [])))
    ]).then(([usersById, usersByParentTeamId, usersByParentPlayerKey]) => {
      mergeRelevantTeamMembers(cacheEntry!, [...usersById.filter(Boolean), ...usersByParentTeamId, ...usersByParentPlayerKey.flat()]);
      cacheEntry!.baseMembers = getCachedRelevantTeamMembers(cacheEntry!);
      return cacheEntry!.baseMembers;
    });
  }

  await cacheEntry.baseMembersPromise;

  const inviteEmailsToLoad = emails.filter(
    (email) => email && !cacheEntry!.loadedInviteEmails.has(email) && !cacheEntry!.membersByEmail.has(email)
  );

  await Promise.all(
    inviteEmailsToLoad.map((email) => {
      let invitePromise = cacheEntry!.inviteEmailPromises.get(email);
      if (!invitePromise) {
        invitePromise = loadUsersByEmail(email)
          .catch(() => [])
          .then((members) => {
            mergeRelevantTeamMembers(cacheEntry!, members);
            cacheEntry!.loadedInviteEmails.add(email);
          })
          .finally(() => {
            cacheEntry!.inviteEmailPromises.delete(email);
          });
        cacheEntry!.inviteEmailPromises.set(email, invitePromise);
      }
      return invitePromise;
    })
  );

  return getCachedRelevantTeamMembers(cacheEntry);
}

export async function inviteTeamAdminForApp(
  teamId: string,
  email: string,
  user: AuthUser | null = null
): Promise<InviteTeamAdminForAppResult> {
  const normalizedTeamId = cleanString(teamId);
  const normalizedEmail = cleanString(email).toLowerCase();
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedEmail) throw new Error('Admin email is required.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !canManageTeamAdmins(user, team)) {
    throw new Error('You do not have permission to manage admins for this team.');
  }

  const result = await inviteExistingTeamAdmin({
    teamId: normalizedTeamId,
    email: normalizedEmail,
    inviteAdmin,
    addTeamAdminEmail,
    sendInviteEmail
  });
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  const code = cleanString(result?.code) || null;
  return {
    email: normalizedEmail,
    status: result?.status || 'fallback_code',
    code,
    teamName: result?.teamName || null,
    acceptInviteUrl: code ? buildAdminAcceptInviteUrl(code) : null,
    ...(result?.reason ? { reason: result.reason } : {})
  };
}

export async function revokeTeamAdminAccessForApp(teamId: string, email: string, user: AuthUser | null) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedEmail = cleanString(email).toLowerCase();
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedEmail) throw new Error('Admin email is required.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !canManageTeamAdmins(user, team)) {
    throw new Error('You do not have permission to manage admins for this team.');
  }

  const ownerEmails = [
    ...new Set([team?.ownerEmail, team?.ownerEmailLower].map((value) => cleanString(value).toLowerCase()).filter(Boolean))
  ];
  if (!cleanString(team?.ownerId) && ownerEmails.length === 1 && ownerEmails[0] === normalizedEmail) {
    throw new Error('The team owner cannot be removed from staff access.');
  }

  // Revoke the team grant, coachOf index, and accepted invite atomically.
  const revokeTeamAdminAccess = httpsCallable(functions, 'revokeTeamAdminAccess');
  await revokeTeamAdminAccess({ teamId: normalizedTeamId, email: normalizedEmail });
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  if (user?.uid) {
    invalidateCachedAppData(getParentScheduleScopeCacheKey(user.uid));
    invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(user.uid));
    invalidateCachedAppData(getParentScheduleSummaryCacheKey(user.uid));
  }
}

function parentInviteEmailVerificationError() {
  return Object.assign(new Error('Verify your email before creating a parent invite.'), {
    code: 'parent-invite-verification-required'
  });
}

export async function createRosterParentInviteForApp(
  teamId: string,
  user: AuthUser | null,
  player: Pick<TeamDetailPlayer, 'id' | 'number'>,
  invite: { email?: string; relation?: string } = {},
  options: { idempotencyKey?: string } = {}
): Promise<CreateRosterParentInviteForAppResult> {
  const normalizedTeamId = cleanString(teamId);
  const normalizedPlayerId = cleanString(player?.id);
  const normalizedEmail = cleanString(invite?.email).toLowerCase();
  const relation = cleanString(invite?.relation) || 'Parent';
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedPlayerId) throw new Error('Player ID is required.');
  if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('Enter a valid parent email address.');
  }
  if (user?.emailVerified === false) {
    throw parentInviteEmailVerificationError();
  }

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to invite parents for this team.');
  }

  let inviteResult;
  try {
    const inviteArgs = [normalizedTeamId, normalizedPlayerId, cleanString(player?.number), normalizedEmail, relation] as const;
    inviteResult = cleanString(options.idempotencyKey)
      ? await inviteParent(...inviteArgs, { idempotencyKey: cleanString(options.idempotencyKey) })
      : await inviteParent(...inviteArgs);
  } catch (error: any) {
    const errorCode = cleanString(error?.code).replace(/^functions\//, '');
    if (errorCode === 'resource-exhausted') {
      throw new Error('Too many parent invites. Please wait and try again. No email was sent.');
    }
    if (errorCode === 'failed-precondition' && /verify your email/i.test(cleanString(error?.message))) {
      throw parentInviteEmailVerificationError();
    }
    throw error;
  }
  const code = cleanString(inviteResult?.code).toUpperCase();
  if (!code) throw new Error('Invite code was not created.');
  const reused = inviteResult?.reused === true;
  const created = inviteResult?.created !== false && !reused;
  let emailQueued = false;
  let emailDeduplicated = false;
  let emailError: string | null = null;
  if (normalizedEmail) {
    try {
      const queueResult = await queueInviteEmail(code);
      emailQueued = true;
      emailDeduplicated = queueResult?.deduplicated === true;
    } catch (error: any) {
      emailError = cleanString(error?.message) || 'Invite email could not be queued.';
      logger.warn('Parent invite was created, but its email could not be queued.', { error });
    }
  }
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);

  return {
    code,
    inviteUrl: buildAppAcceptInviteUrl(code, 'parent'),
    status: inviteResult?.autoLinked ? 'accepted' : 'pending',
    email: normalizedEmail || null,
    emailQueued,
    emailDeduplicated,
    emailSent: emailQueued,
    emailError,
    existingUser: inviteResult?.existingUser === true,
    autoLinked: inviteResult?.autoLinked === true,
    created,
    reused,
    teamName: inviteResult?.teamName || null,
    playerName: inviteResult?.playerName || null
  };
}

export async function retryRosterParentInviteEmailForApp(
  teamId: string,
  user: AuthUser | null,
  player: Pick<TeamDetailPlayer, 'id' | 'name'>,
  email: string
): Promise<RetryRosterParentInviteEmailForAppResult> {
  const normalizedTeamId = cleanString(teamId);
  const normalizedPlayerId = cleanString(player?.id);
  const normalizedEmail = cleanString(email).toLowerCase();
  if (!normalizedTeamId || !normalizedPlayerId || !normalizedEmail) {
    throw new Error('Team, player, and parent email are required to retry an invitation email.');
  }

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to resend parent invitations for this team.');
  }
  const invite = (await loadParentInvites(normalizedTeamId))
    .filter(
      (candidate: any) =>
        isRetryableParentInviteEmail(candidate) &&
        cleanString(candidate.playerId) === normalizedPlayerId &&
        cleanString(candidate.email).toLowerCase() === normalizedEmail
    )
    .sort((left: any, right: any) => (getExpirationTime(right.createdAt) || 0) - (getExpirationTime(left.createdAt) || 0))[0];
  const code = cleanString(invite?.code).toUpperCase();
  if (!code) {
    throw new Error('No retryable invitation matched that player and email. Create a new parent invitation instead.');
  }

  const queueResult = await queueInviteEmail(code, { forceNewDelivery: true });
  return {
    code,
    email: normalizedEmail,
    emailQueued: true,
    emailDeduplicated: queueResult?.deduplicated === true,
    teamName: cleanString(invite.teamName || team.name) || null,
    playerName: cleanString(invite.playerName || player.name) || null
  };
}

export async function loadRosterFieldDefinitionsForApp(teamId: string, user: AuthUser | null): Promise<TeamRosterFieldDefinition[]> {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to manage roster players for this team.');
  }

  return mergeStandardRosterFieldDefinitions(await getRosterFieldDefinitions(normalizedTeamId, team)) as TeamRosterFieldDefinition[];
}

export async function loadRosterImportContextForApp(
  teamId: string,
  user: AuthUser | null,
  options: { fresh?: boolean } = {}
): Promise<RosterImportContextForApp> {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');

  if (options.fresh === true) {
    invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  }
  const snapshot = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!snapshot.team || !hasFullTeamAccess(user, snapshot.team)) {
    throw new Error('You do not have permission to manage roster players for this team.');
  }

  const [fields, players] = await Promise.all([
    loadRosterFieldDefinitionsForApp(normalizedTeamId, user),
    getPlayersWithPrivateRosterContacts(normalizedTeamId, {
      includeInactive: true,
      players: snapshot.players || []
    })
  ]);
  return {
    fields,
    players: Array.isArray(players) ? players : []
  };
}

export async function addRosterPlayerForApp(teamId: string, user: AuthUser | null, input: CreateRosterPlayerForAppInput) {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to manage roster players for this team.');
  }

  const name = cleanString(input?.name);
  if (!name) throw new Error('Player name is required.');

  const rosterFields = await loadRosterFieldDefinitionsForApp(normalizedTeamId, user);
  const rosterFieldValues = normalizeRosterFieldValuesForSave(rosterFields, input?.rosterFieldValues || {});
  const validationErrors = validateRosterProfileValues(rosterFields, rosterFieldValues);
  if (validationErrors.length) {
    throw new Error(validationErrors.join('\n'));
  }
  const { publicValues, privateValues } = splitRosterProfileValuesByVisibility(rosterFields, rosterFieldValues);
  const position = cleanString(publicValues.position);

  // Reject an invalid photo before creating the durable roster owner. Once the
  // owner exists, every later photo failure is reported as partial success so a
  // retry cannot create a duplicate player.
  if (input?.photoFile) {
    validateLegacyRosterPhotoFile(input.photoFile);
  }

  const nativeRuntime = isNativeRuntime();
  const mutationModule = await import('./nativeFirestoreMutation');
  const nativeMutation = nativeRuntime ? mutationModule : null;
  // Reserve and create the final player owner before any photo upload. A
  // permanent Storage object must never exist without its owning roster doc.
  const playerId = mutationModule.createNativeFirestoreDocumentId();
  let player = {
    name,
    number: cleanString(input?.number),
    photoUrl: null as string | null,
    ...(position ? { position } : {}),
    profile: {
      customFields: publicValues
    }
  };
  let savedPlayerId = playerId;
  try {
    if (nativeMutation) {
      await nativeMutation.commitNativeFirestoreWrites([
        {
          pathSegments: ['teams', normalizedTeamId, 'players', playerId],
          data: { ...player, active: true, createdAt: new Date() },
          createOnly: true
        },
        {
          pathSegments: ['teams', normalizedTeamId, 'players', playerId, 'private', 'profile'],
          data: {
            photoPath: null,
            ...(Object.keys(privateValues).length ? { rosterFields: privateValues } : {}),
            updatedAt: new Date()
          }
        }
      ]);
    } else {
      const [savedOperation] = await applyRosterCsvImportOperations(normalizedTeamId, [
        {
          type: 'add',
          playerId,
          payload: { ...player, photoPath: null },
          privateRosterFields: privateValues
        }
      ]);
      savedPlayerId = cleanString(savedOperation?.playerId);
      if (!savedPlayerId) throw new Error('The new roster player could not be saved.');
    }
  } catch (error) {
    const ownerState = isDefinitiveFirestoreWriteFailure(error)
      ? 'not-committed'
      : await getRosterPlayerOwnerState(normalizedTeamId, playerId);
    if (ownerState !== 'committed') throw error;
    savedPlayerId = playerId;
  }

  let nativePhotoPath = '';
  let webPhotoPath = '';
  if (input?.photoFile) {
    try {
      if (nativeRuntime) {
        const uploaded = await import('./nativeStorageUpload').then((module) =>
          module.uploadNativePlayerPhotoFile(input.photoFile!, normalizedTeamId, playerId)
        );
        player = { ...player, photoUrl: uploaded.url };
        nativePhotoPath = uploaded.path;
      } else {
        const uploaded = await uploadPlayerPhoto(input.photoFile, {
          returnUpload: true,
          teamId: normalizedTeamId,
          playerId
        });
        player = { ...player, photoUrl: uploaded.url };
        webPhotoPath = uploaded.path;
      }
    } catch (error) {
      invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
      return {
        playerId: savedPlayerId,
        player: { ...player, photoPath: null },
        photoWarning: `Player was added, but the photo upload failed: ${cleanString((error as { message?: unknown })?.message) || 'Unknown upload error.'}`
      };
    }

    let photoWarning = '';
    try {
      if (nativeMutation) {
        await nativeMutation.commitNativeFirestoreWrites([
          {
            pathSegments: ['teams', normalizedTeamId, 'players', playerId],
            data: { photoUrl: player.photoUrl, updatedAt: new Date() }
          },
          {
            pathSegments: ['teams', normalizedTeamId, 'players', playerId, 'private', 'profile'],
            data: { photoPath: nativePhotoPath || null, updatedAt: new Date() }
          }
        ]);
      } else {
        await applyRosterCsvImportOperations(normalizedTeamId, [
          {
            type: 'update',
            playerId,
            payload: { photoUrl: player.photoUrl, photoPath: webPhotoPath || null }
          }
        ]);
      }
    } catch (error) {
      const uploadedPhotoPath = nativePhotoPath || webPhotoPath;
      const persistenceState = isDefinitiveFirestoreWriteFailure(error)
        ? 'not-committed'
        : await getPlayerPhotoPersistenceState(normalizedTeamId, playerId, uploadedPhotoPath);
      if (persistenceState === 'committed') {
        savedPlayerId = playerId;
      } else {
        if (persistenceState === 'not-committed' && nativePhotoPath) {
          await import('./nativeStorageUpload')
            .then((module) => module.deleteNativePrimaryStorageFile(nativePhotoPath))
            .catch(() => undefined);
        } else if (persistenceState === 'not-committed' && webPhotoPath) {
          await Promise.resolve(deleteLegacyImageUpload(webPhotoPath)).catch(() => undefined);
        }
        if (persistenceState === 'not-committed') {
          player = { ...player, photoUrl: null };
          nativePhotoPath = '';
          webPhotoPath = '';
        }
        photoWarning = `Player was added, but saving the photo reference failed: ${cleanString((error as { message?: unknown })?.message) || 'Unknown save error.'}`;
      }
    }
    invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
    return {
      playerId: savedPlayerId,
      player: { ...player, photoPath: nativePhotoPath || webPhotoPath || null },
      ...(photoWarning ? { photoWarning } : {})
    };
  }
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);

  return {
    playerId: savedPlayerId,
    player: { ...player, photoPath: nativePhotoPath || webPhotoPath || null }
  };
}

export async function applyRosterImportPlanForApp(
  teamId: string,
  user: AuthUser | null,
  operations: RosterImportPlannedOperationForApp[] = [],
  options: {
    pendingActionId?: string;
    rosterAlreadyApplied?: boolean;
  } = {}
): Promise<RosterImportApplyResultForApp> {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error('Review at least one roster operation before importing.');
  }
  if (operations.length > 200) throw new Error('Import at most 200 roster rows at a time.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to manage roster players for this team.');
  }
  const invalidOperation = operations.find((operation) => !['add', 'update', 'deactivate', 'reactivate'].includes(operation.type));
  if (invalidOperation) throw new Error('Roster import contains an unsupported operation.');
  const validationErrors = operations.flatMap((operation) => operation.errors || []);
  if (validationErrors.length > 0) throw new Error(validationErrors.join('\n'));

  const pendingActionId = cleanString(options.pendingActionId);
  const executionOperations = operations.map((operation, index) => ({
    ...operation,
    ...(operation.type === 'add' && pendingActionId && !cleanString(operation.playerId)
      ? { playerId: `${pendingActionId}_player_${index + 1}` }
      : {})
  }));
  const savedOperations =
    options.rosterAlreadyApplied === true
      ? executionOperations
      : pendingActionId
        ? await applyRosterCsvImportOperations(normalizedTeamId, executionOperations, {
            pendingActionId,
            userId: cleanString(user?.uid)
          })
        : await applyRosterCsvImportOperations(normalizedTeamId, executionOperations);
  const deactivatedCount = operations.filter((operation) => operation.type === 'deactivate').length;
  const reactivatedCount = operations.filter((operation) => operation.type === 'reactivate').length;

  const inviteResults: RosterImportApplyResultForApp['inviteResults'] = [];
  for (const operation of (savedOperations as RosterImportPlannedOperationForApp[]).filter(
    (item) => item.type === 'add' || item.type === 'update'
  )) {
    const playerId = cleanString(operation.playerId);
    const number = cleanString(operation.payload?.number);
    for (const request of operation.inviteRequests || []) {
      try {
        const result = await createRosterParentInviteForApp(
          normalizedTeamId,
          user,
          { id: playerId, number } as Pick<TeamDetailPlayer, 'id' | 'number'>,
          { email: request.email, relation: request.relation || 'Parent' },
          pendingActionId ? { idempotencyKey: `${pendingActionId}:invite:${playerId}:${cleanString(request.email).toLowerCase()}` } : {}
        );
        inviteResults.push({
          playerId,
          email: request.email,
          status: result.autoLinked ? 'linked' : result.emailSent ? 'emailed' : 'code-created',
          emailStatus: result.emailSent ? 'emailed' : 'retryable',
          ...(result.emailError ? { error: result.emailError } : {}),
          ...(result.code ? { code: result.code } : {})
        });
      } catch (error: any) {
        logger.warn('Roster import saved a family contact, but its invite could not be created.', {
          error,
          teamId: normalizedTeamId,
          playerId
        });
        inviteResults.push({
          playerId,
          email: request.email,
          status: 'failed',
          emailStatus: 'failed',
          error: error?.message || 'Invite failed.'
        });
      }
    }
  }

  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  const invitationSummary = inviteResults.reduce<RosterImportApplyResultForApp['invitationSummary']>(
    (summary, invite) => {
      if (invite.status === 'linked') summary.linked += 1;
      if (invite.emailStatus === 'emailed') summary.emailed += 1;
      if (invite.emailStatus === 'retryable') {
        summary.retryable += 1;
        summary.retryableRecipients.push(invite.email);
      }
      if (invite.status === 'failed') {
        summary.failed += 1;
        summary.failedRecipients.push(invite.email);
      }
      return summary;
    },
    {
      linked: 0,
      emailed: 0,
      retryable: 0,
      failed: 0,
      retryableRecipients: [],
      failedRecipients: []
    }
  );
  return {
    savedOperations,
    deactivatedCount,
    reactivatedCount,
    invitationSummary,
    inviteResults
  };
}

export async function grantScorekeeperAccessForApp(teamId: string, memberUserId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedUserId = cleanString(memberUserId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedUserId) throw new Error('Team member user ID is required.');
  await grantScorekeeperAccess(normalizedTeamId, normalizedUserId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  invalidateCachedAppData(getParentScheduleScopeCacheKey(normalizedUserId));
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(normalizedUserId));
}

export async function deactivateRosterPlayerForApp(teamId: string, playerId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedPlayerId = cleanString(playerId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedPlayerId) throw new Error('Player ID is required.');
  await deactivatePlayer(normalizedTeamId, normalizedPlayerId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  clearAppDataCache('parent-schedule-scope:');
  clearAppDataCache('teams-summary-bootstrap:');
}

export async function reactivateRosterPlayerForApp(teamId: string, playerId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedPlayerId = cleanString(playerId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedPlayerId) throw new Error('Player ID is required.');
  await reactivatePlayer(normalizedTeamId, normalizedPlayerId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  clearAppDataCache('parent-schedule-scope:');
  clearAppDataCache('teams-summary-bootstrap:');
}

// Match the dashboard's owner-only soft delete (#5315). Check the current team, not a cached settings snapshot.
export async function deleteTeamForApp(teamId: string, user: AuthUser | null) {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!user?.uid) throw new Error('A signed-in account is required.');
  const native = isNativeRuntime();
  const team = native ? await loadNativeTeamDocument(normalizedTeamId) : await loadTeamDocument(normalizedTeamId);
  if (!team) throw new Error('Team not found.');
  if (team.ownerId !== user.uid) {
    throw new Error('Only the team owner can delete this team.');
  }
  if (native) {
    const { commitNativeFirestoreWrites } = await import('./nativeFirestoreMutation');
    const now = new Date();
    await commitNativeFirestoreWrites([
      {
        pathSegments: ['teams', normalizedTeamId],
        data: { active: false, deactivatedAt: now, deactivatedBy: user.uid, updatedAt: now }
      }
    ]);
  } else {
    await deleteTeam(normalizedTeamId);
  }
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(user.uid));
  invalidateCachedAppData(getParentScheduleSummaryCacheKey(user.uid));
  invalidateCachedAppData(getParentHomeSecondaryCacheKey(user.uid));
  clearAppDataCache(publicTeamsListingCachePrefix);
}

export async function revokeScorekeeperAccessForApp(teamId: string, memberUserId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedUserId = cleanString(memberUserId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedUserId) throw new Error('Team member user ID is required.');
  await revokeScorekeeperAccess(normalizedTeamId, normalizedUserId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  invalidateCachedAppData(getParentScheduleScopeCacheKey(normalizedUserId));
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(normalizedUserId));
}

export async function grantTeamMediaManagerAccessForApp(teamId: string, memberUserId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedUserId = cleanString(memberUserId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedUserId) throw new Error('Team member user ID is required.');
  await grantTeamMediaManagerAccess(normalizedTeamId, normalizedUserId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  invalidateCachedAppData(getParentScheduleScopeCacheKey(normalizedUserId));
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(normalizedUserId));
}

export async function revokeTeamMediaManagerAccessForApp(teamId: string, memberUserId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedUserId = cleanString(memberUserId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedUserId) throw new Error('Team member user ID is required.');
  await revokeTeamMediaManagerAccess(normalizedTeamId, normalizedUserId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  invalidateCachedAppData(getParentScheduleScopeCacheKey(normalizedUserId));
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(normalizedUserId));
}

export async function grantVideographerAccessForApp(teamId: string, memberUserId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedUserId = cleanString(memberUserId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedUserId) throw new Error('Team member user ID is required.');
  await grantVideographerAccess(normalizedTeamId, normalizedUserId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  invalidateCachedAppData(getParentScheduleScopeCacheKey(normalizedUserId));
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(normalizedUserId));
}

export async function revokeVideographerAccessForApp(teamId: string, memberUserId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedUserId = cleanString(memberUserId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedUserId) throw new Error('Team member user ID is required.');
  await revokeVideographerAccess(normalizedTeamId, normalizedUserId);
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  invalidateCachedAppData(getParentScheduleScopeCacheKey(normalizedUserId));
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(normalizedUserId));
}

export async function saveTeamScheduleNotificationsForApp(teamId: string, settings: Partial<TeamScheduleNotificationSettings>) {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  const normalizedSettings = normalizeTeamScheduleNotifications(settings);

  await updateTeam(normalizedTeamId, {
    scheduleNotifications: {
      enabled: normalizedSettings.enabled,
      reminderHours: normalizedSettings.reminderHours,
      delivery: normalizedSettings.delivery
    }
  });

  return normalizedSettings;
}

export async function updateTeamSettingsForApp(teamId: string, user: AuthUser | null, input: UpdateTeamSettingsForAppInput) {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to edit this team.');
  }

  const currentSport = cleanString(team?.sport);
  const requestedSport = Object.prototype.hasOwnProperty.call(input || {}, 'sport') ? cleanString(input?.sport) : currentSport;
  const normalizedCurrentSport = normalizeDiamondCompatibleTeamSport(currentSport);
  const normalizedRequestedSport = normalizeDiamondCompatibleTeamSport(requestedSport);
  const enrolledDiamondSport = cleanString(team?.diamondScorebook?.sport);
  const normalizedEnrolledDiamondSport = normalizeDiamondCompatibleTeamSport(enrolledDiamondSport);
  const repairsEnrolledDiamondSport = Boolean(
    normalizedEnrolledDiamondSport && normalizedRequestedSport === normalizedEnrolledDiamondSport
  );
  if (team?.diamondScorebook?.enabled === true && normalizedRequestedSport !== normalizedCurrentSport && !repairsEnrolledDiamondSport) {
    const enrolledSportLabel = enrolledDiamondSport || currentSport || 'its enrolled sport';
    throw new Error(
      `Diamond Scorebook v2 is enrolled for ${enrolledSportLabel}. Keep or restore that sport before saving; no changes were written.`
    );
  }

  const name = cleanString(input?.name);
  if (!name) throw new Error('Team name is required.');

  const rawLeagueUrl = cleanString(input?.leagueUrl);
  const leagueUrl = rawLeagueUrl ? normalizeOptionalHttpUrl(rawLeagueUrl) : null;
  if (rawLeagueUrl && !leagueUrl) throw new Error('League link must be a valid http:// or https:// URL.');

  const rawStreamUrl = cleanString(input?.streamUrl);
  const parsedLivestream = parseTeamLivestreamInput(rawStreamUrl);
  if (rawStreamUrl && !parsedLivestream) throw new Error('Livestream link must be a valid YouTube or Twitch URL.');

  const nativeRuntime = isNativeRuntime();
  let photoUrl = getFirstUrl(team?.photoUrl, team?.teamPhotoUrl, team?.logoUrl, team?.imageUrl) || null;
  const previousPhotoPath = cleanString(team?.photoPath);
  let photoPath: string | null = previousPhotoPath || null;
  let nativePhotoPath = '';
  let webPhotoPath = '';
  if (input?.photoFile) {
    validateLegacyRosterPhotoFile(input.photoFile);
    if (nativeRuntime) {
      const uploaded = await import('./nativeStorageUpload').then((module) =>
        module.uploadNativeTeamPhotoFile(input.photoFile!, normalizedTeamId)
      );
      photoUrl = uploaded.url;
      nativePhotoPath = uploaded.path;
      photoPath = uploaded.path;
    } else {
      const uploaded = await uploadTeamPhoto(input.photoFile, { returnUpload: true, teamId: normalizedTeamId });
      photoUrl = uploaded.url;
      webPhotoPath = uploaded.path;
      photoPath = webPhotoPath || null;
    }
  }

  const payload = {
    name,
    sport: requestedSport,
    zip: normalizeTeamZip(input?.zip),
    // Omission preserves concurrent edits; empty text and false are explicit updates.
    ...(typeof input?.description === 'string' ? { description: cleanString(input.description) } : {}),
    ...(typeof input?.isPublic === 'boolean' ? { isPublic: input.isPublic } : {}),
    photoUrl,
    photoPath,
    leagueUrl,
    twitchChannel: parsedLivestream?.twitchChannel ?? null,
    streamEmbedUrl: parsedLivestream?.streamEmbedUrl ?? null,
    youtubeEmbedUrl: null,
    updatedAt: new Date()
  };

  try {
    if (nativeRuntime) {
      await import('./nativeFirestoreMutation').then((module) =>
        module.commitNativeFirestoreWrites([
          {
            pathSegments: ['teams', normalizedTeamId],
            data: payload
          }
        ])
      );
    } else {
      await updateTeam(normalizedTeamId, payload);
    }
  } catch (error) {
    const uploadedPhotoPath = nativePhotoPath || webPhotoPath;
    const persistenceState = uploadedPhotoPath
      ? isDefinitiveFirestoreWriteFailure(error)
        ? ('not-committed' as const)
        : await getTeamPhotoPersistenceState(normalizedTeamId, uploadedPhotoPath)
      : ('unknown' as const);
    if (persistenceState !== 'committed') {
      if (persistenceState === 'not-committed' && nativePhotoPath) {
        await import('./nativeStorageUpload')
          .then((module) => module.deleteNativePrimaryStorageFile(nativePhotoPath))
          .catch(() => undefined);
      } else if (persistenceState === 'not-committed' && webPhotoPath) {
        await Promise.resolve(deleteLegacyImageUpload(webPhotoPath)).catch(() => undefined);
      }
      throw error;
    }
  }

  if (previousPhotoPath && previousPhotoPath !== photoPath) {
    if (nativeRuntime) {
      await import('./nativeStorageUpload')
        .then((module) => module.deleteNativePrimaryStorageFile(previousPhotoPath))
        .catch(() => undefined);
    } else {
      await Promise.resolve(deleteLegacyImageUpload(previousPhotoPath)).catch(() => undefined);
    }
  }

  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  if (user?.uid) {
    invalidateCachedAppData(getParentScheduleScopeCacheKey(user.uid));
    invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(user.uid));
  }
  clearAppDataCache(publicTeamsListingCachePrefix);
}

function normalizeDiamondCompatibleTeamSport(value: unknown) {
  const sport = cleanString(value).toLowerCase();
  return sport === 'softball' || sport === 'fastpitch' || sport === 'fastpitch softball' ? 'fastpitch' : sport;
}

export async function createStatTrackerConfigForApp(teamId: string, user: AuthUser | null, input: UpsertStatTrackerConfigForAppInput) {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to edit this team.');
  }

  if (!validatePlayerStatConfig(input)) throw new Error(PLAYER_STAT_CONFIG_ERROR);
  const normalizedConfig = normalizeStatTrackerConfig(input);
  normalizedConfig.createdAt = new Date();

  const label = `create stat tracker config ${normalizedTeamId}`;
  const createPromise = Promise.resolve(createConfig(normalizedTeamId, normalizedConfig));

  let created: { id?: string } | FirestoreDocument | null = null;
  try {
    const id = await withTimeout(createPromise, label);
    created = { id };
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    if (error instanceof Error && error.message === `${label} timed out.`) {
      created = { id: await createPromise };
    } else {
      logger.warn('Falling back to REST.', { label, error });
      const document = await nativeCreateDocument(`teams/${encodeURIComponent(normalizedTeamId)}/statTrackerConfigs`, normalizedConfig);
      created = { id: configDocumentId(normalizedTeamId, document) };
    }
  }

  configGenerations.set(normalizedTeamId, Symbol());
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  return cleanString((created as any)?.id);
}

export async function updateStatTrackerConfigForApp(
  teamId: string,
  configId: string,
  user: AuthUser | null,
  input: UpsertStatTrackerConfigForAppInput
) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedConfigId = cleanString(configId);
  if (!normalizedTeamId) throw new Error('Team ID is required.');
  if (!normalizedConfigId) throw new Error('Config ID is required.');

  const { team } = await loadTeamDetailBaseSnapshot(normalizedTeamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('You do not have permission to edit this team.');
  }

  if (!validatePlayerStatConfig(input)) throw new Error(PLAYER_STAT_CONFIG_ERROR);
  const normalizedConfig = normalizeStatTrackerConfig(input);
  normalizedConfig.updatedAt = new Date();

  await writeWithNativeFallback(
    `update stat tracker config ${normalizedTeamId}:${normalizedConfigId}`,
    async () => updateConfig(normalizedTeamId, normalizedConfigId, normalizedConfig),
    async () =>
      nativePatchDocument(
        `teams/${encodeURIComponent(normalizedTeamId)}/statTrackerConfigs/${encodeURIComponent(normalizedConfigId)}`,
        normalizedConfig
      )
  );

  configGenerations.set(normalizedTeamId, Symbol());
  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
}

export function buildAdminAcceptInviteUrl(code: string, baseUrl = getPublicBaseUrl()) {
  return buildAppAcceptInviteUrl(code, 'admin', baseUrl) || null;
}

export function buildPublicTeamGamesIcsUrl(teamId: string) {
  return buildPublicTeamGamesIcsUrlFromRuntime(cleanString(teamId));
}

export function isShareableFanFeedEvent(event: Partial<TeamDetailEvent> = {}) {
  const visibility = cleanString(event.visibility).toLowerCase();
  if (visibility === 'private' || event.isPrivate === true) return false;
  return visibility === 'public' || event.isPublic === true || event.shareable === true || event.publicCalendar === true;
}

export function canExposePublicFanFeed(team: Partial<TeamDetailModel['team']> = {}, events: Array<Partial<TeamDetailEvent>> = []) {
  return (events || []).some((event) => {
    if (cleanString(event.type || 'game').toLowerCase() !== 'game') return false;
    if (cleanString(event.visibility).toLowerCase() === 'private') return false;
    if (event.isPrivate === true) return false;
    if (cleanString(event.status).toLowerCase() === 'deleted') return false;
    if (cleanString(event.liveStatus).toLowerCase() === 'deleted') return false;
    return (team.isPublic === true && team.active !== false) || isShareableFanFeedEvent(event);
  });
}

function getPublicBaseUrl() {
  if (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)) {
    return window.location.origin;
  }
  return 'https://allplays.ai';
}

type CoverageAwareSeasonStats = {
  participants: TeamDetailSeasonStatParticipant[];
  statsByPlayerId: Record<string, Record<string, any>>;
  completeStatsByPlayerId: Record<string, Record<string, any>>;
  presentationByPlayerId: Record<string, CoverageAwareStatPresentation>;
  teamStats: Record<string, any>;
  completeTeamStats: Record<string, any>;
  teamPresentation: CoverageAwareStatPresentation | null;
  projection: {
    hasDiamond: boolean;
    pending: boolean;
    sourceRevisions: readonly number[];
    requestedStatVisibility?: 'public' | 'manager-internal';
    statVisibility?: 'public' | 'manager-internal';
    privateStatsStatus?: 'not-requested' | 'complete' | 'partial' | 'unavailable';
    privateStatsReason?: string | null;
    publicStatsStatus?: DiamondPublicStatsStatus;
  };
};

type TeamDetailSeasonStatParticipant = Pick<TeamDetailPlayer, 'id' | 'name' | 'number' | 'photoUrl'> & {
  canOpenProfile: boolean;
};

type TeamDetailSeasonStatConfigResolution = {
  rawConfigs: Record<string, any>[];
  presentationConfigsById: Map<string, Record<string, any>>;
  publicPresentationConfig: Record<string, any> | null;
  managerPresentationConfig: Record<string, any> | null;
};

function compareExactText(left: unknown, right: unknown) {
  const leftText = cleanString(left);
  const rightText = cleanString(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

function getSharedTeamDetailPresentationOverrides(definitions: Record<string, any>[]) {
  const overrides: Record<string, unknown> = {};
  const fields = ['label', 'acronym', 'group', 'format', 'precision', 'rankingOrder'] as const;
  fields.forEach((field) => {
    const values = definitions.map((definition) => definition?.[field]);
    if (!values.length || !values.every((value) => Object.is(value, values[0]))) return;
    const value = values[0];
    const isSafeText =
      ['label', 'acronym', 'group'].includes(field) &&
      typeof value === 'string' &&
      value === value.trim() &&
      value.length >= 1 &&
      value.length <= 160;
    const isSafeFormat = field === 'format' && ['number', 'percentage'].includes(value);
    const isSafePrecision = field === 'precision' && Number.isSafeInteger(value) && value >= 0 && value <= 6;
    const isSafeRankingOrder = field === 'rankingOrder' && ['asc', 'desc'].includes(value);
    if (isSafeText || isSafeFormat || isSafePrecision || isSafeRankingOrder) overrides[field] = value;
  });
  return overrides;
}

function mergeTeamDetailPresentationConfigs(configs: Record<string, any>[], visibility: 'public' | 'manager-internal') {
  const sortedConfigs = [...configs].sort((left, right) => compareExactText(left?.id, right?.id));
  if (sortedConfigs.length === 1) return sortedConfigs[0];
  if (!sortedConfigs.length) return null;

  const definitionsById = new Map<string, Record<string, any>[]>();
  sortedConfigs.forEach((config) => {
    (Array.isArray(config?.statDefinitions) ? config.statDefinitions : []).forEach((definition: Record<string, any>) => {
      const id = cleanString(definition?.id);
      if (!id) return;
      const definitions = definitionsById.get(id) || [];
      definitions.push(definition);
      definitionsById.set(id, definitions);
    });
  });

  const statDefinitions = [...definitionsById.entries()]
    .sort(([leftId], [rightId]) => compareExactText(leftId, rightId))
    .flatMap(([id, definitions]) => {
      const scopes = new Set(definitions.map((definition) => cleanString(definition?.scope)));
      if (scopes.size !== 1 || !['player', 'team'].includes([...scopes][0] || '')) return [];
      const publicDefinitions = definitions.filter((definition) => cleanString(definition?.visibility) === 'public');
      const visibleDefinitions = visibility === 'public' ? publicDefinitions : definitions;
      if (!visibleDefinitions.length) return [];
      const mergedVisibility = publicDefinitions.length ? 'public' : 'private';
      return [
        {
          ...getSharedTeamDetailPresentationOverrides(visibleDefinitions),
          id,
          scope: [...scopes][0],
          visibility: mergedVisibility,
          topStat: visibleDefinitions.some((definition) => definition?.topStat === true)
        }
      ];
    });

  return {
    ...sortedConfigs[0],
    // The definitions below are the exact visibility-specific union. Leaving
    // legacy columns populated would let later normalization recreate an
    // omitted private definition as public.
    columns: [],
    statDefinitions,
    diamondPublicTeamStatIds: [
      ...new Set(
        sortedConfigs.flatMap((config) => (Array.isArray(config?.diamondPublicTeamStatIds) ? config.diamondPublicTeamStatIds : []))
      )
    ].sort(compareExactText)
  };
}

function resolveTeamDetailSeasonStatConfig({
  teamId,
  games,
  configs
}: {
  teamId: string;
  games: Record<string, any>[];
  configs: Record<string, any>[];
}): TeamDetailSeasonStatConfigResolution | null {
  const safeConfigs = Array.isArray(configs) ? configs : [];
  const diamondGames = (Array.isArray(games) ? games : []).filter((game) => isDiamondV2Game(game));
  if (!diamondGames.length) {
    return {
      rawConfigs: [],
      presentationConfigsById: new Map(),
      publicPresentationConfig: null,
      managerPresentationConfig: null
    };
  }

  const configIds = diamondGames.map((game) => cleanString(game?.statTrackerConfigId));
  const uniqueConfigIds = [...new Set(configIds.filter(Boolean))].sort(compareExactText);
  if (configIds.some((configId) => !configId)) return null;

  const rawConfigs: Record<string, any>[] = [];
  const presentationConfigs: Record<string, any>[] = [];
  for (const configId of uniqueConfigIds) {
    const matchingConfigs = safeConfigs.filter((config) => cleanString(config?.id) === configId);
    if (matchingConfigs.length !== 1) return null;
    const rawConfig = matchingConfigs[0];
    const referencedGames = diamondGames.filter((game) => cleanString(game?.statTrackerConfigId) === configId);
    if (
      referencedGames.some(
        (game) =>
          !currentDiamondStatConfigMatchesActivation({
            teamId,
            game,
            config: rawConfig
          })
      )
    )
      return null;
    const presentationConfig = buildActivationPinnedDiamondPresentationConfig(rawConfig);
    if (!presentationConfig) return null;
    rawConfigs.push(rawConfig);
    presentationConfigs.push(presentationConfig);
  }

  return {
    rawConfigs,
    presentationConfigsById: new Map(presentationConfigs.map((config) => [cleanString(config?.id), config])),
    publicPresentationConfig: mergeTeamDetailPresentationConfigs(presentationConfigs, 'public'),
    managerPresentationConfig: mergeTeamDetailPresentationConfigs(presentationConfigs, 'manager-internal')
  };
}

async function resolveTeamDetailSeasonStatConfigWithFreshRetry({
  generation,
  teamId,
  games,
  configs
}: {
  teamId: string;
  games: Record<string, any>[];
  configs: Record<string, any>[];
  generation: symbol;
}) {
  const initialResolution = resolveTeamDetailSeasonStatConfig({ teamId, games, configs });
  const hasDiamond = games.some((game) => isDiamondV2Game(game));
  if (!hasDiamond || initialResolution) return { configs, resolution: initialResolution };

  let freshConfigs: Record<string, any>[];
  try {
    const loadedConfigs = await loadTeamConfigs(teamId);
    freshConfigs = Array.isArray(loadedConfigs) ? loadedConfigs : [];
  } catch {
    freshConfigs = [];
  }
  const freshResolution = resolveTeamDetailSeasonStatConfig({
    teamId,
    games,
    configs: freshConfigs
  });
  const cachedSnapshot = teamDetailBaseSnapshotCache.get(cleanString(teamId));
  if (cachedSnapshot && generation === configGenerations.get(cleanString(teamId))) {
    cacheTeamDetailBaseSnapshot(
      freshResolution
        ? { ...cachedSnapshot, configs: freshConfigs, configsLoaded: true }
        : { ...cachedSnapshot, configs: [], configsLoaded: false }
    );
  }
  return { configs: freshConfigs, resolution: freshResolution };
}

function getTeamDetailStatConfigForGame(resolution: TeamDetailSeasonStatConfigResolution, game: Record<string, any>) {
  return resolution.presentationConfigsById.get(cleanString(game?.statTrackerConfigId)) || null;
}

function getTeamDetailDiamondStatIdsForGame(
  resolution: TeamDetailSeasonStatConfigResolution,
  game: Record<string, any>,
  visibility: 'public' | 'manager-internal',
  scope: 'player' | 'team'
) {
  const config = getTeamDetailStatConfigForGame(resolution, game);
  const definitions =
    visibility === 'manager-internal' ? getManagerDiamondStatCatalog(config, scope) : getPublicDiamondStatCatalog(config, scope);
  return new Set(definitions.map((definition) => cleanString(definition?.id)).filter(Boolean));
}

function haveDifferentTeamDetailDiamondStatIdSets(
  resolution: TeamDetailSeasonStatConfigResolution,
  games: ReadonlyArray<Record<string, any>>,
  visibility: 'public' | 'manager-internal',
  scope: 'player' | 'team'
) {
  const signatures = games.map((game) =>
    [...getTeamDetailDiamondStatIdsForGame(resolution, game, visibility, scope)].sort(compareExactText).join('\u0000')
  );
  return new Set(signatures).size > 1;
}

function filterTeamDetailStatRecord(value: unknown, allowedIds: ReadonlySet<string>) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => allowedIds.has(key)));
}

function filterTeamDetailDiamondStatDocument(
  value: Record<string, any>,
  allowedIds: ReadonlySet<string>,
  aggregateIds: ReadonlySet<string>,
  clearFamilyCoverage: boolean
) {
  const filterIds = (candidate: unknown) =>
    Array.isArray(candidate) ? candidate.filter((id) => typeof id === 'string' && allowedIds.has(id)) : candidate;
  const statCoverage: Record<string, unknown> = filterTeamDetailStatRecord(value?.statCoverage, allowedIds);
  aggregateIds.forEach((id) => {
    if (!Object.prototype.hasOwnProperty.call(statCoverage, id)) statCoverage[id] = 'not_collected';
  });
  return {
    ...value,
    publicStatIds: filterIds(value?.publicStatIds),
    stats: filterTeamDetailStatRecord(value?.stats, allowedIds),
    derivedStats: filterTeamDetailStatRecord(value?.derivedStats, allowedIds),
    observedStats: filterTeamDetailStatRecord(value?.observedStats, allowedIds),
    observedDerivedStats: filterTeamDetailStatRecord(value?.observedDerivedStats, allowedIds),
    statCoverage,
    statSources: filterTeamDetailStatRecord(value?.statSources, allowedIds),
    unavailableDerivedStats: filterIds(value?.unavailableDerivedStats),
    ...(clearFamilyCoverage ? { coverage: {}, missingStatFamilies: [] } : {})
  };
}

function emptyDiamondManagerStatsResult(status: 'partial' | 'unavailable', reason: string): DiamondManagerStatsReadResult {
  return {
    status,
    reason,
    documentsByGameId: new Map(),
    teamDocumentsByGameId: new Map()
  };
}

function stableRecordFingerprint(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) return `[${value.map(stableRecordFingerprint).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableRecordFingerprint(record[key])}`)
    .join(',')}}`;
}

async function loadChunkedTeamDiamondManagerStatsOnce({
  teamId,
  games,
  playerIds
}: {
  teamId: string;
  games: Record<string, any>[];
  playerIds: string[];
}): Promise<DiamondManagerStatsReadResult> {
  const gameIds = games.map((game) => cleanString(game?.id || game?.gameId));
  const normalizedPlayerIds = [...new Set(playerIds.map(cleanString).filter(Boolean))].sort();
  if (!games.length || gameIds.some((gameId) => !gameId) || new Set(gameIds).size !== gameIds.length || !normalizedPlayerIds.length) {
    return emptyDiamondManagerStatsResult('partial', 'invalid-or-duplicate-season-request');
  }

  const mutableDocumentsByGameId = new Map<string, Array<{ id: string; data: Record<string, unknown> }>>();
  const teamDocumentsByGameId = new Map<string, Record<string, unknown>>();
  const teamDocumentFingerprintByGameId = new Map<string, string>();
  let chunkNumber = 0;
  for (let gameOffset = 0; gameOffset < games.length; gameOffset += DIAMOND_MANAGER_STATS_MAX_GAMES) {
    const gameChunk = games.slice(gameOffset, gameOffset + DIAMOND_MANAGER_STATS_MAX_GAMES);
    const expectedGameIds = new Set(gameChunk.map((game) => cleanString(game?.id || game?.gameId)));
    for (let playerOffset = 0; playerOffset < normalizedPlayerIds.length; playerOffset += DIAMOND_MANAGER_STATS_MAX_PLAYERS) {
      const playerChunk = normalizedPlayerIds.slice(playerOffset, playerOffset + DIAMOND_MANAGER_STATS_MAX_PLAYERS);
      chunkNumber += 1;
      let chunkResult: DiamondManagerStatsReadResult;
      try {
        chunkResult = await loadDiamondManagerStats({ teamId, games: gameChunk, playerIds: playerChunk });
      } catch {
        return emptyDiamondManagerStatsResult('unavailable', `manager-season-chunk-${String(chunkNumber)}:private-read-unavailable`);
      }
      if (chunkResult.status !== 'complete') {
        return emptyDiamondManagerStatsResult(
          chunkResult.status,
          `manager-season-chunk-${String(chunkNumber)}:${chunkResult.reason || 'incomplete'}`
        );
      }
      if (
        [...chunkResult.documentsByGameId.keys()].some((gameId) => !expectedGameIds.has(gameId)) ||
        [...chunkResult.teamDocumentsByGameId.keys()].some((gameId) => !expectedGameIds.has(gameId))
      ) {
        return emptyDiamondManagerStatsResult('partial', 'manager-season-unexpected-game-result');
      }

      for (const [gameId, documents] of chunkResult.documentsByGameId) {
        const mergedDocuments = mutableDocumentsByGameId.get(gameId) || [];
        const seenPlayerIds = new Set(mergedDocuments.map(({ id }) => id));
        if (documents.some(({ id }) => seenPlayerIds.has(id))) {
          return emptyDiamondManagerStatsResult('partial', 'duplicate-manager-player-result');
        }
        mergedDocuments.push(...documents);
        mutableDocumentsByGameId.set(gameId, mergedDocuments);
      }

      for (const game of gameChunk) {
        const gameId = cleanString(game?.id || game?.gameId);
        const teamDocument = chunkResult.teamDocumentsByGameId.get(gameId) || null;
        const teamResolution = resolveDiamondManagerTeamStatDocument({
          game,
          privateDocument: teamDocument,
          loadStatus: chunkResult.status
        });
        if (teamResolution.status !== 'complete' || !teamResolution.document) {
          return emptyDiamondManagerStatsResult(
            teamResolution.status === 'unavailable' ? 'unavailable' : 'partial',
            `manager-season-chunk-${String(chunkNumber)}:${teamResolution.reason || 'private-team-read-incomplete'}`
          );
        }
        const fingerprint = stableRecordFingerprint(teamResolution.document);
        if (teamDocumentFingerprintByGameId.has(gameId) && teamDocumentFingerprintByGameId.get(gameId) !== fingerprint) {
          return emptyDiamondManagerStatsResult('partial', 'incoherent-manager-team-result');
        }
        teamDocumentFingerprintByGameId.set(gameId, fingerprint);
        teamDocumentsByGameId.set(gameId, teamResolution.document);
      }
    }
  }
  if (teamDocumentsByGameId.size !== gameIds.length || gameIds.some((gameId) => !teamDocumentsByGameId.has(gameId))) {
    return emptyDiamondManagerStatsResult('partial', 'manager-season-team-document-missing');
  }

  return {
    status: 'complete',
    reason: null,
    documentsByGameId: new Map(
      [...mutableDocumentsByGameId.entries()].map(([gameId, documents]) => [
        gameId,
        Object.freeze(documents.sort((left, right) => left.id.localeCompare(right.id)))
      ])
    ),
    teamDocumentsByGameId
  };
}

async function loadChunkedTeamDiamondManagerStats(input: {
  teamId: string;
  games: Record<string, any>[];
  playerIds: string[];
}): Promise<DiamondManagerStatsReadResult> {
  const firstAttempt = await loadChunkedTeamDiamondManagerStatsOnce(input);
  if (firstAttempt.status === 'complete' || firstAttempt.reason === 'invalid-or-duplicate-season-request') {
    return firstAttempt;
  }
  return loadChunkedTeamDiamondManagerStatsOnce(input);
}

async function mapInTeamStatsReadBatches<T, R>(
  values: readonly T[],
  batchSize: number,
  mapper: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let offset = 0; offset < values.length; offset += batchSize) {
    const batch = values.slice(offset, offset + batchSize);
    results.push(...(await Promise.all(batch.map((value, index) => mapper(value, offset + index)))));
  }
  return results;
}

function summarizeDiamondPublicStatsStatus(
  statuses: ReadonlyArray<'complete' | 'partial' | 'unavailable'>
): Exclude<DiamondPublicStatsStatus, 'not-requested'> {
  if (statuses.length && statuses.every((status) => status === 'complete')) return 'complete';
  if (!statuses.length || statuses.every((status) => status === 'unavailable')) return 'unavailable';
  return 'partial';
}

type TeamDiamondPublicStatRead = {
  game: Record<string, any>;
  documents: ReadonlyArray<{ id: string; data: Record<string, unknown> }>;
  status: 'complete' | 'partial' | 'unavailable';
  absenceConfirmed: boolean;
};

async function loadTeamDiamondPublicStatBatchOnce(
  teamId: string,
  diamondGames: readonly Record<string, any>[]
): Promise<TeamDiamondPublicStatRead[]> {
  return mapInTeamStatsReadBatches(diamondGames, diamondPublicStatReadConcurrency, async (game) => {
    const gameId = cleanString(game?.id || game?.gameId);
    const collectionPath = getDiamondPublicPlayerStatsCollectionPath({ teamId, gameId, game });
    if (!collectionPath) {
      return { game, documents: [], status: 'partial' as const, absenceConfirmed: false };
    }
    try {
      const snapshot = await getDocs(collection(db, collectionPath));
      const documents: Array<{ id: string; data: Record<string, unknown> }> = [];
      snapshot.forEach((docSnap: any) => {
        const id = cleanString(docSnap.id);
        if (id) documents.push({ id, data: docSnap.data() || {} });
      });
      const resolution = resolveDiamondPublicStatDocuments({ teamId, gameId, game, documents });
      return {
        game,
        documents: resolution.status === 'complete' ? [...resolution.documents] : [],
        status: resolution.status,
        absenceConfirmed: resolution.status === 'complete' && resolution.absenceConfirmed
      };
    } catch {
      return { game, documents: [], status: 'unavailable' as const, absenceConfirmed: false };
    }
  });
}

function isEmptyIncompleteTeamDiamondBatch(reads: readonly TeamDiamondPublicStatRead[]) {
  return reads.every(({ documents }) => documents.length === 0) && reads.some(({ status }) => status !== 'complete');
}

async function loadTeamDiamondPublicStatBatch(
  teamId: string,
  diamondGames: readonly Record<string, any>[]
): Promise<TeamDiamondPublicStatRead[]> {
  const firstAttempt = await loadTeamDiamondPublicStatBatchOnce(teamId, diamondGames);
  if (!isEmptyIncompleteTeamDiamondBatch(firstAttempt)) return firstAttempt;
  return loadTeamDiamondPublicStatBatchOnce(teamId, diamondGames);
}

function normalizeTeamDetailProjectedIdentityText(value: unknown, maxLength: number) {
  if (typeof value !== 'string') return '';
  const normalized = Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    const unsafeControl =
      codePoint <= 31 ||
      (codePoint >= 127 && codePoint <= 159) ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069);
    return unsafeControl ? ' ' : character;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(normalized).slice(0, maxLength).join('');
}

function compareTeamDetailSeasonParticipantId(left: unknown, right: unknown) {
  const leftId = typeof left === 'string' ? left : '';
  const rightId = typeof right === 'string' ? right : '';
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
}

function canOpenTeamDetailPlayerProfile(playerId: unknown) {
  const id = cleanString(playerId);
  return Boolean(id) && !id.startsWith('manual:');
}

function buildTeamDetailSeasonStatParticipants(
  rosterPlayers: readonly Pick<TeamDetailPlayer, 'id' | 'name' | 'number' | 'photoUrl'>[],
  publicReads: readonly TeamDiamondPublicStatRead[]
): TeamDetailSeasonStatParticipant[] {
  const projectedIdentityById = new Map<string, { name: string; number: string }>();
  const orderedReads = [...publicReads].sort((left, right) => {
    const leftTime = toNullableDate(left.game?.date)?.getTime() ?? 0;
    const rightTime = toNullableDate(right.game?.date)?.getTime() ?? 0;
    if (leftTime !== rightTime) return leftTime - rightTime;
    return compareExactText(left.game?.id || left.game?.gameId, right.game?.id || right.game?.gameId);
  });
  orderedReads.forEach(({ documents }) => {
    [...documents]
      .sort((left, right) => compareTeamDetailSeasonParticipantId(left.id, right.id))
      .forEach(({ id: rawId, data }) => {
        const id = typeof rawId === 'string' ? rawId : '';
        if (!id || data?.playerId !== id) return;
        const previous = projectedIdentityById.get(id) || { name: '', number: '' };
        const name = normalizeTeamDetailProjectedIdentityText(data?.playerName, 160);
        const number = normalizeTeamDetailProjectedIdentityText(data?.playerNumber, 32);
        projectedIdentityById.set(id, {
          name: name || previous.name,
          number: number || previous.number
        });
      });
  });

  const rosterIds = new Set<string>();
  const rosterRows = rosterPlayers.flatMap((player) => {
    const id = cleanString(player?.id);
    if (!id || rosterIds.has(id)) return [];
    rosterIds.add(id);
    const projectedIdentity = projectedIdentityById.get(id);
    return [
      {
        id,
        name: projectedIdentity?.name || normalizeTeamDetailProjectedIdentityText(player?.name, 160) || 'Player',
        number: projectedIdentity?.number || normalizeTeamDetailProjectedIdentityText(player?.number, 32),
        photoUrl: player?.photoUrl || null,
        canOpenProfile: canOpenTeamDetailPlayerProfile(id)
      }
    ];
  });
  const projectedOnlyRows = [...projectedIdentityById.entries()]
    .filter(([id]) => !rosterIds.has(id))
    .sort(([leftId], [rightId]) => compareTeamDetailSeasonParticipantId(leftId, rightId))
    .map(([id, identity]) => ({
      id,
      name: identity.name || 'Recorded player',
      number: identity.number || '-',
      photoUrl: null,
      canOpenProfile: false
    }));
  return [...rosterRows, ...projectedOnlyRows];
}

async function loadCoverageAwareSeasonStats(
  teamId: string,
  games: any[],
  {
    requestManagerStats = false,
    players = [],
    publicTeamStatIds = [],
    managerTeamStatIds = [],
    diamondStatConfigResolution = null
  }: {
    requestManagerStats?: boolean;
    players?: Array<Pick<TeamDetailPlayer, 'id' | 'name' | 'number' | 'photoUrl'>>;
    publicTeamStatIds?: string[];
    managerTeamStatIds?: string[];
    diamondStatConfigResolution?: TeamDetailSeasonStatConfigResolution | null;
  } = {}
): Promise<CoverageAwareSeasonStats> {
  const normalizedGames = (Array.isArray(games) ? games : [])
    .map((game) => ({ ...game, id: cleanString(game?.id || game?.gameId) }))
    .filter((game) => game.id);
  const diamondGames = normalizedGames.filter((game) => isDiamondV2Game(game));
  if (
    diamondGames.length &&
    diamondGames.some((game) => {
      const configId = cleanString(game?.statTrackerConfigId);
      const matchingConfigs = (diamondStatConfigResolution?.rawConfigs || []).filter((config) => cleanString(config?.id) === configId);
      return (
        matchingConfigs.length !== 1 ||
        !currentDiamondStatConfigMatchesActivation({
          teamId,
          game,
          config: matchingConfigs[0]
        })
      );
    })
  ) {
    throw new Error(diamondStatConfigUnavailableMessage);
  }
  const clearPublicPlayerFamilyCoverage = haveDifferentTeamDetailDiamondStatIdSets(
    diamondStatConfigResolution!,
    diamondGames,
    'public',
    'player'
  );
  const clearManagerPlayerFamilyCoverage = haveDifferentTeamDetailDiamondStatIdSets(
    diamondStatConfigResolution!,
    diamondGames,
    'manager-internal',
    'player'
  );
  const clearPublicTeamFamilyCoverage = haveDifferentTeamDetailDiamondStatIdSets(
    diamondStatConfigResolution!,
    diamondGames,
    'public',
    'team'
  );
  const clearManagerTeamFamilyCoverage = haveDifferentTeamDetailDiamondStatIdSets(
    diamondStatConfigResolution!,
    diamondGames,
    'manager-internal',
    'team'
  );
  const publicPlayerAggregateIds = new Set(
    getPublicDiamondStatCatalog(diamondStatConfigResolution?.publicPresentationConfig || null, 'player')
      .map((definition) => cleanString(definition?.id))
      .filter(Boolean)
  );
  const managerPlayerAggregateIds = new Set(
    getManagerDiamondStatCatalog(diamondStatConfigResolution?.managerPresentationConfig || null, 'player')
      .map((definition) => cleanString(definition?.id))
      .filter(Boolean)
  );
  const diamondGameIds = new Set(diamondGames.map((game) => game.id));
  const legacyGameIds = normalizedGames.map((game) => game.id).filter((gameId) => !diamondGameIds.has(gameId));
  const legacyStatsByPlayerId = legacyGameIds.length ? await Promise.resolve(getAggregatedStatsForGames(teamId, legacyGameIds)) : {};
  const rosterParticipants = buildTeamDetailSeasonStatParticipants(players, []);

  if (!diamondGames.length) {
    return {
      participants: rosterParticipants,
      statsByPlayerId: legacyStatsByPlayerId || {},
      completeStatsByPlayerId: legacyStatsByPlayerId || {},
      presentationByPlayerId: {},
      teamStats: {},
      completeTeamStats: {},
      teamPresentation: null,
      projection: { hasDiamond: false, pending: false, sourceRevisions: [] }
    };
  }

  const publicDiamondDocuments = await loadTeamDiamondPublicStatBatch(teamId, diamondGames);
  if (isEmptyIncompleteTeamDiamondBatch(publicDiamondDocuments)) {
    throw new Error('Diamond season statistics are temporarily unavailable. Refresh to retry.');
  }
  const participants = buildTeamDetailSeasonStatParticipants(players, publicDiamondDocuments);
  const publicReadByGameId = new Map(publicDiamondDocuments.map((read) => [cleanString(read.game?.id || read.game?.gameId), read]));
  let managerBatch: DiamondManagerStatsReadResult | null = null;
  let managerFailureReason: string | null = null;
  let managerSelectedDocuments: Array<{
    game: Record<string, any>;
    documents: ReadonlyArray<{ id: string; data: Record<string, unknown> }>;
  }> | null = null;
  let managerTeamDocumentsByGameId: ReadonlyMap<string, Record<string, unknown>> | null = null;
  if (requestManagerStats && publicDiamondDocuments.every(({ status }) => status === 'complete')) {
    managerBatch = await loadChunkedTeamDiamondManagerStats({
      teamId,
      games: diamondGames,
      playerIds: participants.map(({ id }) => id)
    });
    if (managerBatch.status === 'complete') {
      const resolutions = diamondGames.map((game) => {
        const gameId = cleanString(game?.id || game?.gameId);
        const expectedPlayerIds = (publicReadByGameId.get(gameId)?.documents || []).map(({ id }) => id);
        const privateDocuments = [...(managerBatch?.documentsByGameId.get(gameId) || [])];
        if (!expectedPlayerIds.length) {
          return privateDocuments.length
            ? { status: 'partial' as const, reason: 'private-read-unexpected', documents: [] as const }
            : { status: 'complete' as const, reason: null, documents: [] as const };
        }
        return resolveDiamondManagerStatDocuments({
          game,
          expectedPlayerIds,
          privateDocuments,
          loadStatus: managerBatch?.status || 'partial'
        });
      });
      const teamResolutions = diamondGames.map((game) => {
        const gameId = cleanString(game?.id || game?.gameId);
        const gameTeamStatIds = getTeamDetailDiamondStatIdsForGame(diamondStatConfigResolution!, game, 'manager-internal', 'team');
        if (!gameTeamStatIds.size) {
          return { status: 'complete' as const, reason: null, document: null };
        }
        return resolveDiamondManagerTeamStatDocument({
          game,
          privateDocument: managerBatch?.teamDocumentsByGameId.get(gameId) || null,
          loadStatus: managerBatch?.status || 'partial'
        });
      });
      if (resolutions.every(({ status }) => status === 'complete') && teamResolutions.every(({ status }) => status === 'complete')) {
        managerSelectedDocuments = diamondGames.map((game, index) => ({
          game,
          documents: resolutions[index].documents
        }));
        managerTeamDocumentsByGameId = new Map(
          diamondGames.flatMap((game, index) => {
            const document = teamResolutions[index].document;
            return document ? [[cleanString(game?.id || game?.gameId), document] as const] : [];
          })
        );
      } else {
        managerFailureReason =
          resolutions.find(({ status }) => status !== 'complete')?.reason ||
          teamResolutions.find(({ status }) => status !== 'complete')?.reason ||
          'private-result-incomplete';
      }
    } else {
      managerFailureReason = managerBatch.reason;
    }
  } else if (requestManagerStats) {
    managerFailureReason = 'public-participant-read-incomplete';
  }
  if (managerSelectedDocuments) {
    const selectedDiamondDocuments = managerSelectedDocuments
      .filter(({ game, documents }) => {
        const publicRead = publicReadByGameId.get(cleanString(game?.id || game?.gameId));
        return documents.length > 0 || !(publicRead?.status === 'complete' && publicRead.absenceConfirmed);
      })
      .map(({ game, documents }) => ({
        game,
        documents: documents.map(({ id, data }) => ({
          id,
          data: filterTeamDetailDiamondStatDocument(
            data,
            getTeamDetailDiamondStatIdsForGame(diamondStatConfigResolution!, game, 'manager-internal', 'player'),
            managerPlayerAggregateIds,
            clearManagerPlayerFamilyCoverage
          )
        }))
      }));
    const aggregate = aggregateCoverageAwareSeasonStats({ legacyStatsByPlayerId, diamondGames: selectedDiamondDocuments });
    const teamAggregate = aggregateCoverageAwareTeamStats({
      allowedStatIds: managerTeamStatIds,
      diamondGames: diamondGames.map((game) => {
        const gameId = cleanString(game?.id || game?.gameId);
        const gameTeamStatIds = getTeamDetailDiamondStatIdsForGame(diamondStatConfigResolution!, game, 'manager-internal', 'team');
        return {
          game,
          document: managerTeamDocumentsByGameId?.get(gameId)
            ? filterTeamDetailDiamondStatDocument(
                managerTeamDocumentsByGameId.get(gameId)!,
                gameTeamStatIds,
                new Set(managerTeamStatIds),
                clearManagerTeamFamilyCoverage
              )
            : null
        };
      })
    });
    return {
      participants,
      ...aggregate,
      teamStats: teamAggregate.stats,
      completeTeamStats: teamAggregate.completeStats,
      teamPresentation: { ...teamAggregate.presentation, statVisibility: 'manager-internal' },
      projection: {
        ...aggregate.projection,
        pending: aggregate.projection.pending || teamAggregate.projection.pending,
        sourceRevisions: [...new Set([...aggregate.projection.sourceRevisions, ...teamAggregate.projection.sourceRevisions])].sort(
          (a, b) => a - b
        ),
        requestedStatVisibility: 'manager-internal',
        statVisibility: 'manager-internal',
        privateStatsStatus: 'complete',
        privateStatsReason: null,
        publicStatsStatus: summarizeDiamondPublicStatsStatus(publicDiamondDocuments.map(({ status }) => status))
      }
    };
  }

  const aggregate = aggregateCoverageAwareSeasonStats({
    legacyStatsByPlayerId,
    diamondGames: publicDiamondDocuments
      .filter(({ documents, status, absenceConfirmed }) => documents.length > 0 || !(status === 'complete' && absenceConfirmed))
      .map(({ game, documents }) => {
        const gamePlayerStatIds = getTeamDetailDiamondStatIdsForGame(diamondStatConfigResolution!, game, 'public', 'player');
        return {
          game,
          documents: documents.map(({ id, data }) => ({
            id,
            data: filterTeamDetailDiamondStatDocument(data, gamePlayerStatIds, publicPlayerAggregateIds, clearPublicPlayerFamilyCoverage)
          }))
        };
      })
  });
  const publicTeamAggregateIds = new Set(publicTeamStatIds);
  const publicTeamDocuments = diamondGames.map((game) => {
    const gameTeamStatIds = getTeamDetailDiamondStatIdsForGame(diamondStatConfigResolution!, game, 'public', 'team');
    const resolution = resolveDiamondPublicTeamStatDocument({
      game,
      allowedStatIds: [...gameTeamStatIds]
    });
    return {
      game,
      document:
        resolution.status === 'complete' && resolution.document
          ? filterTeamDetailDiamondStatDocument(resolution.document, gameTeamStatIds, publicTeamAggregateIds, clearPublicTeamFamilyCoverage)
          : null,
      status: resolution.status
    };
  });
  const teamAggregate = aggregateCoverageAwareTeamStats({
    allowedStatIds: publicTeamStatIds,
    diamondGames: publicTeamDocuments
  });
  const publicStatsStatus = summarizeDiamondPublicStatsStatus([
    ...publicDiamondDocuments.map(({ status }) => status),
    ...publicTeamDocuments.map(({ status }) => status)
  ]);
  return {
    participants,
    ...aggregate,
    teamStats: teamAggregate.stats,
    completeTeamStats: teamAggregate.completeStats,
    teamPresentation: { ...teamAggregate.presentation, statVisibility: 'public' },
    projection: {
      ...aggregate.projection,
      hasDiamond: true,
      pending: aggregate.projection.pending || teamAggregate.projection.pending || publicStatsStatus !== 'complete',
      sourceRevisions: [...new Set([...aggregate.projection.sourceRevisions, ...teamAggregate.projection.sourceRevisions])].sort(
        (a, b) => a - b
      ),
      requestedStatVisibility: requestManagerStats ? 'manager-internal' : 'public',
      statVisibility: 'public',
      privateStatsStatus: !requestManagerStats ? 'not-requested' : managerBatch?.status === 'unavailable' ? 'unavailable' : 'partial',
      privateStatsReason: requestManagerStats ? managerFailureReason || managerBatch?.reason || 'private-read-incomplete' : null,
      publicStatsStatus
    }
  };
}

function buildCoverageAwareRosterStatisticsTable({
  players,
  snapshot,
  config
}: {
  players: TeamDetailPlayer[];
  snapshot: CoverageAwareSeasonStats;
  config?: Record<string, any> | null;
}): Omit<TeamDetailRosterStatisticsTable, 'seasonLabel'> {
  const visibleDiamondStatCatalog =
    snapshot.projection.statVisibility === 'manager-internal'
      ? getManagerDiamondStatCatalog(config, 'player')
      : getPublicDiamondStatCatalog(config, 'player');
  const columns = visibleDiamondStatCatalog.map((definition) => ({
    id: String(definition.id || ''),
    label: String(definition.label || definition.id || ''),
    format: definition.format ? String(definition.format) : undefined,
    precision: Number.isInteger(Number(definition.precision)) ? Number(definition.precision) : undefined
  }));
  const visibleTeamStatCatalog =
    snapshot.projection.statVisibility === 'manager-internal'
      ? getManagerDiamondStatCatalog(config, 'team')
      : getPublicDiamondStatCatalog(config, 'team');
  const teamColumns = visibleTeamStatCatalog.map((definition) => ({
    id: String(definition.id || ''),
    label: String(definition.label || definition.id || ''),
    format: definition.format ? String(definition.format) : undefined,
    precision: Number.isInteger(Number(definition.precision)) ? Number(definition.precision) : undefined
  }));
  const displayPlayers = snapshot.participants.length
    ? snapshot.participants
    : players.map((player) => ({
        ...player,
        canOpenProfile: canOpenTeamDetailPlayerProfile(player.id)
      }));
  return {
    columns,
    rows: displayPlayers.map((player) => {
      const stats = snapshot.statsByPlayerId[player.id] || {};
      const presentation = snapshot.presentationByPlayerId[player.id] || {
        isDiamond: true,
        statCoverage: {},
        observedStatKeys: [],
        unavailableStatKeys: columns.map((column) => column.id),
        projectionPending: snapshot.projection.pending
      };
      return {
        playerId: player.id,
        playerName: player.name,
        playerNumber: player.number,
        canOpenProfile: player.canOpenProfile,
        values: Object.fromEntries(
          columns.map((column) => {
            const definition = visibleDiamondStatCatalog.find((candidate) => candidate.id === column.id) || {};
            const displayed = getCoverageAwareStatValue(presentation, stats, column.id, definition);
            const numeric = Number(displayed.value);
            return [
              column.id,
              {
                value: displayed.available && Number.isFinite(numeric) ? numeric : null,
                formattedValue: displayed.text,
                available: displayed.available,
                observed: displayed.observed,
                status: displayed.status
              }
            ];
          })
        )
      };
    }),
    teamStats: snapshot.teamPresentation
      ? {
          columns: teamColumns,
          values: Object.fromEntries(
            teamColumns.map((column) => {
              const definition = visibleTeamStatCatalog.find((candidate) => candidate.id === column.id) || {};
              const displayed = getCoverageAwareStatValue(snapshot.teamPresentation, snapshot.teamStats, column.id, definition);
              const numeric = Number(displayed.value);
              return [
                column.id,
                {
                  value: displayed.available && Number.isFinite(numeric) ? numeric : null,
                  formattedValue: displayed.text,
                  available: displayed.available,
                  observed: displayed.observed,
                  status: displayed.status
                }
              ];
            })
          ),
          presentation: snapshot.teamPresentation
        }
      : undefined,
    diamond: snapshot.projection
  };
}

export async function loadParentTeamDetail(
  teamId: string,
  user: AuthUser | null,
  options: { includeDeferredData?: boolean; savedConfigId?: string } = {}
): Promise<TeamDetailModel> {
  const generation = configGeneration(teamId);
  const includeDeferredData = options.includeDeferredData === true;
  const {
    team: loadedTeam,
    players: publicPlayers,
    games,
    configs,
    accessUser,
    recoverySession
  } = await loadTeamDetailBaseSnapshot(teamId, { includeGamesAndConfigs: true, user, savedConfigId: options.savedConfigId });
  const team = recoverySession ? loadedTeam : await recoverAuthoritativeManagedTeam(teamId, user, loadedTeam);

  if (!team) throw new Error('Team not found.');

  const players = await loadPrivilegedTeamPlayers(teamId, recoverySession ? accessUser : user, team, publicPlayers, recoverySession);

  const requestManagerStats = hasFullTeamAccess(accessUser, team);
  const linkedPlayerIds = getLinkedPlayerIds(accessUser, teamId, team, publicPlayers);
  const normalizedSeasonPlayers = normalizePlayers(players, linkedPlayerIds);
  const completedGames = (Array.isArray(games) ? games : []).filter(isCompletedGame);
  const completedGameIds = completedGames.map((game: any) => cleanString(game.id || game.gameId)).filter(Boolean);
  const seasonStatConfigRead = await resolveTeamDetailSeasonStatConfigWithFreshRetry({
    generation,
    teamId,
    games: completedGames,
    configs
  });
  const seasonStatConfigResolution = seasonStatConfigRead.resolution;
  const publicTeamStatIds = getPublicDiamondStatCatalog(seasonStatConfigResolution?.publicPresentationConfig || null, 'team').map(
    ({ id }) => String(id)
  );
  const managerTeamStatIds = getManagerDiamondStatCatalog(seasonStatConfigResolution?.managerPresentationConfig || null, 'team').map(
    ({ id }) => String(id)
  );

  const [seasonStatsSnapshot, trackingItems, trackingStatuses, localSponsors, adSponsors] = includeDeferredData
    ? await Promise.all([
        completedGameIds.length
          ? loadCoverageAwareSeasonStats(teamId, completedGames, {
              requestManagerStats,
              players: normalizedSeasonPlayers,
              publicTeamStatIds,
              managerTeamStatIds,
              diamondStatConfigResolution: seasonStatConfigResolution
            }).catch(() => null)
          : Promise.resolve(null),
        linkedPlayerIds.length ? Promise.resolve(getPublicTrackingItems(teamId)).catch(() => []) : Promise.resolve([]),
        linkedPlayerIds.length ? Promise.resolve(getPlayerTrackingStatuses(teamId, linkedPlayerIds)).catch(() => []) : Promise.resolve([]),
        Promise.resolve(getLocalAttractionSponsors(teamId)).catch(() => []),
        Promise.resolve(getAdSpaceSponsors(teamId)).catch(() => [])
      ])
    : await Promise.all([Promise.resolve(null), Promise.resolve([]), Promise.resolve([]), Promise.resolve([]), Promise.resolve([])]);
  const seasonStatsByPlayerId = seasonStatsSnapshot?.projection.hasDiamond
    ? seasonStatsSnapshot.completeStatsByPlayerId
    : seasonStatsSnapshot?.statsByPlayerId || {};
  const completedGamesHaveDiamond = completedGames.some((game) => isDiamondV2Game(game));
  const detailStatConfigs = completedGamesHaveDiamond
    ? [
        seasonStatsSnapshot?.projection.statVisibility === 'manager-internal'
          ? seasonStatConfigResolution?.managerPresentationConfig
          : seasonStatConfigResolution?.publicPresentationConfig
      ].filter((config): config is Record<string, any> => Boolean(config))
    : configs;

  const overviewSchedule = await loadTeamDetailOverviewSchedule(teamId, cleanString(team?.name) || teamId, accessUser).catch((error) => {
    logger.warn('Unable to merge imported calendar events into team overview.', {
      operation: 'team-overview-schedule-load',
      teamId,
      error
    });
    return null;
  });

  if (recoverySession) requireCurrentTeamSession(recoverySession);
  return buildTeamDetailModel({
    teamId,
    team,
    players,
    games,
    configs,
    leaderboardConfigs: detailStatConfigs,
    leaderboardPlayers:
      seasonStatsSnapshot?.participants ||
      normalizedSeasonPlayers.map((player) => ({
        ...player,
        canOpenProfile: canOpenTeamDetailPlayerProfile(player.id)
      })),
    scheduleEvents: accessUser?.uid && overviewSchedule ? overviewSchedule : undefined,
    user: accessUser,
    linkedPlayerIds,
    seasonStatsByPlayerId,
    trackingItems,
    trackingStatuses,
    sponsors: [...normalizeSponsorList(adSponsors), ...normalizeSponsorList(localSponsors)],
    includeStaffPermissions: false,
    includeInsights: includeDeferredData
  });
}

async function loadTeamDetailOverviewSchedule(teamId: string, teamName: string, user: AuthUser | null) {
  const { loadTeamOverviewSchedule } = await import('./scheduleService');
  return withTimeout(loadTeamOverviewSchedule(teamId, teamName, user), 'Optional team calendar', optionalCalendarTimeoutMs);
}

type OverviewEvents = Pick<TeamDetailModel, 'upcomingEvents' | 'recentResults' | 'nextEvent'>;

export async function loadParentTeamDetailBootstrap(
  teamId: string,
  user: AuthUser | null,
  options: {
    includeOverviewSchedule?: boolean;
    onOverviewReady?: (base: TeamDetailModel, events: OverviewEvents) => void;
  } = {}
): Promise<TeamDetailModel> {
  const { team: loadedTeam, players: publicPlayers, accessUser, recoverySession } = await loadTeamDetailBaseSnapshot(teamId, {
    includeGamesAndConfigs: false,
    // A saved link must not reopen a team deactivated since the last visit.
    refreshTeam: true,
    user
  });
  const team = recoverySession ? loadedTeam : await recoverAuthoritativeManagedTeam(teamId, user, loadedTeam);

  if (!team || !isTeamActive(team)) throw new Error('Team not found.');

  const players = await loadPrivilegedTeamPlayers(teamId, recoverySession ? accessUser : user, team, publicPlayers, recoverySession);

  const linkedPlayerIds = getLinkedPlayerIds(accessUser, teamId, team, publicPlayers);
  const model = buildTeamDetailModel({
    teamId,
    team,
    players,
    games: [],
    configs: [],
    user: accessUser,
    linkedPlayerIds,
    seasonStatsByPlayerId: {},
    trackingItems: [],
    trackingStatuses: [],
    sponsors: [],
    includeStaffPermissions: false,
    includeInsights: false
  });
  if (options.includeOverviewSchedule === false || !accessUser?.uid) return model;

  const overview = loadTeamDetailOverviewSchedule(teamId, model.team.name, accessUser)
    .then((rows): OverviewEvents | null => {
      if (!rows) return null;
      const { upcoming, recent } = normalizeEvents(mergeTeamScheduleSources([], rows));
      return { upcomingEvents: upcoming, recentResults: recent, nextEvent: upcoming[0] || null };
    })
    .catch((error) => {
      logger.warn('Unable to merge imported calendar events into team overview.', {
        operation: 'team-overview-schedule-load',
        teamId,
        error
      });
      return null;
    });

  const { onOverviewReady } = options;
  if (onOverviewReady) {
    void overview.then((events) => {
      if (events && (!recoverySession || firebaseAuth.currentUser === recoverySession)) onOverviewReady(model, events);
    });
    return model;
  }
  const events = await overview;
  if (recoverySession) requireCurrentTeamSession(recoverySession);
  return { ...model, ...events };
}

export function loadTeamDetailInsights(teamId: string, user: AuthUser | null): Promise<TeamDetailInsightsPayload> {
  const normalizedTeamId = cleanString(teamId);
  const cacheKey = `${normalizedTeamId}::${cleanString(user?.uid) || 'anonymous'}`;
  const cachedBase = teamDetailBaseSnapshotCache.get(normalizedTeamId);
  const managerPrivateRequest = hasFullTeamAccess(user, cachedBase?.team);
  if (managerPrivateRequest) {
    // Authoritative game heads and current role must be reloaded for every
    // internal-stat request; corrections and revocations cannot share cache.
    teamDetailBaseSnapshotCache.delete(normalizedTeamId);
    teamDetailInsightsCache.delete(cacheKey);
  }
  const session = !isNativeRuntime() ? firebaseAuth.currentUser ?? null : null;
  const cached = teamDetailInsightsCache.get(cacheKey);
  if (cached && cached.user === user && cached.session === session) return cached.request;

  const request = (async () => {
    const generation = configGeneration(normalizedTeamId);
    const { team, players, games, configs, accessUser, recoverySession } = await loadTeamDetailBaseSnapshot(normalizedTeamId, { user });

    if (!team) throw new Error('Team not found.');

    const requestManagerStats = hasFullTeamAccess(accessUser, team);

    const linkedPlayerIds = getLinkedPlayerIds(accessUser, normalizedTeamId, team, players);
    const seasonLabels = listSeasonLabels(games);
    const currentYearLabel = String(new Date().getFullYear());
    const seasonLabel = seasonLabels.includes(currentYearLabel) ? currentYearLabel : seasonLabels[0] || currentYearLabel;
    const normalizedPlayers = normalizePlayers(players, linkedPlayerIds);
    const completedGamesBySeason = new Map<string, any[]>();
    const completedGames: any[] = [];
    (Array.isArray(games) ? games : []).filter(isCompletedGame).forEach((game: any) => {
      const label = getAnalyticsSeasonLabel(game, toDate(game?.date));
      const seasonGames = completedGamesBySeason.get(label) || [];
      const id = cleanString(game.id || game.gameId);
      if (id) {
        seasonGames.push(game);
        completedGames.push(game);
      }
      completedGamesBySeason.set(label, seasonGames);
    });
    const completedGamesHaveDiamond = completedGames.some((game) => isDiamondV2Game(game));
    const aggregateStatConfigRead = await resolveTeamDetailSeasonStatConfigWithFreshRetry({
      generation,
      teamId: normalizedTeamId,
      games: completedGames,
      configs
    });
    const analyticsConfigs = aggregateStatConfigRead.configs;
    const defaultRosterConfig =
      selectAnalyticsConfig(analyticsConfigs, team?.sport) || (Array.isArray(analyticsConfigs) ? analyticsConfigs[0] : null);

    const seasonEntries = Array.from(completedGamesBySeason.entries());
    const seasonStatsResultsPromise = mapInTeamStatsReadBatches(seasonEntries, seasonStatsReadConcurrency, async ([label, seasonGames]) => {
      try {
        const statConfigResolution = resolveTeamDetailSeasonStatConfig({
          teamId: normalizedTeamId,
          games: seasonGames,
          configs: analyticsConfigs
        });
        const seasonHasDiamond = seasonGames.some((game) => isDiamondV2Game(game));
        if (seasonHasDiamond && !statConfigResolution) {
          throw new Error(diamondStatConfigUnavailableMessage);
        }
        const publicSeasonStatConfig = statConfigResolution?.publicPresentationConfig || defaultRosterConfig;
        const managerSeasonStatConfig = statConfigResolution?.managerPresentationConfig || defaultRosterConfig;
        const publicTeamStatIds = getPublicDiamondStatCatalog(publicSeasonStatConfig, 'team').map(({ id }) => String(id));
        const managerTeamStatIds = getManagerDiamondStatCatalog(managerSeasonStatConfig, 'team').map(({ id }) => String(id));
        const snapshot = seasonGames.length
          ? await loadCoverageAwareSeasonStats(normalizedTeamId, seasonGames, {
              requestManagerStats,
              players: normalizedPlayers,
              publicTeamStatIds,
              managerTeamStatIds,
              diamondStatConfigResolution: statConfigResolution
            })
          : {
              participants: normalizedPlayers.map((player) => ({
                ...player,
                canOpenProfile: canOpenTeamDetailPlayerProfile(player.id)
              })),
              statsByPlayerId: {},
              completeStatsByPlayerId: {},
              presentationByPlayerId: {},
              teamStats: {},
              completeTeamStats: {},
              teamPresentation: null,
              projection: { hasDiamond: false, pending: false, sourceRevisions: [] }
            };
        return {
          label,
          snapshot,
          config: snapshot.projection.statVisibility === 'manager-internal' ? managerSeasonStatConfig : publicSeasonStatConfig,
          unavailable: false
        };
      } catch (error) {
        logger.warn('Unable to load roster statistics for season.', {
          operation: 'team-roster-season-statistics-load',
          teamId: normalizedTeamId,
          seasonLabel: label,
          error
        });
        return {
          label,
          snapshot: {
            participants: normalizedPlayers.map((player) => ({
              ...player,
              canOpenProfile: canOpenTeamDetailPlayerProfile(player.id)
            })),
            statsByPlayerId: {},
            completeStatsByPlayerId: {},
            presentationByPlayerId: {},
            teamStats: {},
            completeTeamStats: {},
            teamPresentation: null,
            projection: {
              hasDiamond: seasonGames.some((game) => isDiamondV2Game(game)),
              pending: seasonGames.some((game) => isDiamondV2Game(game)),
              sourceRevisions: [],
              requestedStatVisibility: requestManagerStats ? ('manager-internal' as const) : ('public' as const),
              statVisibility: 'public' as const,
              privateStatsStatus: requestManagerStats ? ('unavailable' as const) : ('not-requested' as const),
              privateStatsReason: requestManagerStats ? 'season-stats-load-failed' : null,
              publicStatsStatus: 'unavailable' as const
            }
          },
          config: null,
          unavailable: true
        };
      }
    });
    const leaderboardConfigResolution = aggregateStatConfigRead.resolution;
    const leaderboardPublicStatConfig = leaderboardConfigResolution?.publicPresentationConfig || defaultRosterConfig;
    const leaderboardManagerStatConfig = leaderboardConfigResolution?.managerPresentationConfig || defaultRosterConfig;
    const leaderboardPublicTeamStatIds = getPublicDiamondStatCatalog(leaderboardPublicStatConfig, 'team').map(({ id }) => String(id));
    const leaderboardManagerTeamStatIds = getManagerDiamondStatCatalog(leaderboardManagerStatConfig, 'team').map(({ id }) => String(id));
    const leaderboardStatsPromise =
      seasonEntries.length === 1
        ? seasonStatsResultsPromise.then(([result]) =>
            result?.snapshot.projection.hasDiamond
              ? {
                  statsByPlayerId: result.snapshot.completeStatsByPlayerId,
                  participants: result.snapshot.participants,
                  diamond: true,
                  statVisibility: result.snapshot.projection.statVisibility || 'public',
                  config: result.config
                }
              : {
                  statsByPlayerId: result?.snapshot.statsByPlayerId || {},
                  participants: result?.snapshot.participants || normalizedPlayers,
                  diamond: false,
                  statVisibility: 'public' as const,
                  config: result?.config || defaultRosterConfig
                }
          )
        : completedGames.length
          ? completedGamesHaveDiamond && !leaderboardConfigResolution
            ? Promise.resolve({
                statsByPlayerId: {},
                participants: normalizedPlayers,
                diamond: true,
                statVisibility: 'public' as const,
                config: null
              })
            : loadCoverageAwareSeasonStats(normalizedTeamId, completedGames, {
                requestManagerStats,
                players: normalizedPlayers,
                publicTeamStatIds: leaderboardPublicTeamStatIds,
                managerTeamStatIds: leaderboardManagerTeamStatIds,
                diamondStatConfigResolution: leaderboardConfigResolution
              })
                .then((snapshot) =>
                  snapshot.projection.hasDiamond
                    ? {
                        statsByPlayerId: snapshot.completeStatsByPlayerId,
                        participants: snapshot.participants,
                        diamond: true,
                        statVisibility: snapshot.projection.statVisibility || 'public',
                        config:
                          snapshot.projection.statVisibility === 'manager-internal'
                            ? leaderboardConfigResolution?.managerPresentationConfig || null
                            : leaderboardConfigResolution?.publicPresentationConfig || null
                      }
                    : {
                        statsByPlayerId: snapshot.statsByPlayerId,
                        participants: snapshot.participants,
                        diamond: false,
                        statVisibility: 'public' as const,
                        config: defaultRosterConfig
                      }
                )
                .catch(() => ({
                  statsByPlayerId: {},
                  participants: normalizedPlayers,
                  diamond: completedGamesHaveDiamond,
                  statVisibility: 'public' as const,
                  config: completedGamesHaveDiamond ? null : defaultRosterConfig
                }))
          : Promise.resolve({
              statsByPlayerId: {},
              participants: normalizedPlayers,
              diamond: false,
              statVisibility: 'public' as const,
              config: defaultRosterConfig
            });
    const [leaderboardStatsResult, seasonStatsResults] = await Promise.all([leaderboardStatsPromise, seasonStatsResultsPromise]);
    const seasonStatsBySeason = Object.fromEntries(seasonStatsResults.map(({ label, snapshot }) => [label, snapshot]));
    const seasonConfigBySeason = Object.fromEntries(seasonStatsResults.map(({ label, config }) => [label, config]));
    const unavailableSeasons = seasonStatsResults.filter(({ unavailable }) => unavailable).map(({ label }) => label);
    const unavailableSeasonSet = new Set(unavailableSeasons);
    const leaderboardConfigs = leaderboardStatsResult.diamond
      ? leaderboardStatsResult.config
        ? [
            {
              ...leaderboardStatsResult.config,
              statDefinitions:
                leaderboardStatsResult.statVisibility === 'manager-internal'
                  ? getManagerDiamondStatCatalog(leaderboardStatsResult.config, 'player')
                  : getPublicDiamondStatCatalog(leaderboardStatsResult.config, 'player')
            }
          ]
        : []
      : configs;
    const rosterStatistics = {
      seasonLabel,
      availableSeasons: seasonLabels,
      unavailableSeasons,
      seasons: seasonLabels.map((label: string) =>
        unavailableSeasonSet.has(label)
          ? { seasonLabel: label, columns: [], rows: [] }
          : {
              seasonLabel: label,
              ...(seasonStatsBySeason[label]?.projection?.hasDiamond
                ? buildCoverageAwareRosterStatisticsTable({
                    players: normalizedPlayers,
                    snapshot: seasonStatsBySeason[label],
                    config: seasonConfigBySeason[label] || null
                  })
                : buildRosterStatisticsTable({
                    config: seasonConfigBySeason[label] || defaultRosterConfig || {},
                    players: normalizedPlayers,
                    seasonStatsByPlayerId: seasonStatsBySeason[label]?.statsByPlayerId || {}
                  }))
            }
      )
    };

    const [trackingItems, trackingStatuses] = await Promise.all([
      linkedPlayerIds.length ? Promise.resolve(getPublicTrackingItems(normalizedTeamId)).catch(() => []) : Promise.resolve([]),
      linkedPlayerIds.length
        ? Promise.resolve(getPlayerTrackingStatuses(normalizedTeamId, linkedPlayerIds)).catch(() => [])
        : Promise.resolve([])
    ]);

    if (recoverySession) requireCurrentTeamSession(recoverySession);
    return {
      leaderboards: buildLeaderboards(
        leaderboardConfigs,
        leaderboardStatsResult.participants,
        leaderboardStatsResult.statsByPlayerId,
        team?.sport,
        { omitMissingValues: leaderboardStatsResult.diamond, teamGames: completedGames.length }
      ).map((leaderboard: TeamDetailLeaderboard) => ({ ...leaderboard, statVisibility: leaderboardStatsResult.statVisibility })),
      rosterStatistics,
      trackingSummaries: buildTrackingSummaries(normalizedPlayers, linkedPlayerIds, trackingItems, trackingStatuses),
      teamAnalytics: buildTeamAnalytics(games, seasonLabel)
    };
  })();
  teamDetailInsightsCache.set(cacheKey, { user, session, request });
  request
    .then((value) => {
      const containsPrivateRequest = value.rosterStatistics.seasons.some(
        (season: TeamDetailRosterStatisticsTable) => season.diamond?.requestedStatVisibility === 'manager-internal'
      );
      const containsIncompletePublicRead =
        value.rosterStatistics.unavailableSeasons.length > 0 ||
        value.rosterStatistics.seasons.some((season: TeamDetailRosterStatisticsTable) =>
          ['partial', 'unavailable'].includes(String(season.diamond?.publicStatsStatus || ''))
        );
      // Signed-in tracking access can change without a new auth session. Deduplicate only concurrent requests.
      if ((user?.uid || containsPrivateRequest || containsIncompletePublicRead) && teamDetailInsightsCache.get(cacheKey)?.request === request) {
        teamDetailInsightsCache.delete(cacheKey);
      }
    })
    .catch(() => undefined);
  request.catch(() => {
    if (teamDetailInsightsCache.get(cacheKey)?.request === request) teamDetailInsightsCache.delete(cacheKey);
  });
  return request;
}

export async function loadTeamDetailSponsors(teamId: string): Promise<TeamDetailSponsorsPayload> {
  const [localSponsors, adSponsors] = await Promise.all([
    Promise.resolve(getLocalAttractionSponsors(teamId)).catch(() => []),
    Promise.resolve(getAdSpaceSponsors(teamId)).catch(() => [])
  ]);

  return {
    sponsors: [...normalizeSponsorList(adSponsors), ...normalizeSponsorList(localSponsors)].slice(0, 4)
  };
}

export async function loadTeamStaffPermissions(teamId: string, user: AuthUser | null): Promise<TeamStaffPermissionsSummary | null> {
  const { team, players: publicPlayers } = await loadTeamDetailBaseSnapshot(teamId);

  if (!team || !hasFullTeamAccess(user, team)) return null;

  const players = await loadPrivilegedTeamPlayers(teamId, user, team, publicPlayers);

  const pendingAdminInvites = await loadPendingAdminInvites(teamId).catch(() => []);
  const confirmedTeamMembers = await loadRelevantTeamMembers({
    team,
    players,
    pendingAdminInvites
  });

  return buildTeamStaffPermissionsSummary({
    teamId,
    team,
    players,
    pendingAdminInvites,
    confirmedTeamMembers
  });
}

export async function loadTeamRosterParentInvites(teamId: string, user: AuthUser | null): Promise<TeamRosterParentInviteSummary[]> {
  const { team, players: publicPlayers } = await loadTeamDetailBaseSnapshot(teamId);

  if (!team || !hasFullTeamAccess(user, team)) return [];

  const players = await loadPrivilegedTeamPlayers(teamId, user, team, publicPlayers);

  const pendingParentInvites = await loadPendingParentInvites(teamId).catch(() => []);
  const confirmedTeamMembers = await loadRelevantTeamMembers({
    team,
    players,
    pendingParentInvites
  });

  return buildRosterParentInviteSummaries({
    teamId,
    players,
    pendingParentInvites,
    confirmedTeamMembers
  });
}

export async function loadTeamTrackingAdmin(teamId: string, user: AuthUser | null): Promise<TeamTrackingAdminItem[]> {
  const { team, players } = await loadTeamDetailBaseSnapshot(teamId);

  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('Only team staff can manage tracking items.');
  }

  const normalizedTeamId = cleanString(teamId);
  const trackingItems = (await loadTeamTrackingItems(normalizedTeamId))
    .map((itemDoc) => normalizeTeamTrackingItem(itemDoc))
    .filter((item): item is ReturnType<typeof normalizeTeamTrackingItem> => Boolean(item.id))
    .sort((a, b) => a.name.localeCompare(b.name));

  const activePlayers = normalizePlayers(players, []);
  const trackingStatusesByItemId = new Map<string, any[]>();

  if (trackingItems.length) {
    await Promise.all(
      trackingItems.map(async (item) => {
        const statuses = (await loadTeamTrackingStatuses(normalizedTeamId, item.id))
          .map((statusDoc) => normalizeTrackingStatus(statusDoc))
          .filter((status) => cleanString((status as any)?.trackingItemId || (status as any)?.itemId) === item.id);
        trackingStatusesByItemId.set(item.id, statuses);
      })
    );
  }

  return trackingItems.map((item) => buildTeamTrackingAdminItem(item, activePlayers, trackingStatusesByItemId.get(item.id) || []));
}

export async function saveTeamTrackingItemForApp(
  teamId: string,
  user: AuthUser | null,
  input: TeamTrackingItemForAppInput,
  options: { itemId?: string } = {}
): Promise<string> {
  const normalizedTeamId = cleanString(teamId);
  const normalizedItemId = cleanString(options.itemId);
  await assertTrackingAdminAccess(normalizedTeamId, user);
  const itemPayload = normalizeTeamTrackingItemDraft(input);
  const actorId = cleanString(user?.uid);

  if (normalizedItemId) {
    await updateDoc(doc(db, `teams/${normalizedTeamId}/trackingItems`, normalizedItemId), {
      ...itemPayload,
      teamId: normalizedTeamId,
      updatedAt: serverTimestamp(),
      updatedBy: actorId || null
    });
  } else {
    const itemRef = doc(collection(db, `teams/${normalizedTeamId}/trackingItems`));
    await setDoc(itemRef, {
      ...itemPayload,
      teamId: normalizedTeamId,
      createdAt: serverTimestamp(),
      createdBy: actorId || null,
      updatedAt: serverTimestamp(),
      updatedBy: actorId || null
    });
    invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
    return itemRef.id;
  }

  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
  return normalizedItemId;
}

export async function archiveTeamTrackingItemForApp(teamId: string, user: AuthUser | null, itemId: string) {
  const normalizedTeamId = cleanString(teamId);
  const normalizedItemId = cleanString(itemId);
  await assertTrackingAdminAccess(normalizedTeamId, user);

  await updateDoc(doc(db, `teams/${normalizedTeamId}/trackingItems`, normalizedItemId), {
    status: 'archived',
    archived: true,
    active: false,
    updatedAt: serverTimestamp(),
    updatedBy: cleanString(user?.uid) || null
  });

  invalidateTeamDetailBaseSnapshotCache(normalizedTeamId);
}

export async function setPlayerTrackingStatusForApp(
  teamId: string,
  user: AuthUser | null,
  itemId: string,
  player: TeamDetailPlayer,
  complete: boolean
) {
  const normalizedTeamId = cleanString(teamId);
  await assertTrackingAdminAccess(normalizedTeamId, user);

  await setTeamTrackingStatus(normalizedTeamId, cleanString(itemId), cleanString(player.id), {
    ...buildTrackingStatusPayload({
      teamId: normalizedTeamId,
      itemId: cleanString(itemId),
      player: {
        id: cleanString(player.id),
        name: player.name,
        number: player.number
      },
      complete,
      actorId: cleanString(user?.uid) || null,
      actorEmail: cleanString(user?.email || (user as any)?.profileEmail) || null
    })
  });
}

export function buildTeamDetailModel({
  teamId,
  team,
  players = [],
  games = [],
  scheduleEvents,
  configs = [],
  leaderboardConfigs,
  leaderboardPlayers,
  user = null,
  linkedPlayerIds = getLinkedPlayerIds(user, teamId, team, players),
  seasonStatsByPlayerId = {},
  trackingItems = [],
  trackingStatuses = [],
  sponsors = [],
  pendingAdminInvites = [],
  confirmedTeamMembers = [],
  includeStaffPermissions = true,
  includeInsights = true
}: {
  teamId: string;
  team: Record<string, any>;
  players?: any[];
  games?: any[];
  scheduleEvents?: ParentScheduleEvent[];
  configs?: any[];
  leaderboardConfigs?: any[];
  leaderboardPlayers?: TeamDetailSeasonStatParticipant[];
  user?: AuthUser | null;
  linkedPlayerIds?: string[];
  seasonStatsByPlayerId?: Record<string, Record<string, number>>;
  trackingItems?: any[];
  trackingStatuses?: any[];
  sponsors?: TeamDetailSponsor[];
  pendingAdminInvites?: any[];
  confirmedTeamMembers?: any[];
  includeStaffPermissions?: boolean;
  includeInsights?: boolean;
}): TeamDetailModel {
  const canManageTeam = hasFullTeamAccess(user, team);
  const canUsePrivateCalendarSync = isEligiblePrivateCalendarSubscriberForApp(user, teamId, team);
  const normalizedPlayers = normalizePlayers(players, linkedPlayerIds, { includeParentContacts: canManageTeam });
  const normalizedInactivePlayers = normalizePlayers(players, linkedPlayerIds, {
    inactiveOnly: true,
    includeParentContacts: canManageTeam
  });
  const normalizedStatTrackerConfigs = buildTeamStatTrackerConfigs(configs, games);
  const normalizedEvents = normalizeEvents(mergeTeamScheduleSources(games, scheduleEvents), normalizedStatTrackerConfigs.byId);
  const seasonLabels = listSeasonLabels(games);
  const currentYearLabel = String(new Date().getFullYear());
  const seasonLabel = seasonLabels.includes(currentYearLabel) ? currentYearLabel : seasonLabels[0] || currentYearLabel;
  const record = calculateSeasonRecord(games, { seasonLabel });
  const completedGames = games.filter(isCompletedGame);
  const standings = buildStandings(team, games);
  const leaderboards = includeInsights
    ? buildLeaderboards(
        leaderboardConfigs === undefined ? configs : leaderboardConfigs,
        leaderboardPlayers || normalizedPlayers,
        seasonStatsByPlayerId,
        team?.sport
      )
    : [];
  const trackingSummaries = includeInsights
    ? buildTrackingSummaries(normalizedPlayers, linkedPlayerIds, trackingItems, trackingStatuses)
    : [];
  const teamAnalytics = buildTeamAnalytics(games, seasonLabel);
  const canManageAdmins = canManageTeamAdmins(user, team);
  const staffPermissions =
    canManageTeam && includeStaffPermissions
      ? buildTeamStaffPermissionsSummary({ teamId, team, players, pendingAdminInvites, confirmedTeamMembers })
      : null;

  return {
    team: {
      id: teamId,
      currentSeasonId: cleanString(team?.currentSeasonId),
      ownerId: cleanString(team?.ownerId),
      name: cleanString(team?.name) || 'Team',
      sport: cleanString(team?.sport) || 'Sport not set',
      photoUrl: getFirstUrl(team?.photoUrl, team?.teamPhotoUrl, team?.logoUrl, team?.imageUrl),
      bannerUrl: getTeamBannerUrl(team?.bannerUrl),
      description: cleanString(team?.description),
      zip: cleanString(team?.zip),
      isPublic: team?.isPublic !== false,
      isExplicitlyPublic: team?.isPublic === true,
      active: team?.active !== false,
      leagueUrl: getFirstUrl(team?.leagueUrl),
      bracketUrl: getFirstUrl(team?.bracketUrl),
      streamUrl: getStreamUrl(team),
      websiteUrl: getPublicHashUrl('team.html', teamId),
      editTeamUrl: getPublicHashUrl('edit-team.html', teamId),
      mediaUrl: getPublicHashUrl('team-media.html', teamId),
      registrationProvider: getRegistrationProviderDetails(team),
      scheduleNotifications: normalizeTeamScheduleNotifications(team?.scheduleNotifications)
    },
    players: normalizedPlayers,
    inactivePlayers: normalizedInactivePlayers,
    linkedPlayers: normalizedPlayers.filter((player) => player.isLinked),
    upcomingEvents: normalizedEvents.upcoming,
    recentResults: normalizedEvents.recent,
    nextEvent: normalizedEvents.upcoming[0] || null,
    record: {
      label: seasonLabel,
      wins: record.wins,
      losses: record.losses,
      ties: record.ties,
      gamesPlayed: record.wins + record.losses + record.ties,
      winPercentage: getWinPercentage(record)
    },
    standings,
    leaderboards,
    trackingSummaries,
    teamAnalytics,
    sponsors: sponsors.slice(0, 4),
    statTrackerConfigs: normalizedStatTrackerConfigs.items,
    canManageTeam,
    canManageAdmins,
    canUsePrivateCalendarSync,
    staffPermissions,
    counts: {
      games: games.filter((game: any) => game?.type !== 'practice').length,
      practices: games.filter((game: any) => game?.type === 'practice').length,
      completedGames: completedGames.length
    }
  };
}

function normalizeExactPrivateCalendarId(value: unknown) {
  if (typeof value !== 'string' || value !== value.trim() || !value || value.length > 128 || value.includes('/')) {
    return '';
  }
  return value;
}

export function isEligiblePrivateCalendarSubscriberForApp(user: AuthUser | null, teamId: string, team: Record<string, any>) {
  // This only keeps guaranteed-denial controls out of the UI. The callable
  // remains authoritative for fresh Auth, profile, and deletion-request state.
  const uid = normalizeExactPrivateCalendarId(user?.uid);
  const normalizedTeamId = normalizeExactPrivateCalendarId(teamId);
  if (!uid || !normalizedTeamId || !team) return false;

  const hasStoredOwnerId = Object.prototype.hasOwnProperty.call(team, 'ownerId');
  const hasEmptyLegacyOwnerId = !hasStoredOwnerId || team.ownerId === '';
  const ownerId = hasEmptyLegacyOwnerId ? '' : normalizeExactPrivateCalendarId(team.ownerId);
  if (!hasEmptyLegacyOwnerId && !ownerId) return false;
  if (ownerId === uid) return true;

  const currentAuthEmail = cleanString(user?.email).toLowerCase();
  const hasVerifiedAuthEmail = Boolean(currentAuthEmail && user?.emailVerified === true);
  const legacyOwnerEmails = [
    ...new Set([team?.ownerEmail, team?.ownerEmailLower].map((value) => cleanString(value).toLowerCase()).filter(Boolean))
  ];
  if (hasEmptyLegacyOwnerId && hasVerifiedAuthEmail && legacyOwnerEmails.length === 1 && legacyOwnerEmails[0] === currentAuthEmail) {
    return true;
  }
  if (hasVerifiedAuthEmail && normalizeAdminEmailList(team?.adminEmails).includes(currentAuthEmail)) {
    return true;
  }
  return Array.isArray(user?.parentTeamIds) && user.parentTeamIds.includes(normalizedTeamId);
}

export function buildRosterParentInviteSummaries({
  teamId,
  players = [],
  pendingParentInvites = [],
  confirmedTeamMembers = []
}: {
  teamId: string;
  players?: any[];
  pendingParentInvites?: any[];
  confirmedTeamMembers?: any[];
}): TeamRosterParentInviteSummary[] {
  const normalizedTeamId = cleanString(teamId);
  const acceptedCounts = new Map<string, number>();
  const acceptedParentKeysByPlayerId = new Map<string, Set<string>>();
  const getAcceptedParentKey = (contact: any) =>
    cleanString(contact?.userId || contact?.uid || contact?.id || contact?.email).toLowerCase();
  (Array.isArray(players) ? players : []).forEach((player) => {
    const playerId = cleanString(player?.id || player?.playerId);
    if (!playerId) return;
    const contacts = collectRosterParentContacts(player, {
      includeImported: false,
      includeFamilyContacts: false
    });
    if (contacts.length > 0) {
      acceptedCounts.set(playerId, contacts.length);
      acceptedParentKeysByPlayerId.set(playerId, new Set(contacts.map(getAcceptedParentKey).filter(Boolean)));
    }
  });

  (Array.isArray(confirmedTeamMembers) ? confirmedTeamMembers : []).forEach((member) => {
    const linkedPlayerIds = getAcceptedParentPlayerIds(member, normalizedTeamId);
    const parentKey = getAcceptedParentKey(member);
    linkedPlayerIds.forEach((playerId) => {
      const parentKeys = acceptedParentKeysByPlayerId.get(playerId) || new Set<string>();
      if (parentKey && parentKeys.has(parentKey)) return;
      acceptedCounts.set(playerId, (acceptedCounts.get(playerId) || 0) + 1);
      if (parentKey) {
        parentKeys.add(parentKey);
        acceptedParentKeysByPlayerId.set(playerId, parentKeys);
      }
    });
  });

  const pendingInvitesByPlayerId = new Map<string, any[]>();
  (Array.isArray(pendingParentInvites) ? pendingParentInvites : []).forEach((invite) => {
    const playerId = cleanString(invite?.playerId);
    if (!playerId) return;
    const current = pendingInvitesByPlayerId.get(playerId) || [];
    current.push(invite);
    pendingInvitesByPlayerId.set(playerId, current);
  });

  return (Array.isArray(players) ? players : [])
    .filter((player) => cleanString(player?.id || player?.playerId))
    .map((player) => {
      const playerId = cleanString(player?.id || player?.playerId);
      const pendingInvites = (pendingInvitesByPlayerId.get(playerId) || [])
        .slice()
        .sort((a, b) => (getExpirationTime(b?.createdAt) || 0) - (getExpirationTime(a?.createdAt) || 0));
      const acceptedParentCount = acceptedCounts.get(playerId) || 0;
      const pendingInviteCount = pendingInvites.length;

      return {
        playerId,
        status: acceptedParentCount > 0 ? 'accepted' : pendingInviteCount > 0 ? 'pending' : 'none',
        acceptedParentCount,
        pendingInviteCount,
        latestPendingCode: cleanString(pendingInvites[0]?.code).toUpperCase()
      };
    });
}

function getAcceptedParentPlayerIds(member: any, teamId: string) {
  const normalizedTeamId = cleanString(teamId);
  if (!normalizedTeamId) return [] as string[];

  const linkedPlayerIds = new Set<string>();
  (Array.isArray(member?.parentOf) ? member.parentOf : []).forEach((link: any) => {
    if (cleanString(link?.teamId) !== normalizedTeamId) return;
    const playerId = cleanString(link?.playerId);
    if (playerId) linkedPlayerIds.add(playerId);
  });

  const parentPlayerKeys = Array.isArray(member?.parentPlayerKeys) ? member.parentPlayerKeys : [];
  parentPlayerKeys.forEach((value: any) => {
    const [keyTeamId, keyPlayerId] = cleanString(value).split('::');
    if (keyTeamId === normalizedTeamId && keyPlayerId) {
      linkedPlayerIds.add(keyPlayerId);
    }
  });

  return [...linkedPlayerIds];
}

function buildTeamStaffPermissionsSummary({
  teamId,
  team,
  players = [],
  pendingAdminInvites = [],
  confirmedTeamMembers = []
}: {
  teamId: string;
  team: Record<string, any>;
  players?: any[];
  pendingAdminInvites?: any[];
  confirmedTeamMembers?: any[];
}): TeamStaffPermissionsSummary {
  return {
    ...buildTeamStaffPermissionsViewModel({ ...team, id: teamId }, pendingAdminInvites),
    scorekeepingMode: cleanString(team?.teamPermissions?.scorekeeping?.mode),
    scorekeeperGrantTargets: buildPermissionGrantTargets(team, players, 'scorekeeping', confirmedTeamMembers, teamId),
    teamMediaManagerGrantTargets: buildPermissionGrantTargets(team, players, 'teamMediaManagement', confirmedTeamMembers, teamId),
    videographerGrantTargets: buildPermissionGrantTargets(team, players, 'videography', confirmedTeamMembers, teamId)
  };
}

function normalizeTeamScheduleNotifications(settings: any): TeamScheduleNotificationSettings {
  const normalized = normalizeScheduleNotificationSettings(settings || {});
  const reminderHours = normalized.reminderHours as 24 | 48 | 72;
  return {
    enabled: normalized.enabled,
    reminderHours,
    delivery: 'team_chat',
    hasExplicitReminderHours:
      Object.prototype.hasOwnProperty.call(settings || {}, 'reminderHours') &&
      [24, 48, 72].includes(Number.parseInt(settings?.reminderHours, 10)),
    summary: describeScheduleReminderWindow(settings || {})
  };
}

async function assertTrackingAdminAccess(teamId: string, user: AuthUser | null) {
  const { team } = await loadTeamDetailBaseSnapshot(teamId);
  if (!team || !hasFullTeamAccess(user, team)) {
    throw new Error('Only team staff can manage tracking items.');
  }
  return team;
}

function normalizeTeamTrackingItemDraft(input: TeamTrackingItemForAppInput) {
  const name = cleanString(input?.name);
  const description = cleanString(input?.description);
  const visibility = input?.visibility === 'public' ? 'public' : 'private';
  const status = input?.status === 'archived' ? 'archived' : 'active';

  if (!name) {
    throw new Error('Tracking item name is required.');
  }

  return {
    name,
    description,
    visibility,
    status,
    active: status === 'active',
    archived: status === 'archived'
  };
}

function normalizeTeamTrackingItem(item: any): Omit<TeamTrackingAdminItem, 'playerStatuses' | 'completionSummary'> {
  const status: 'active' | 'archived' =
    item?.status === 'archived' || item?.archived === true || item?.active === false ? 'archived' : 'active';
  return {
    id: cleanString(item?.id),
    name: cleanString(item?.name || item?.title || item?.label),
    description: cleanString(item?.description || item?.note),
    visibility: item?.visibility === 'public' ? ('public' as const) : ('private' as const),
    status,
    active: status === 'active',
    archived: status === 'archived'
  };
}

function buildTeamTrackingAdminItem(
  item: ReturnType<typeof normalizeTeamTrackingItem>,
  players: TeamDetailPlayer[],
  statuses: any[] = []
): TeamTrackingAdminItem {
  const statusByPlayerId = new Map<string, any>();
  (Array.isArray(statuses) ? statuses : []).forEach((status) => {
    const playerId = cleanString(status?.playerId || status?.id);
    if (playerId) statusByPlayerId.set(playerId, status);
  });

  const playerStatuses = players.map((player) => {
    const status = statusByPlayerId.get(player.id) || {};
    return {
      playerId: player.id,
      playerName: player.name,
      playerNumber: player.number,
      photoUrl: player.photoUrl,
      complete: status.complete === true || status.isComplete === true || cleanString(status.status).toLowerCase() === 'complete'
    };
  });

  return {
    ...item,
    playerStatuses,
    completionSummary: summarizeTrackingStatus(playerStatuses.map((playerStatus) => ({ complete: playerStatus.complete })))
  };
}

function normalizePlayers(
  players: any[],
  linkedPlayerIds: string[],
  options: { inactiveOnly?: boolean; includeParentContacts?: boolean } = {}
): TeamDetailPlayer[] {
  const linked = new Set(linkedPlayerIds);
  const inactiveOnly = options.inactiveOnly === true;
  return (Array.isArray(players) ? players : [])
    .filter((player) => (inactiveOnly ? player?.active === false : player?.active !== false))
    .map((player) => normalizePlayer(player, linked, options.includeParentContacts === true))
    .filter((player) => player.id)
    .sort((a, b) => sortByNumberThenName(a, b));
}

function normalizePlayer(player: any, linked: Set<string>, includeParentContacts = false): TeamDetailPlayer {
  const id = cleanString(player?.id || player?.playerId);
  const normalizedPlayer: TeamDetailPlayer = {
    id,
    name: cleanString(player?.name || player?.playerName) || 'Player',
    number: cleanString(player?.number),
    photoUrl: getFirstUrl(player?.photoUrl, player?.imageUrl, player?.headshotUrl),
    photoPath: cleanString(player?.photoPath) || null,
    position: cleanString(
      player?.position || player?.primaryPosition || player?.profile?.customFields?.position || player?.customFields?.position
    ),
    ...(includeParentContacts ? { ageClassification: deriveAgeClassification(player) || undefined } : {}),
    isLinked: linked.has(id),
    active: player?.active !== false
  };
  if (includeParentContacts) {
    normalizedPlayer.parentContacts = collectRosterParentContacts(player, {
      includeImported: true,
      includeFamilyContacts: true
    }) as TeamRosterParentContact[];
  }
  return normalizedPlayer;
}

export function deriveAgeClassification(player: any = {}): string {
  const publicSources = [
    player,
    player?.rosterFieldValues,
    player?.customFields,
    player?.profile?.rosterFields,
    player?.profile?.customFields
  ];
  const privateFields =
    player?.privateProfileRosterFields && typeof player.privateProfileRosterFields === 'object' ? player.privateProfileRosterFields : {};
  const readValue = (keys: string[], allowFullDate = false) => {
    for (const source of [...publicSources, privateFields]) {
      if (!source || typeof source !== 'object') continue;
      for (const key of keys) {
        const value = cleanString(source[key]);
        if (value && (allowFullDate || !/^\d{4}-\d{2}-\d{2}$/.test(value))) return value;
      }
    }
    return '';
  };
  const ageGroup = readValue(['ageClassification', 'ageGroup', 'ageClass', 'ageLevel']);
  if (ageGroup) return ageGroup;
  const birthYear = readValue(['birthYear', 'yearOfBirth']);
  if (/^\d{4}$/.test(birthYear)) return `Birth year ${birthYear}`;
  const grade = readValue(['grade']);
  if (grade) return /^grade\b/i.test(grade) ? grade : `Grade ${grade}`;
  const birthDate = readValue(['birthDate'], true);
  const derivedBirthYear = birthDate.match(/^(\d{4})-\d{2}-\d{2}/)?.[1] || birthDate.match(/^(\d{4})\//)?.[1] || '';
  return derivedBirthYear ? `Birth year ${derivedBirthYear}` : '';
}

function buildPermissionGrantTargets(
  team: Record<string, any>,
  players: any[],
  permissionKey: string,
  confirmedTeamMembers: any[] = [],
  teamId = ''
): TeamScorekeeperGrantTarget[] {
  const selectedPermissionIds = getSelectedPermissionIds(team, permissionKey);
  const targetsByUserId = new Map<string, Omit<TeamScorekeeperGrantTarget, 'isGranted'>>();

  const addTarget = (userId: any, player: any, source: Record<string, any> = {}) => {
    const normalizedUserId = cleanString(userId);
    if (!normalizedUserId) return;
    const playerName = cleanString(player?.name || player?.playerName);
    const sourceName = cleanString(source.name || source.displayName || source.fullName || source.email);
    const sourceEmail = cleanString(source.email).toLowerCase();
    const existing = targetsByUserId.get(normalizedUserId) || {
      userId: normalizedUserId,
      name: sourceName || playerName || 'Team member',
      email: sourceEmail,
      playerNames: []
    };
    if (playerName && !existing.playerNames.includes(playerName)) existing.playerNames.push(playerName);
    if (sourceName && (!existing.name || existing.name === playerName || existing.name === 'Team member')) existing.name = sourceName;
    if (!existing.email && sourceEmail) existing.email = sourceEmail;
    targetsByUserId.set(normalizedUserId, existing);
  };

  const activePlayers = (Array.isArray(players) ? players : []).filter((player) => player?.active !== false);
  const playersById = new Map(activePlayers.map((player) => [cleanString(player?.id || player?.playerId), player]));

  activePlayers.forEach((player) => {
    getPlayerLinkedUserIds(player).forEach((userId) => addTarget(userId, player));
    (Array.isArray(player?.parents) ? player.parents : []).forEach((parent: any) => {
      addTarget(parent?.userId || parent?.uid || parent?.authUid || parent?.accountUserId || parent?.memberUserId, player, parent);
    });
  });

  (Array.isArray(confirmedTeamMembers) ? confirmedTeamMembers : []).forEach((member) => {
    getAcceptedParentPlayerIds(member, teamId).forEach((playerId) => {
      const player = playersById.get(playerId);
      if (player) addTarget(member?.id || member?.uid, player, member);
    });
  });

  return Array.from(targetsByUserId.values())
    .map((target) => ({ ...target, isGranted: selectedPermissionIds.has(target.userId) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function getPlayerLinkedUserIds(player: any) {
  const ids = new Set<string>();
  [player?.userId, player?.authUid, player?.accountUserId, player?.memberUserId]
    .map(cleanString)
    .filter(Boolean)
    .forEach((id) => ids.add(id));
  (Array.isArray(player?.parents) ? player.parents : []).forEach((parent: any) => {
    [parent?.userId, parent?.uid, parent?.authUid, parent?.accountUserId, parent?.memberUserId]
      .map(cleanString)
      .filter(Boolean)
      .forEach((id) => ids.add(id));
  });
  return Array.from(ids);
}

function getSelectedPermissionIds(team: Record<string, any>, kind: string) {
  const permission = team?.teamPermissions?.[kind] || {};
  if (permission.mode !== 'selected') return new Set<string>();
  return new Set((Array.isArray(permission.memberIds) ? permission.memberIds : []).map(cleanString).filter(Boolean));
}

function buildTeamStatTrackerConfigs(configs: any[], games: any[]) {
  const byId = new Map<string, TeamDetailStatTrackerConfig>();

  const items = (Array.isArray(configs) ? configs : [])
    .map((config) => normalizeTeamStatTrackerConfig(config))
    .filter((config) => config.id)
    .sort((a, b) => a.name.localeCompare(b.name));

  items.forEach((config) => {
    byId.set(config.id, config);
  });

  (Array.isArray(games) ? games : []).forEach((game) => {
    const configId = cleanString(game?.statTrackerConfigId);
    if (!configId || !isUpcomingAssignedGame(game)) return;
    const config = byId.get(configId);
    if (!config) return;
    config.assignedUpcomingGames.push({
      gameId: cleanString(game?.id || game?.gameId),
      title: cleanString(game?.title) || `vs. ${cleanString(game?.opponent) || 'TBD'}`,
      date: toDate(game?.date)
    });
  });

  items.forEach((config) => {
    config.assignedUpcomingGames.sort((a, b) => a.date.getTime() - b.date.getTime());
  });

  return { items, byId };
}

function normalizeTeamStatTrackerConfig(config: any): TeamDetailStatTrackerConfig {
  const invalidSource = config?.invalidSource === true || !validatePlayerStatConfig(config);
  const rawColumns = extractStatColumnNames(config?.columns);
  const normalized = normalizeStatTrackerConfig({
    ...config,
    columns: rawColumns,
    statDefinitions: invalidSource ? [] : config.statDefinitions ?? []
  });
  const columnNames = dedupeStrings(
    normalized.columns.length
      ? normalized.columns
      : (normalized.statDefinitions || [])
          .filter((definition: any) => !definition?.formula)
          .map((definition: any) => cleanString(definition?.acronym || definition?.label || definition?.id))
  );
  const baseType = cleanString(config?.baseType) || 'Custom';

  return {
    ...(invalidSource && { invalidSource }),
    id: cleanString(config?.id || config?.configId),
    name: cleanString(config?.name) || `${baseType} config`,
    baseType,
    isBasketball: baseType.toLowerCase() === 'basketball',
    columnCount: columnNames.length,
    columnNames,
    columns: normalized.columns || [],
    statDefinitions: Array.isArray(normalized.statDefinitions)
      ? normalized.statDefinitions.map((definition: Record<string, unknown>) => ({ ...definition }))
      : [],
    assignedUpcomingGames: []
  };
}

function extractStatColumnNames(columns: any) {
  return dedupeStrings(
    (Array.isArray(columns) ? columns : []).map((column) => {
      if (typeof column === 'string') return cleanString(column);
      if (column && typeof column === 'object') {
        return cleanString(column.acronym || column.key || column.id || column.label || column.name);
      }
      return '';
    })
  );
}

function dedupeStrings(values: string[]) {
  return Array.from(new Set((Array.isArray(values) ? values : []).map((value) => cleanString(value)).filter(Boolean)));
}

function isUpcomingAssignedGame(game: any) {
  if (!game || game?.type === 'practice') return false;
  if (isHistoricalGameStatus(game)) return false;
  return isInUpcomingWindow(game?.date);
}

function isHistoricalGameStatus(game: any) {
  const status = cleanString(game?.status).toLowerCase();
  const liveStatus = cleanString(game?.liveStatus).toLowerCase();
  return status === 'completed' || status === 'final' || status === 'cancelled' || liveStatus === 'completed';
}

function normalizeEvents(games: any[], configById: Map<string, TeamDetailStatTrackerConfig> = new Map()) {
  const events = (Array.isArray(games) ? games : [])
    .map((game) => {
      const date = toDate(game?.date);
      const type = game?.type === 'practice' ? 'practice' : 'game';
      const statTrackerConfigId = cleanString(game?.statTrackerConfigId);
      const matchedConfig = statTrackerConfigId ? configById.get(statTrackerConfigId) : null;
      return {
        id: cleanString(game?.id || game?.gameId),
        type,
        title: type === 'practice'
          ? normalizePracticeTitle(game?.title, date)
          : cleanString(game?.title) || `vs. ${cleanString(game?.opponent) || 'TBD'}`,
        date,
        location: cleanString(game?.location) || 'TBD',
        locationDetail: cleanString(game?.locationDetail) || null,
        opponent: cleanString(game?.opponent) || 'TBD',
        status: cleanString(game?.status || game?.liveStatus),
        liveStatus: cleanString(game?.liveStatus),
        visibility: cleanString(game?.visibility),
        isPrivate: game?.isPrivate === true || game?.private === true,
        isPublic: game?.isPublic === true || game?.public === true,
        shareable: game?.shareable === true || game?.isShareable === true,
        publicCalendar: game?.publicCalendar === true,
        homeScore: type === 'game' ? toNullableNumber(game?.homeScore) : null,
        awayScore: type === 'game' ? toNullableNumber(game?.awayScore) : null,
        isCancelled: game?.isCancelled === true || cleanString(game?.status).toLowerCase() === 'cancelled',
        isDbGame: game?.isDbGame !== false,
        sourceLabel: cleanString(game?.sourceLabel) || null,
        statTrackerConfigId,
        statTrackerConfigLabel: statTrackerConfigId
          ? matchedConfig?.name || `Missing config (${statTrackerConfigId})`
          : 'No config assigned',
        statTrackerConfigBaseType: matchedConfig?.baseType || '',
        statTrackerConfigExists: Boolean(matchedConfig),
        statTrackerConfigIsBasketball: matchedConfig?.isBasketball === true
      } as TeamDetailEvent;
    })
    .filter((event) => event.id && event.date);

  return {
    upcoming: events
      .filter((event) => !event.isCancelled && event.status.toLowerCase() !== 'completed' && isInUpcomingWindow(event.date))
      .sort((a, b) => a.date.getTime() - b.date.getTime()),
    recent: events
      .filter(
        (event) =>
          event.type === 'game' && (event.status.toLowerCase() === 'completed' ||
            (event.homeScore !== null && event.awayScore !== null && event.date.getTime() < Date.now()))
      )
      .sort((a, b) => b.date.getTime() - a.date.getTime())
  };
}

function mergeTeamScheduleSources(games: any[], scheduleEvents?: ParentScheduleEvent[]) {
  if (!scheduleEvents) return games;

  const dbGames = Array.isArray(games) ? games : [];
  const dbGamesById = new Map(
    dbGames.map((game) => [cleanString(game?.id || game?.gameId), game] as const).filter(([gameId]) => Boolean(gameId))
  );
  const dbGameIdsByLength = Array.from(dbGamesById.keys()).sort((a, b) => b.length - a.length);
  const consumedDbGameIds = new Set<string>();

  const mergedScheduleEvents = scheduleEvents.map((event) => {
    if (event?.isDbGame === false) return event;

    const eventId = cleanString(event?.id);
    const sourceGameId = dbGamesById.has(eventId) ? eventId : dbGameIdsByLength.find((gameId) => eventId.startsWith(`${gameId}__`));
    const sourceGame = sourceGameId ? dbGamesById.get(sourceGameId) : null;

    if (!sourceGameId || !sourceGame) return event;

    consumedDbGameIds.add(sourceGameId);
    const definedEventFields = Object.fromEntries(Object.entries(event).filter(([, value]) => value !== null && value !== undefined));
    return {
      ...sourceGame,
      ...definedEventFields
    };
  });

  return [
    ...mergedScheduleEvents,
    ...dbGames.filter((game) => {
      const gameId = cleanString(game?.id || game?.gameId);
      return !gameId || !consumedDbGameIds.has(gameId);
    })
  ];
}

function isInUpcomingWindow(value: any) {
  return toDate(value).getTime() >= Date.now() - 3 * 60 * 60 * 1000;
}

function buildStandings(team: Record<string, any>, games: any[]) {
  const standingsConfig = team?.standingsConfig || {};
  const teamName = cleanString(team?.name);
  if (!standingsConfig.enabled || !teamName) {
    return { enabled: false, label: team?.leagueUrl ? 'League page configured' : 'No standings configured', rows: [], currentRow: null };
  }

  const leagueGames = (Array.isArray(games) ? games : [])
    .filter((game) => game?.type !== 'practice')
    .map((game) => {
      const opponent = cleanString(game?.opponent);
      const isHome = game?.isHome !== false;
      return {
        homeTeam: isHome ? teamName : opponent,
        awayTeam: isHome ? opponent : teamName,
        homeScore: isHome ? game?.homeScore : game?.awayScore,
        awayScore: isHome ? game?.awayScore : game?.homeScore,
        status: game?.status
      };
    });

  const rows = computeNativeStandings(leagueGames, standingsConfig);
  return {
    enabled: true,
    label: standingsConfig.rankingMode === 'win_pct' ? 'Win percentage' : 'Points table',
    rows,
    currentRow: rows.find((row: any) => row.team === teamName) || rows[0] || null
  };
}

function buildLeaderboards(
  configs: any[],
  players: Array<Pick<TeamDetailPlayer, 'id' | 'name' | 'number' | 'photoUrl'> & { canOpenProfile?: boolean }>,
  seasonStatsByPlayerId: Record<string, Record<string, number>>,
  sport: string,
  options: { omitMissingValues?: boolean; teamGames?: number } = {}
) {
  const analyticsConfig = selectAnalyticsConfig(configs, sport);
  if (!analyticsConfig) return [];
  const normalizedPlayers = players.map((player) => ({ id: player.id, name: player.name, number: player.number }));
  const topStats = options.omitMissingValues
    ? (analyticsConfig.statDefinitions || [])
        .filter((definition: any) => definition?.topStat === true && definition?.scope !== 'team' && definition?.visibility !== 'private')
        .flatMap((definition: any) => {
          const statId = cleanString(definition?.id).toLowerCase();
          const qualification = getDiamondLeaderboardQualification(definition, options.teamGames);
          const eligiblePlayers = normalizedPlayers.filter((player) => {
            const stats = seasonStatsByPlayerId?.[player.id] || {};
            return statId && Object.prototype.hasOwnProperty.call(stats, statId) && qualification.qualifies(stats);
          });
          if (!eligiblePlayers.length) return [];
          return (
            buildPlayerLeaderboardSnapshot({
              config: { ...analyticsConfig, statDefinitions: [definition] },
              players: eligiblePlayers,
              seasonStatsByPlayerId
            }).topStats || []
          ).map((stat: any) => ({ ...stat, qualificationLabel: qualification.label }));
        })
    : buildPlayerLeaderboardSnapshot({
        config: analyticsConfig,
        players: normalizedPlayers,
        seasonStatsByPlayerId
      }).topStats || [];
  const photosByPlayerId = new Map(players.map((player) => [player.id, player.photoUrl]));
  const profileAccessByPlayerId = new Map(players.map((player) => [player.id, player.canOpenProfile !== false]));
  return topStats.slice(0, 4).map((stat: any) => ({
    id: stat.id,
    label: stat.label,
    leaders: (stat.leaders || []).slice(0, 3).map((leader: any) => ({
      playerId: leader.playerId,
      playerName: leader.playerName,
      playerNumber: leader.playerNumber || '',
      photoUrl: photosByPlayerId.get(leader.playerId) || null,
      canOpenProfile: profileAccessByPlayerId.get(leader.playerId) === true,
      rank: leader.rank,
      formattedValue: leader.formattedValue
    })),
    qualificationLabel: stat.qualificationLabel || null
  }));
}

export function getDiamondLeaderboardQualification(definition: any, teamGames = 0) {
  const statId = cleanString(definition?.id).toLowerCase();
  if (!definition?.formula) return { label: null, qualifies: () => true };
  const positive = (stats: Record<string, number>, key: string) => Number(stats?.[key]) > 0;
  if (['avg', 'obp', 'slg', 'ops', 'bb_rate', 'strikeout_rate'].includes(statId)) {
    const minimum = Math.ceil(Math.max(0, Number(teamGames) || 0) * 2.1);
    return {
      label: `${minimum} PA minimum (2.1/team game)`,
      qualifies: (stats: Record<string, number>) => {
        if (!(minimum > 0 && Number(stats?.pa) >= minimum)) return false;
        if (statId === 'avg' || statId === 'slg') return Number(stats?.ab) > 0;
        if (statId === 'obp' || statId === 'ops') {
          return (
            Number(stats?.ab || 0) + Number(stats?.bb || 0) + Number(stats?.ibb || 0) + Number(stats?.hbp || 0) + Number(stats?.sf || 0) > 0
          );
        }
        return Number(stats?.pa) > 0;
      }
    };
  }
  const denominatorByStat: Record<string, string> = {
    stolen_base_rate: 'steal attempts',
    era: 'pitching outs',
    whip: 'pitching outs',
    strikeout_walk_ratio: 'walks',
    strike_rate: 'pitches',
    first_pitch_strike_rate: 'batters faced',
    fpct: 'fielding chances'
  };
  const denominator = denominatorByStat[statId];
  if (!denominator) return { label: 'Complete denominator required', qualifies: () => false };
  return {
    label: `At least 1 ${denominator}`,
    qualifies: (stats: Record<string, number>) => {
      if (statId === 'stolen_base_rate') return Number(stats?.sb || 0) + Number(stats?.cs || 0) > 0;
      if (statId === 'era' || statId === 'whip') return positive(stats, 'ip_outs');
      if (statId === 'strikeout_walk_ratio') return Number(stats?.p_bb || 0) + Number(stats?.p_ibb || 0) > 0;
      if (statId === 'strike_rate') return positive(stats, 'pitches');
      if (statId === 'first_pitch_strike_rate') return positive(stats, 'bf');
      return Number(stats?.po || 0) + Number(stats?.a || 0) + Number(stats?.e || 0) > 0;
    }
  };
}

function buildTrackingSummaries(
  players: TeamDetailPlayer[],
  linkedPlayerIds: string[],
  items: any[],
  statuses: any[]
): TeamDetailTrackingSummary[] {
  if (!linkedPlayerIds.length) return [];
  const playersById = new Map(players.map((player) => [player.id, player]));
  return getVisiblePlayerTrackingSummary({ items, statuses, playerIds: linkedPlayerIds })
    .filter((summary: any) => Array.isArray(summary.items) && summary.items.length > 0)
    .map((summary: any) => {
      const player = playersById.get(summary.playerId);
      return {
        playerId: summary.playerId,
        playerName: player?.name || 'Player',
        photoUrl: player?.photoUrl || null,
        items: summary.items.map((item: any) => ({
          id: item.id,
          title: item.title,
          description: item.description || '',
          isComplete: item.isComplete === true
        }))
      };
    });
}

function getLinkedPlayerIds(
  user: (AuthUser & { playerOf?: Record<string, unknown>[]; playerKeys?: string[] }) | null,
  teamId: string,
  team: TeamVisibilityRecord,
  players: Record<string, unknown>[]
) {
  if (!user?.uid || !isTeamActive(team)) return [];
  const ids = new Set<string>();
  const normalizedTeamId = cleanString(teamId);
  const addLink = (link: Record<string, unknown>) => {
    const linkedTeamId = cleanString(link?.teamId || link?.teamID || link?.team_id || link?.team);
    const playerId = cleanString(link?.playerId || link?.playerID || link?.player_id || link?.childId || link?.childID || link?.child_id);
    if (linkedTeamId === normalizedTeamId && playerId) {
      ids.add(playerId);
    }
  };
  if (Array.isArray(user.parentOf)) user.parentOf.forEach(addLink);
  if (Array.isArray(user.playerOf)) user.playerOf.forEach(addLink);
  for (const keys of [user.parentPlayerKeys, user.playerKeys]) {
    if (!Array.isArray(keys)) continue;
    for (const key of keys) {
      const parsed = parseParentPlayerKey(key);
      if (parsed?.teamId === normalizedTeamId) ids.add(parsed.playerId);
    }
  }
  // Tracking reads happen before the UI filters the roster. Restrict the read itself.
  const active = new Set<string>();
  for (const player of players) {
    if (!isActiveParentPlayer(player)) continue;
    const id = cleanString(player.id || player.playerId);
    if (!id) continue;
    active.add(id);
    if (cleanString(player.userId || player.authUid || player.accountUserId) === user.uid) ids.add(id);
  }
  return [...ids].filter((id) => active.has(id));
}

function isRosterPermissionDenied(error: unknown) {
  const { code, status } = (error ?? {}) as { code?: string; status?: number };
  return code === 'permission-denied' || code === 'firestore/permission-denied' || status === 403;
}

async function loadLinkedTeamPlayers(
  teamId: string,
  user: AuthUser,
  profile: Record<string, unknown>,
  profileKeys: ReadonlySet<string>,
  snapshotKeys: ReadonlySet<string>,
  requireCurrent = false
) {
  const canonicalKeys = getParentScopeLinkKeys({ parentPlayerKeys: profile.parentPlayerKeys });
  const players = await Promise.all([...new Set([...profileKeys, ...snapshotKeys])].map(async (key) => {
    const link = parseParentPlayerKey(key);
    if (link?.teamId !== teamId) return null;
    const { playerId } = link;
    const onDenied = (error: unknown) => {
      if (!canonicalKeys.has(key) && isRosterPermissionDenied(error)) return null;
      throw error;
    };
    const player = await readWithNativeFallback(
      `linked player ${teamId}/${playerId}`,
      () => readParentPlayer(teamId, playerId).catch(onDenied),
      async () => {
        const doc = await nativeGetDocument(`teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(playerId)}`);
        if (doc && doc.id !== playerId) throw new Error('Unexpected linked player document.');
        return doc;
      }
    ).catch(onDenied);
    if (requireCurrent && !player && canonicalKeys.has(key)) throw new Error('Linked roster read is incomplete.');
    if (!isActiveParentPlayer(player) || (!profileKeys.has(key) && !playerListsParent(player, user.uid))) return null;
    return { ...player, id: playerId };
  }));
  return players.filter((player) => player !== null);
}

/** Fresh, viewer-scoped roster count for the chooser; no private hydration or detail cache. */
export async function loadTeamRosterCount(teamId: string, user: AuthUser): Promise<number | null> {
  const { team, players, accessUser, linkedPlayersOnly } = await withTimeout(
    loadTeamDetailRoster(teamId, user, undefined, true), 'Team card roster', 15000
  );
  if (!team || !isTeamActive(team)) return null;
  const linkedIds = getLinkedPlayerIds(accessUser, teamId, team, players);
  // A denied collection read with no verified linked players is not an empty roster.
  if (linkedPlayersOnly && !linkedIds.length) return null;
  return normalizePlayers(players, linkedIds).length;
}

async function loadTeamDetailRoster(
  teamId: string, user: AuthUser | null | undefined, cached?: TeamDetailBaseSnapshot, requireCurrent = false, refreshTeam = false
): Promise<{ team: any; players: any[]; accessUser: AuthUser | null; linkedPlayersOnly: boolean; recoverySession?: WebAuthSession }> {
  const readRoster = async (reuse?: TeamDetailBaseSnapshot, verifyParentAccess = false) => {
    const [team, players] = await Promise.all([
      (!refreshTeam && reuse?.team) || loadTeamDocument(teamId, verifyParentAccess),
      reuse?.players || loadTeamPlayers(teamId, verifyParentAccess)
    ]);
    return { team, players };
  };
  if (!user?.uid) return { ...(await readRoster(cached)), accessUser: null, linkedPlayersOnly: false };

  const session = !isNativeRuntime() && firebaseAuth.currentUser?.uid === user.uid ? firebaseAuth.currentUser : undefined;
  return withParentAccessRetry(async () => {
    if (session) requireCurrentTeamSession(session);
    const profileRead: Promise<Record<string, unknown>> = loadProfileDocument(user.uid, { verifyParentAccess: true });
    const snapshotKeys = getParentScopeLinkKeys(user);
    const forTeam = (key: string) => key.startsWith(`${teamId}::`);
    // A previously linked parent needs fresh records even on a cold load.
    // For other users check the profile for a link created since sign-in.
    const needsParentRoster = (value: AuthUser | Record<string, unknown>) =>
      (Array.isArray(value.parentTeamIds) && value.parentTeamIds.includes(teamId)) || [...getParentScopeLinkKeys(value)].some(forTeam);
    const verify = needsParentRoster(user) || needsParentRoster(await profileRead);
    const refresh = cached && verify;
    const reuse = refresh ? undefined : cached;
    const profile = await profileRead;
    const profileKeys = getParentScopeLinkKeys(profile);
    const [teamResult, rosterResult] = await Promise.allSettled([
      (!refreshTeam && reuse?.team) || loadTeamDocument(teamId, requireCurrent || verify),
      reuse?.players || loadTeamPlayers(teamId, requireCurrent || verify)
    ]);
    if (session) requireCurrentTeamSession(session);
    if (teamResult.status === 'rejected') throw teamResult.reason;
    const team = refreshTeam && isNativeRuntime()
      ? await refreshNativeTeamProjection(teamId, teamResult.value)
      : teamResult.value;

    let players: any[];
    const linkedPlayersOnly = rosterResult.status === 'rejected';
    if (rosterResult.status === 'fulfilled') {
      players = rosterResult.value;
    } else {
      const error = rosterResult.reason;
      if (!isRosterPermissionDenied(error)) throw error;
      if (session && !team) {
        const recovered = await recoverDeniedManagedRoster(teamId, user, session);
        if (recovered) {
          return {
            team: recovered.team,
            players: recovered.players,
            accessUser: mergeParentAccessUser(recovered.manager, recovered.profile),
            linkedPlayersOnly: false,
            recoverySession: session
          };
        }
      }
      if (!verify || !team || hasFullTeamAccess(user, team)) throw error;
      // Player rules can allow exact reads even though the collection read is denied.
      players = isTeamActive(team) ? await loadLinkedTeamPlayers(teamId, user, profile, profileKeys, snapshotKeys, requireCurrent) : [];
    }
    if (session) requireCurrentTeamSession(session);
    if (refresh) privilegedTeamPlayersCache.delete(`${teamId}::${user.uid}`);

    const validatedSnapshotLinkKeys = new Set<string>();
    if (team && isTeamActive(team)) {
      for (const player of players) {
        const key = `${teamId}::${cleanString(player?.id || player?.playerId)}`;
        if (snapshotKeys.has(key) && !profileKeys.has(key) && playerListsParent(player, user.uid)) validatedSnapshotLinkKeys.add(key);
      }
    }
    const merged = mergeParentAccessUser(user, profile, { validatedSnapshotLinkKeys });
    // The private calendar callable checks explicit team IDs even for a reciprocal player link.
    const parentTeamIds = Array.isArray(profile.parentTeamIds) ? profile.parentTeamIds : [];
    return { team, players, accessUser: merged && { ...merged, parentTeamIds }, linkedPlayersOnly };
  });
}

function normalizeSponsorList(sponsors: any[]): TeamDetailSponsor[] {
  return (Array.isArray(sponsors) ? sponsors : [])
    .map((sponsor) => ({
      id: cleanString(sponsor?.id || sponsor?.name),
      name: cleanString(sponsor?.name) || 'Sponsor',
      description: cleanString(sponsor?.description),
      imageUrl: getFirstUrl(sponsor?.imageUrl, sponsor?.photoUrl),
      websiteUrl: getFirstUrl(sponsor?.websiteUrl, sponsor?.url)
    }))
    .filter((sponsor) => sponsor.id || sponsor.name);
}

function getRegistrationProviderDetails(team: Record<string, any>) {
  const source = team?.registrationSource || team?.registrationProvider || {};
  const lastSyncStatus = cleanString(source.lastSyncStatus || source.syncStatus);
  const lastSyncTime = formatRegistrationProviderSyncTime(source.lastSyncedAt || source.lastSyncAt || source.syncedAt || source.updatedAt);
  const appTeamId = cleanString(team?.id || team?.teamId);
  const externalTeamId = cleanString(
    source.externalTeamId || source.externalTeamID || source.providerTeamId || source.providerTeamID || source.sourceTeamId
  );
  const sourceTeamId = cleanString(source.teamId);
  const providerTeamId = sourceTeamId && sourceTeamId !== appTeamId && sourceTeamId !== externalTeamId ? sourceTeamId : '';
  const rows = [
    { label: 'Provider', value: cleanString(source.provider || source.providerName) },
    { label: 'External team ID', value: externalTeamId, copyable: true },
    { label: 'Provider team ID', value: providerTeamId, copyable: true },
    { label: 'Last sync', value: formatRegistrationProviderSyncDetail(lastSyncStatus, lastSyncTime) }
  ].filter((row) => row.value);
  return rows;
}

function formatRegistrationProviderSyncDetail(status: string, time: string) {
  const friendlyStatus = humanizeRegistrationProviderStatus(status);
  if (friendlyStatus && time) return `${friendlyStatus} - ${time}`;
  return friendlyStatus || time;
}

function humanizeRegistrationProviderStatus(status: string) {
  const value = cleanString(status);
  if (!value) return '';
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatRegistrationProviderSyncTime(value: any) {
  const date = toNullableDate(value);
  if (!date) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function getStreamUrl(team: Record<string, any>) {
  if (team?.twitchChannel) return `https://twitch.tv/${encodeURIComponent(cleanString(team.twitchChannel))}`;
  const embedUrl = cleanString(team?.streamEmbedUrl || team?.youtubeEmbedUrl);
  if (!embedUrl) return getFirstUrl(team?.streamUrl, team?.livestreamUrl);
  const channelMatch = embedUrl.match(/channel=(UC[a-zA-Z0-9_-]{22})/);
  const videoMatch = embedUrl.match(/\/embed\/([a-zA-Z0-9_-]{11})/);
  if (channelMatch) return `https://www.youtube.com/channel/${channelMatch[1]}`;
  if (videoMatch) return `https://www.youtube.com/watch?v=${videoMatch[1]}`;
  return getFirstUrl(embedUrl);
}

export function buildTeamAnalytics(games: any[] = [], preferredSeasonLabel = ''): TeamDetailAnalytics {
  const completedGames = (Array.isArray(games) ? games : [])
    .filter(isCompletedGame)
    .map((game, index): TeamDetailAnalyticsGame => {
      const scorePair = getTeamScorePair(game);
      const pointsFor = toNullableNumber(scorePair.teamScore) || 0;
      const pointsAgainst = toNullableNumber(scorePair.opponentScore) || 0;
      const date = toDate(game?.date);
      const opponent = cleanString(game?.opponent || game?.awayTeam || game?.title).replace(/^vs\.?\s*/i, '') || 'Opponent';
      return {
        id: cleanString(game?.id || game?.gameId) || `game-${index + 1}`,
        date,
        dateLabel: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        seasonLabel: getAnalyticsSeasonLabel(game, date),
        opponent,
        pointsFor,
        pointsAgainst,
        differential: pointsFor - pointsAgainst,
        result: pointsFor > pointsAgainst ? 'W' : pointsFor < pointsAgainst ? 'L' : 'T'
      };
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const availableSeasons = Array.from(new Set([preferredSeasonLabel, ...completedGames.map((game) => game.seasonLabel)]))
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
  const currentYear = String(new Date().getFullYear());
  const seasonLabel = preferredSeasonLabel || (availableSeasons.includes(currentYear) ? currentYear : availableSeasons[0] || currentYear);
  const seasons = availableSeasons.map((label) =>
    buildTeamAnalyticsSnapshot(
      completedGames.filter((game) => game.seasonLabel === label),
      label
    )
  );
  const selectedSeason = seasons.find((season) => season.seasonLabel === seasonLabel) || buildTeamAnalyticsSnapshot([], seasonLabel);

  return { ...selectedSeason, availableSeasons, seasons };
}

function buildTeamAnalyticsSnapshot(completedGames: TeamDetailAnalyticsGame[], seasonLabel: string): TeamDetailAnalyticsSnapshot {
  const recentForm = completedGames.slice(-5);
  const pointsFor = completedGames.reduce((total, game) => total + game.pointsFor, 0);
  const pointsAgainst = completedGames.reduce((total, game) => total + game.pointsAgainst, 0);
  const roundToTenth = (value: number) => Math.round(value * 10) / 10;
  return {
    seasonLabel,
    completedGameCount: completedGames.length,
    recentWins: recentForm.filter((game) => game.result === 'W').length,
    recentLosses: recentForm.filter((game) => game.result === 'L').length,
    recentTies: recentForm.filter((game) => game.result === 'T').length,
    averagePointsFor: completedGames.length ? roundToTenth(pointsFor / completedGames.length) : 0,
    averagePointsAgainst: completedGames.length ? roundToTenth(pointsAgainst / completedGames.length) : 0,
    scoreDifferential: pointsFor - pointsAgainst,
    recentForm,
    progression: completedGames.slice(-10)
  };
}

function getAnalyticsSeasonLabel(game: any, date: Date) {
  const explicit = cleanString(game?.seasonLabel);
  return explicit || String(date.getFullYear());
}

function isCompletedGame(game: any) {
  if (!game || game.type === 'practice') return false;
  const status = cleanString(game.status).toLowerCase();
  const liveStatus = cleanString(game.liveStatus).toLowerCase();
  return (
    (status === 'completed' || status === 'final' || liveStatus === 'completed' || liveStatus === 'final') &&
    toNullableNumber(game.homeScore) !== null &&
    toNullableNumber(game.awayScore) !== null
  );
}

function getWinPercentage(record: { wins: number; losses: number; ties: number }) {
  const games = record.wins + record.losses + record.ties;
  if (!games) return null;
  return Math.round(((record.wins + record.ties * 0.5) / games) * 1000) / 10;
}

function sortByNumberThenName(a: TeamDetailPlayer, b: TeamDetailPlayer) {
  const aNumber = Number.parseInt(a.number, 10);
  const bNumber = Number.parseInt(b.number, 10);
  const aHasNumber = Number.isFinite(aNumber);
  const bHasNumber = Number.isFinite(bNumber);
  if (aHasNumber && bHasNumber && aNumber !== bNumber) return aNumber - bNumber;
  if (aHasNumber !== bHasNumber) return aHasNumber ? -1 : 1;
  return a.name.localeCompare(b.name);
}

function toDate(value: any) {
  if (value instanceof Date) return value;
  if (typeof value?.toDate === 'function') return value.toDate();
  if (typeof value?.seconds === 'number') return new Date(value.seconds * 1000);
  const date = new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function toNullableDate(value: any) {
  if (!value) return null;
  const date =
    value instanceof Date
      ? value
      : typeof value?.toDate === 'function'
        ? value.toDate()
        : typeof value?.seconds === 'number'
          ? new Date(value.seconds * 1000)
          : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toNullableNumber(value: any) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isDefinitiveFirestoreWriteFailure(error: unknown) {
  const code =
    cleanString((error as { code?: unknown })?.code)
      .toLowerCase()
      .split('/')
      .pop() || '';
  return new Set([
    'already-exists',
    'failed-precondition',
    'invalid-argument',
    'not-found',
    'out-of-range',
    'permission-denied',
    'resource-exhausted',
    'unauthenticated',
    'unimplemented'
  ]).has(code);
}

async function getRosterPlayerOwnerState(teamId: string, playerId: string) {
  try {
    const players = await getPlayers(teamId, { includeInactive: true });
    return (Array.isArray(players) ? players : []).some((player) => cleanString(player?.id) === playerId)
      ? ('committed' as const)
      : ('not-committed' as const);
  } catch {
    return 'unknown' as const;
  }
}

async function getPlayerPhotoPersistenceState(teamId: string, playerId: string, expectedPhotoPath: string) {
  if (!expectedPhotoPath) return 'not-committed' as const;
  try {
    const privateProfile = await getPlayerPrivateProfile(teamId, playerId);
    return cleanString(privateProfile?.photoPath) === expectedPhotoPath ? ('committed' as const) : ('not-committed' as const);
  } catch {
    return 'unknown' as const;
  }
}

async function getTeamPhotoPersistenceState(teamId: string, expectedPhotoPath: string) {
  if (!expectedPhotoPath) return 'not-committed' as const;
  try {
    const team = await getTeam(teamId, { includeInactive: true });
    return cleanString(team?.photoPath) === expectedPhotoPath ? ('committed' as const) : ('not-committed' as const);
  } catch {
    return 'unknown' as const;
  }
}

function cleanString(value: unknown) {
  return String(value || '').trim();
}

function normalizeTeamZip(value: unknown) {
  const digits = cleanString(value).replace(/[^0-9]/g, '');
  return digits.length >= 5 ? digits.slice(0, 9) : '';
}

function normalizeRosterFieldValuesForSave(fields: TeamRosterFieldDefinition[], values: Record<string, unknown>) {
  const normalizedValues: Record<string, unknown> = {};
  fields.forEach((field) => {
    const hasValue = Object.prototype.hasOwnProperty.call(values || {}, field.key);
    if (!field.required && !hasValue) return;
    const rawValue = values?.[field.key];
    if (field.type === 'checkbox') {
      normalizedValues[field.key] = rawValue === true;
      return;
    }
    normalizedValues[field.key] = cleanString(rawValue);
  });
  return normalizedValues;
}

function validateLegacyRosterPhotoFile(file: File) {
  if (!String(file?.type || '').startsWith('image/')) {
    throw new Error('Please select an image file.');
  }
  if (!Number.isFinite(file?.size) || file.size <= 0) {
    throw new Error('Please select an image file.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Image must be smaller than 5MB.');
  }
}

function getFirstUrl(...values: unknown[]) {
  for (const value of values) {
    const url = cleanString(value);
    if (/^https?:\/\//i.test(url)) return url;
  }
  return null;
}

function getPublicHashUrl(path: string, teamId: string) {
  const url = new URL(path, 'https://allplays.ai');
  url.hash = new URLSearchParams({ teamId }).toString();
  return url.toString();
}
