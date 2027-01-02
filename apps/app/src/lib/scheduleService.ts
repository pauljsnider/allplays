import { STANDARD_LIVE_PLAYS_ENABLED } from './standardLivePlaysFlag';
import { livePlaysCandidateHints } from './adapters/livePlaysEligibility';
import { awaitScheduleRead, type ScheduleReadGuard } from './scheduleReadGuard';
import { isLegacyTrackingEngine } from './trackingEngine';
import { countUpcomingTeamScheduleEvents } from './teamUpcomingCount';
import { readParentTeam, verifiedParentDocument } from './adapters/parentAccessDb';
import { liveStatsMetadata, readLiveStats, liveStatsMatchEpoch, privatePlayerStatIds } from './adapters/legacyLiveAggregateStats';
import { CapacitorHttp } from '@capacitor/core';

import {
  dispatchFinalRecap,
  getFinalRecapWriteOwner,
  countTrackerRows,
  readTrackerDocument,
  readTrackerRows,
  readTrackerNameWindow,
  waitForTrackerWrites,
  type FinalRecapPatch,
  getAssignmentClaims,
  claimOpenOfficiatingSlot,
  getConfigs,
  getGame,
  getGames,
  getPracticePacketCompletions,
  validPacketId,
  getPracticeSession,
  getPracticeSessionByEvent,
  getPracticeSessions,
  getCurrentPracticeSessions,
  getPublicTeamCalendarEvents,
  getPlayers,
  getMyRsvps,
  getRsvps,
  getRsvpBreakdownByPlayer,
  getTeam,
  getDelegatedTeamContext,
  getStaffTeams,
  getOfficialLinkedTeamIds,
  addGame,
  addPractice,
  buildLegacyTournamentGameDocuments,
  buildSingleLegacyTournamentGameDocument,
  createRideOffer,
  claimAssignmentSlot,
  respondToOfficiatingAssignment,
  requestRideSpot,
  listRideOffersForEvent,
  updateRideRequestStatus,
  closeRideOffer,
  cancelRideRequest,
  releaseAssignmentClaim,
  submitRsvp,
  submitRsvpForPlayer,
  broadcastLiveEvent,
  getLiveEvents,
  deleteGame,
  deleteEvent,
  deleteSeries,
  updateGame,
  updatePracticeAttendance,
  updatePracticeSession,
  updateTeam,
  upsertPracticeSessionForEvent,
  postChatMessage,
  postSharedGameCancellationNotification,
  cancelOccurrence,
  clearOccurrenceOverride,
  db,
  doc,
  collection,
  getDoc,
  getDocs,
  query,
  runTransaction,
  updateEvent,
  updateOccurrence,
  updateSeries,
  where,
  increment,
  serverTimestamp,
  deleteField,
  Timestamp
} from './adapters/legacyScheduleDb';
import { getGuardedPrimaryAppCheckHeaders, getPrimaryAppCheckHeaders } from './adapters/legacyFirebaseAppCheck';
import { isRetryableReadTransportError, raceFirstSuccessfulRead } from './adapters/legacyHedgedRead';
import { getCalendarOccurrenceTrackingId, isCalendarOccurrenceTracked } from './calendarOccurrence';
import {
  sendPublicRsvpReminderEmails,
  normalizeOfficialLinkEmail,
  getAssignedOfficiatingSlots,
  getOpenOfficiatingSlots,
  expandRecurrence,
  extractOpponent,
  fetchAndParseCalendar,
  getCalendarEventTrackingId,
  isPracticeEvent,
  isTrackedCalendarEvent,
  filterVisiblePracticeSessions,
  buildPracticePacketCompletionPayload,
  resolveMyRsvpByChildForGame,
  applyPracticeRecurrenceFields,
  buildGameDayRsvpBreakdown,
  generateSeriesId,
  getPeriodsForFormation,
  getEventRideshareSummary,
  mergeAssignmentsWithClaims,
  hasScorekeepingTeamAccess,
  isTeamActive
} from './adapters/legacyScheduleHelpers';
import { buildAvailabilityNoteRows, canViewAvailabilityNotes, formatAvailabilityCutoff, isAvailabilityLocked, normalizeAvailabilityPreferences } from './adapters/legacyAvailability';
import { mergeGamesForTeam, projectSharedGameForTeam } from './adapters/legacySharedGames';
import { buildTrackerEventDocument } from './statTrackingEvent';
import {
  enrichTournamentScheduleStandings,
  getTournamentScheduleGroupQuery,
  hasTournamentScheduleGames,
  matchesTournamentScheduleGroup,
  type TournamentScheduleGroupQuery
} from './tournamentScheduleStandings';
import { loadManagedTeamsFromNativeCallable, loadProfileDocument, saveProfileDocument } from './profileService';
import {
  getParentLinkKey,
  handleParentPlayerReadError,
  mergeParentOfLinks,
  mergeParentScopeStrings,
  parseParentPlayerKey,
  playerListsParent,
  profileHasParentScope
} from './parentAccessScope';
import type { PacketOperation } from './parentPacketTransport';
import { assertPacketSession, capturePacketSession, firebaseAuth, getNativeAuthIdToken, getNativeAuthUserId, packetToken, type PacketSession } from './authService';
import { nativePackets, readPacketFeed, readPacketInventory, readPacketProfile, runPacketOperation, sdkPackets } from './parentPacketTransport';
import { callNativeFirebaseFunction } from './nativeCallable';
import { startUxTimer } from './uxTiming';
import { isNativeRuntime } from './nativeRuntime';
import { listNativeFirestoreCollectionPages } from './nativeFirestoreListPager';
import {
  countOpenScheduleAssignments,
  getCalendarLocationDetail,
  getNextRideConfirmedSeatCount,
  getScheduleRideSeatInfo,
  getScheduleRideshareSummary,
  getScheduleLocationLabel,
  getScheduleTitle,
  normalizeScheduleAssignment,
  normalizeRideOfferDirection,
  normalizeRideOfferStatus,
  normalizeRideRequestStatus,
  normalizeRsvpResponse,
  normalizeScheduleDate,
  validateExternalCalendarUrl,
  buildStaffRsvpReminderMetadata,
  buildStaffRsvpReminderMessage,
  buildStaffRsvpReminderPreview,
  getStaffRsvpReminderMetadataTarget,
  resolveStaffRsvpReminderEmailSentCount,
  getPlayerParentUserIds,
  uniqueNonEmptyStrings,
  type ParentScheduleEvent,
  type PracticeHomePacket,
  type PracticePacketCompletion,
  type RideOfferDirection,
  type RideOfferStatus,
  type RideRequestStatus,
  type RsvpResponse,
  type ScheduleAssignment,
  type StaffRsvpReminderPreview,
  type ScheduleRsvpSummary,
  type ScheduleRideOffer,
  type ScheduleRideSummary,
  getScheduledEventDeleteKind,
  isScheduleDocumentId,
  isTeamScheduleGameId,
  parseRecurringPracticeOccurrenceId,
} from './scheduleLogic';
import { getLiveScoreBlockReason, isFinalGame, LiveScorePublishingClosedError } from './liveScoreEligibility';
export { parseRecurringPracticeOccurrenceId } from './scheduleLogic';
import type { AutoFilledLineupPlayer, GamePlanPublishPayloadInput, LineupPlayerRsvpStatus } from './gameDayLineupPublish';
import { DEFAULT_TEAM_CONVERSATION_ID } from './chatLogic';
import { getAppDataCacheInvalidationToken, getCachedAppData, getParentHomeSecondaryCacheKey, getParentScheduleScopeCacheKey, getParentScheduleSummaryCacheKey, getTeamsSummaryBootstrapCacheKey, invalidateCachedAppData, loadCachedAppData, subscribeAppDataCacheClear } from './appDataCache';
import { toAppServiceError } from './appErrors';
import { createLogger } from './logger';
import { getNativeRestDedupKey, loadDedupedNativeRestRequest, shouldDedupNativeRestRequest } from './nativeRestDedup';
import { mapFirestoreDocument, mapScheduleEventDocument, mapScheduleEventDocuments, mapScheduleEventRecord, mapScheduleEventRecords } from './firestore/mappers';
import type { FirestoreDecodedDocument, FirestoreDocument as NativeFirestoreDocument, ScheduleEventFirestoreRecord } from './firestore/types';
import {
  evidence as trackerEvidence, orderedTrackerId, trackerCredential, trackerData, trackerDirectStaff,
  trackerId, trackerInventoryLimit, trackerOption, trackerOptions, trackerRestPage, trackerRestRow, trackerTeam,
  type TrackerInventory, type TrackerInventoryRequest, type TrackerInventoryRow
} from './scheduleTrackerInventory';
import type { AuthUser } from './types';
import {
  isLiveGameTimeWindowCurrent, LIVE_STATUS_PRE_START_GRACE_MS, toLiveStatusDate,
  getReplayArchiveState,
  getReplayTimestampComponents,
  hasReplayArchiveEvidence,
  hasReplayVideoSourceEvidence,
  isCompletedGameForReplay,
  legacyReplayArchiveFieldNames,
  normalizeStoredYouTubeReplay,
  normalizeYouTubeReplayUrl,
  type ReplayArchiveState,
  type YouTubeReplayVideo
} from './youtubeReplay';

const buildPracticePacketCompletionPayloadBase = buildPracticePacketCompletionPayload;

const primaryDataTimeoutMs = 5000;
const restReadHedgeDelayMs = 750;
// Managed-team discovery can fan out across owner, admin, and legacy coach
// grants. Cold production fixture audits take about 11 seconds, so keep this
// one operation inside the 25-second chooser contract without raising the
// timeout for every schedule read.
const staffTeamDiscoveryTimeoutMs = 15000;
const staffTeamHttpHedgeDelayMs = 2000;
const officialTeamDiscoveryTimeoutMs = 12000;
const MAX_SCHEDULE_TRACKER_CONFIG_OPTIONS = 100;
const MAX_ACTIVE_GAME_LIVE_EVENTS = 20;
// Per-team schedule builds are network-bound (team + games + practiceSessions
// reads each); 3 workers made a 5-team account load in two serialized waves
// (~18 sequential-ish Firestore round trips measured via the parent schedule
// service load timer). 6 covers typical multi-team accounts in one wave.
const parentScheduleTeamConcurrency = 6;
const parentSchedulePlayerConcurrency = 8;
// Keep React schedule fan-out aligned with the shared external calendar
// importer. The importer queues work above this active limit, so callers must
// not turn queued feeds into local failures by starting an unbounded burst
// across multiple teams.
const calendarImportConcurrency = 50;
const calendarImportWaiters: Array<() => void> = [];
let activeCalendarImports = 0;
const scheduleHydrationCacheTtlMs = 30 * 1000;
const parentHomeHydrationLookAheadMs = 14 * 24 * 60 * 60 * 1000;
const parentHomeHydrationLookBehindMs = 12 * 60 * 60 * 1000;
const rsvpSessionStoragePrefix = 'allplays:schedule-rsvp:';
const maxSessionRsvpEntries = 200;

type SessionRsvpEntry = {
  eventKey: string;
  response: Exclude<RsvpResponse, 'not_responded'>;
  note: string;
  updatedAt: number;
};

const sessionRsvpStateByUser = new Map<string, Map<string, SessionRsvpEntry>>();

function getSessionRsvpStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage && typeof window.sessionStorage.getItem === 'function'
      ? window.sessionStorage
      : null;
  } catch {
    return null;
  }
}

function getSessionRsvpEventKey(event: Pick<ParentScheduleEvent, 'teamId' | 'id' | 'childId'>) {
  return `${compactString(event.teamId)}::${compactString(event.id)}::${compactString(event.childId)}`;
}

function getSessionRsvpState(userId: string) {
  const existing = sessionRsvpStateByUser.get(userId);
  if (existing) return existing;

  const state = new Map<string, SessionRsvpEntry>();
  const storage = getSessionRsvpStorage();
  if (storage) {
    try {
      const parsed = JSON.parse(storage.getItem(`${rsvpSessionStoragePrefix}${userId}`) || '{}');
      if (parsed?.version === 1 && Array.isArray(parsed.entries)) {
        parsed.entries.slice(-maxSessionRsvpEntries).forEach((entry: SessionRsvpEntry) => {
          if (entry?.eventKey && normalizeRsvpResponse(entry.response) !== 'not_responded') {
            state.set(entry.eventKey, {
              eventKey: entry.eventKey,
              response: normalizeRsvpResponse(entry.response) as Exclude<RsvpResponse, 'not_responded'>,
              note: compactString(entry.note),
              updatedAt: Number(entry.updatedAt) || Date.now()
            });
          }
        });
      }
    } catch (error) {
      logger.warn('Unable to restore session RSVP state.', { error });
    }
  }
  sessionRsvpStateByUser.set(userId, state);
  return state;
}

function persistSessionRsvpState(userId: string, state: Map<string, SessionRsvpEntry>) {
  const entries = [...state.values()]
    .sort((left, right) => left.updatedAt - right.updatedAt)
    .slice(-maxSessionRsvpEntries);
  if (entries.length !== state.size) {
    state.clear();
    entries.forEach((entry) => state.set(entry.eventKey, entry));
  }
  try {
    getSessionRsvpStorage()?.setItem(`${rsvpSessionStoragePrefix}${userId}`, JSON.stringify({ version: 1, entries }));
  } catch (error) {
    logger.warn('Unable to persist session RSVP state.', { error });
  }
}

function rememberSessionRsvpState(
  user: AuthUser,
  events: ParentScheduleEvent[],
  response: Exclude<RsvpResponse, 'not_responded'>,
  note: string
) {
  const state = getSessionRsvpState(user.uid);
  events.forEach((event) => {
    const eventKey = getSessionRsvpEventKey(event);
    state.set(eventKey, {
      eventKey,
      response,
      note: compactString(note),
      updatedAt: Date.now()
    });
  });
  persistSessionRsvpState(user.uid, state);
}

function applySessionRsvpState(events: ParentScheduleEvent[], userId: string) {
  if (!userId || !events.length) return events;
  const state = getSessionRsvpState(userId);
  events.forEach((event) => {
    const entry = state.get(getSessionRsvpEventKey(event));
    if (!entry) return;
    event.myRsvp = entry.response;
    event.myRsvpNote = entry.note || null;
    event.myRsvpNoteHydrated = true;
  });
  return events;
}

function reconcileSessionRsvpState(events: ParentScheduleEvent[], userId: string) {
  if (!userId || !events.length) return;
  const state = getSessionRsvpState(userId);
  const changed = events.reduce((removed, event) => (
    state.delete(getSessionRsvpEventKey(event)) || removed
  ), false);
  if (changed) persistSessionRsvpState(userId, state);
}

function reconcileSessionRsvpResponses(events: ParentScheduleEvent[], userId: string) {
  if (!userId || !events.length) return;
  const state = getSessionRsvpState(userId);
  let changed = false;
  events.forEach((event) => {
    const eventKey = getSessionRsvpEventKey(event);
    const existing = state.get(eventKey);
    if (!existing) return;
    const response = normalizeRsvpResponse(event.myRsvp);
    if (response === 'not_responded') {
      changed = state.delete(eventKey) || changed;
      return;
    }
    if (existing.response !== response) {
      state.set(eventKey, {
        ...existing,
        response,
        updatedAt: Date.now()
      });
      changed = true;
    }
  });
  if (changed) persistSessionRsvpState(userId, state);
}

function finalizeSessionRsvpHydration(
  events: ParentScheduleEvent[],
  authoritativeEvents: ParentScheduleEvent[],
  userId: string
) {
  reconcileSessionRsvpState(authoritativeEvents, userId);
  return applySessionRsvpState(events, userId);
}

function getScheduleEventHydrationCacheKey(teamId: string, eventId: string) {
  return `event-details:${teamId}:${eventId}`;
}

type RideRequestReadScope = {
  requesterUserId: string;
  childIds: string[];
  canManageTeamRequests: boolean;
};

type RideCacheOwner = { sdk: typeof firebaseAuth.currentUser; uid: string };
const rideOfferCacheKeysByEvent = new Map<string, Map<string, RideCacheOwner>>();
let rideDetailGeneration = 0;

// One identity per registered value key, never one per reader or mount.
subscribeAppDataCacheClear((prefix) => {
  if (!prefix) return rideOfferCacheKeysByEvent.clear();
  for (const [base, keys] of rideOfferCacheKeysByEvent) {
    for (const key of keys.keys()) if (key.startsWith(prefix)) keys.delete(key);
    if (!keys.size) rideOfferCacheKeysByEvent.delete(base);
  }
});

function rideKeyPart(value: string) {
  return value.replace(/%/g, '%25').replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function normalizeRideRequestReadScope(scope: Partial<RideRequestReadScope> = {}): RideRequestReadScope {
  return {
    requesterUserId: compactString(scope.requesterUserId),
    childIds: uniqueNonEmptyStrings(scope.childIds || []).sort(),
    canManageTeamRequests: scope.canManageTeamRequests === true
  };
}

function getScheduleEventRideOffersCacheKey(teamId: string, eventId: string, scope?: Partial<RideRequestReadScope>) {
  const baseKey = `${getScheduleEventHydrationCacheKey(rideKeyPart(teamId), rideKeyPart(eventId))}:ride-offers`;
  if (!scope) return baseKey;
  const normalized = normalizeRideRequestReadScope(scope);
  return `${baseKey}:${normalized.canManageTeamRequests ? 'manager' : 'parent'}:${rideKeyPart(normalized.requesterUserId)}:${normalized.childIds.map(rideKeyPart).join(',')}`;
}

function getScheduleEventAssignmentClaimsCacheKey(teamId: string, eventId: string) {
  return `${getScheduleEventHydrationCacheKey(teamId, eventId)}:assignment-claims`;
}

function invalidateScheduleEventRideOffersCache(event: Pick<ParentScheduleEvent, 'teamId' | 'id'>) {
  const baseKey = getScheduleEventRideOffersCacheKey(event.teamId, event.id);
  invalidateCachedAppData(baseKey);
  rideOfferCacheKeysByEvent.get(baseKey)?.forEach((_, cacheKey) => invalidateCachedAppData(cacheKey));
  rideOfferCacheKeysByEvent.delete(baseKey);
}

function invalidateScheduleEventAssignmentClaimsCache(event: Pick<ParentScheduleEvent, 'teamId' | 'id'>) {
  invalidateCachedAppData(getScheduleEventAssignmentClaimsCacheKey(event.teamId, event.id));
}

function invalidateScheduleEventOptionalCaches(event: Pick<ParentScheduleEvent, 'teamId' | 'id'>) {
  invalidateScheduleEventRideOffersCache(event);
  invalidateScheduleEventAssignmentClaimsCache(event);
}

function invalidateParentScheduleCaches(
  user: AuthUser | null | undefined,
  event?: Pick<ParentScheduleEvent, 'teamId' | 'id'> | null
) {
  const userId = compactString(user?.uid);
  if (userId) {
    invalidateCachedAppData(getParentScheduleSummaryCacheKey(userId));
    invalidateCachedAppData(getParentHomeSecondaryCacheKey(userId));
  }
  const teamId = compactString(event?.teamId);
  const eventId = compactString(event?.id);
  if (teamId && eventId) {
    invalidateCachedAppData(getScheduleEventHydrationCacheKey(teamId, eventId));
    invalidateScheduleEventOptionalCaches({ teamId, id: eventId });
  }
}
// Default games window for schedule views: ~13 months covers the current and
// previous season so the "Past Events" filter still shows recent history before
// an explicit full-history load. Tune here if season length assumptions change.
const defaultScheduleHistoryWindowMs = 400 * 24 * 60 * 60 * 1000;
const defaultCalendarLookAheadMs = 730 * 24 * 60 * 60 * 1000;
const logger = createLogger('schedule-service');
type GameDayLineupPublishModule = typeof import('./gameDayLineupPublish');

function logScheduleWarning(message: string, operation: string, error: unknown, context: Record<string, unknown> = {}) {
  logger.warn(message, {
    operation,
    ...context,
    error
  });
}

function logScheduleError(message: string, operation: string, error: unknown, context: Record<string, unknown> = {}) {
  logger.error(message, {
    operation,
    ...context,
    error
  });
}

function rethrowScheduleLoadError(error: unknown): never {
  throw toAppServiceError(error, 'Unable to load schedule.');
}

export type ParentScheduleChild = {
  teamId: string;
  teamName: string;
  playerId: string;
  playerName: string;
  isLinkedParentChild?: boolean;
  /**
   * True when this row stands in for a whole staff team rather than one player
   * (e.g. a coach viewing a team with no linked parent children). Consumers
   * must use team grammar ("Is the team going?"), never person grammar
   * ("Is <playerName> going?"). See #5322.
   */
  isStaffTeamScope?: boolean;
};

type ParentScopeLink = ParentScheduleChild & {
  playerNumber?: string;
  playerPhotoUrl?: string | null;
  hasMetadata: boolean;
  /** True when the link is present in the fresh Firestore profile. */
  profileBacked: boolean;
  hasCanonicalKey: boolean;
};

export type ParentScheduleStaffTeam = {
  teamId: string;
  teamName: string;
};

export type ParentScheduleLoadResult = {
  /** Target team membership may be incomplete even when the event is verified. */
  familyIncomplete?: boolean;
  children: ParentScheduleChild[];
  events: ParentScheduleEvent[];
  /** Teams the user can manage (owner/admin/coach), even if they have no events yet. */
  staffTeams?: ParentScheduleStaffTeam[];
  isPartial?: boolean;
};

export type ParentScheduleScope = {
  profile: Record<string, unknown>;
  children: ParentScheduleChild[];
  /** Teams the user can manage, including newly created teams with no players or chat yet. */
  staffTeams?: ParentScheduleStaffTeam[];
  /** True only when manager-team identity discovery was incomplete. */
  staffTeamsPartial?: boolean;
  /** True when any authoritative scope read failed and cached access should be preserved. */
  isPartial?: boolean;
};

export type ParentScheduleScopeLoadOptions = {
  force?: boolean;
  /** Request-scoped native loaders shared with chat to avoid duplicate profile/access reads. */
  nativeProfileLoader?: () => Promise<Record<string, unknown>>;
  nativeStaffTeamsLoader?: () => Promise<{ teams: any[]; isPartial: boolean }>;
};

export type ParentScheduleLoadOptions = {
  hydrateDetails?: boolean;
  expandStaffPlayers?: boolean;
  force?: boolean;
  /** Restrict access resolution and event loading to one explicitly requested team. */
  targetTeamId?: string;
  /** Chooser totals cannot use cache-only or incomplete event sources. */
  requireCurrentSources?: boolean;
  /** Internal game scope used to verify a delegated all-confirmed grant. */
  delegatedGameId?: string;
  /** Load the team's full game history instead of the default recent window (#2034). */
  includePastGames?: boolean;
  scheduleRangeByTeam?: ScheduleDateRangeByTeam;
  parentScope?: ParentScheduleScope;
  /** Request-scoped native Home loaders shared with chat to avoid duplicate profile/access reads. */
  nativeProfileLoader?: () => Promise<Record<string, unknown>>;
  nativeStaffTeamsLoader?: () => Promise<{ teams: any[]; isPartial: boolean }>;
  /** Home-only opt-in: preview parent children before staff discovery completes. */
  previewParentChildren?: boolean;
  forceStaffDiscovery?: boolean;
  /** Stream the resolved player/team shell and completed team schedules while the full load continues. */
  onPartial?: (result: ParentScheduleLoadResult) => void;
};

export type OfficialAssignmentsAccess = {
  hasAccess: boolean;
  teamIds: string[];
  teamCount: number;
  isPartial: boolean;
};

export type OfficialAssignmentItem = {
  kind: 'assigned' | 'open';
  teamId: string;
  teamName: string;
  gameId: string;
  sharedGamePath?: string;
  slotId: string;
  position: string;
  status: string;
  opponent: string;
  location: string;
  date: Date;
  canClaim: boolean;
  scheduleReviewRequired: boolean;
};

export type OfficialAssignmentsResult = OfficialAssignmentsAccess & {
  assignments: OfficialAssignmentItem[];
};

export type ParentScheduleEventDetailLoadOptions = ParentScheduleLoadOptions & {
  teamId: string;
  eventId: string;
  /** Exact bounded shared-game document path for opaque sharedh_ route ids. */
  sharedGamePath?: string;
};

export type ParentPlayerScheduleLoadOptions = ParentScheduleLoadOptions & {
  teamId?: string;
  playerId: string;
};

export type ParentGameRouteResolution = {
  teamId: string;
  eventId: string;
  childId: string | null;
  cachedEvent?: ParentScheduleEvent;
};

export type StaffScheduleRsvpRow = {
  playerId: string;
  playerName: string;
  playerNumber?: string | number | null;
  response: RsvpResponse;
  respondedAt?: unknown;
  note?: string | null;
  responderUserId?: string | null;
};

export type StaffScheduleUnmatchedRsvpResponder = {
  responderUserId: string | null;
  responderName: string;
  response: RsvpResponse;
  respondedAt?: unknown;
};

export type StaffScheduleRsvpBreakdown = {
  grouped: {
    going: StaffScheduleRsvpRow[];
    maybe: StaffScheduleRsvpRow[];
    not_going: StaffScheduleRsvpRow[];
    not_responded: StaffScheduleRsvpRow[];
  };
  unmatchedResponders?: StaffScheduleUnmatchedRsvpResponder[];
  counts: Required<ScheduleRsvpSummary>;
};

export type ScheduleAssignmentInput = {
  role?: string | null;
  value?: string | null;
  claimable?: boolean | null;
};

type FirestoreDocument = FirestoreDecodedDocument;

export type StaffRsvpReminderSendResult = StaffRsvpReminderPreview & {
  emailSentCount: number;
  rsvpPushSuccessCount: number;
  rsvpPushFailureCount: number;
  rsvpPushTargetCount: number;
  rsvpPushError: string | null;
};

type StaffRsvpEventData = {
  breakdown: StaffScheduleRsvpBreakdown;
  reminderPreview: StaffRsvpReminderPreview;
};

export type StaffRsvpAvailabilityLoader = ReturnType<typeof createStaffRsvpAvailabilityLoader>;

export type ParentPracticePacketChild = {
  id: string;
  name: string;
};

export type ParentPracticePacket = {
  sessionId: string;
  teamId: string;
  eventId: string;
  title: string;
  date: Date;
  location: string;
  homePacket: PracticeHomePacket;
  completions: PracticePacketCompletion[];
  children: ParentPracticePacketChild[];
};

export type StaffPracticePacketBlock = {
  drillId?: string | null;
  drillTitle: string;
  type?: string | null;
  duration: number;
  description?: string | null;
  notes?: string | null;
};

export type StaffPracticePacketInput = {
  packetTitle?: string | null;
  dueDate?: string | Date | null;
  blocks: StaffPracticePacketBlock[];
};

export type StaffPracticePacket = ParentPracticePacket & {
  packetTitle: string;
  dueDate: string | null;
  totalMinutes: number;
};

export type PracticeAttendanceStatus = 'not_marked' | 'present' | 'late' | 'absent';

export type PracticeAttendancePlayer = {
  playerId: string;
  displayName: string;
  playerNumber?: string | null;
  status: PracticeAttendanceStatus;
  checkedInAt?: unknown;
  note?: string | null;
};

export type StaffPracticeAttendance = {
  sessionId: string;
  teamId: string;
  eventId: string;
  rosterSize: number;
  checkedInCount: number;
  players: PracticeAttendancePlayer[];
};

export type GameScoreInput = {
  homeScore: number;
  awayScore: number;
  scoreStreamSessionId?: string | null;
};

export type GameScoreSnapshot = {
  homeScore: number;
  awayScore: number;
};

type LiveScoreUpdateResult = GameScoreSnapshot & {
  eventId: string;
  type: 'score_update';
  period: string | null;
  gameClockMs: number;
  description: string;
  previousHomeScore: number | null;
  previousAwayScore: number | null;
  createdBy: string;
  createdByName: string;
  createdAt: Date;
  committedLifecycle: { liveStatus: 'live' } | null;
};

type LiveScoreEventPayload = Omit<LiveScoreUpdateResult, 'committedLifecycle'>;

export type ScheduleHomeScoringPlayer = {
  id: string;
  name: string;
  number: string;
  photoUrl?: string;
  points: number;
  fouls: number;
  stats?: Record<string, number>;
};

export type ScheduleOpponentStatsEntry = {
  name?: string | null;
  number?: string | null;
  playerId?: string | null;
  photoUrl?: string | null;
  [key: string]: unknown;
};

export type PlayerGameStatInput = {
  statKey: 'pts' | 'fouls';
  value: 1 | 2;
  teamSide?: 'home' | 'away';
  playerName?: string | null;
  playerNumber?: string | number | null;
};

export type PlayerGameStatResult = GameScoreSnapshot & {
  playerId: string;
  playerName: string;
  playerNumber: string;
  statKey: 'pts' | 'fouls';
  value: 1 | 2;
  playerStatTotal: number;
  trackerEventId: string;
  liveEventId: string;
  liveEvent: Record<string, unknown>;
  committedLifecycle: { liveStatus: 'live' } | null;
};

export type UndoPlayerGameStatInput = {
  trackerEventId: string;
  liveEventId: string;
  playerId: string;
  playerName?: string | null;
  playerNumber?: string | number | null;
  statKey: 'pts' | 'fouls';
  value: 1 | 2;
  teamSide?: 'home' | 'away';
};

export type UndoPlayerGameStatResult = GameScoreSnapshot & {
  playerId: string;
  statKey: 'pts' | 'fouls';
  playerStatTotal: number;
  trackerEventId: string;
  liveEventId: string;
  liveEvent: Record<string, unknown>;
};

export type PlayerScoringStatInput = {
  statKey: 'pts';
  value: 2;
  teamSide?: 'home' | 'away';
  playerName?: string | null;
  playerNumber?: string | number | null;
};

export type PlayerScoringStatResult = GameScoreSnapshot & {
  playerId: string;
  playerName: string;
  playerNumber: string;
  statKey: 'pts';
  value: 2;
  playerPoints: number;
  liveEvent: Record<string, unknown>;
  committedLifecycle: { liveStatus: 'live' } | null;
};

export type CancelScheduledGameResult = {
  cancelled: true;
  notificationError: string | null;
};

export type DeleteScheduledEventResult = {
  deleted: true;
  scope: 'game' | 'practice' | 'practice-series' | 'practice-occurrence';
};

export type CancelPracticeOccurrenceResult = {
  cancelled: true;
  masterId: string;
  instanceDate: string;
};

export type PublishGamePlanResult = {
  gamePlan: Record<string, any>;
  notificationError: string | null;
};

export type LineupDraftPreviewResult = {
  formationId: string;
  formationName: string;
  numPeriods: number;
  positions: Array<{ id: string; name: string; playerId: string | null; playerName: string | null; playerNumber: string | null }>;
  availablePlayers: AutoFilledLineupPlayer[];
  goingPlayers: AutoFilledLineupPlayer[];
  gamePlan: Record<string, any> | null;
};

function buildLineupPlayersWithRsvpStatus(players: any[], rsvps: any[]): {
  availablePlayers: AutoFilledLineupPlayer[];
  goingPlayers: AutoFilledLineupPlayer[];
} {
  const activePlayers = (Array.isArray(players) ? players : []).filter(isActiveRosterPlayer);
  const playerIdsByParentUserId = new Map<string, string[]>();
  activePlayers.forEach((player) => {
    const playerId = compactString(player?.id);
    if (!playerId) return;
    getPlayerParentUserIds(player).forEach((userId) => {
      playerIdsByParentUserId.set(userId, [...(playerIdsByParentUserId.get(userId) || []), playerId]);
    });
  });

  const breakdown = buildGameDayRsvpBreakdown({
    players: activePlayers,
    rsvps,
    fallbackByUser: playerIdsByParentUserId
  });

  const statusByPlayerId = new Map<string, LineupPlayerRsvpStatus>();
  const statuses: LineupPlayerRsvpStatus[] = ['not_responded', 'not_going', 'maybe', 'going'];
  for (const status of statuses) {
    for (const row of breakdown.grouped[status] || []) {
      const playerId = compactString(row?.playerId);
      if (playerId) statusByPlayerId.set(playerId, status);
    }
  }

  const availablePlayers: AutoFilledLineupPlayer[] = activePlayers
    .map((player: any) => {
      const id = compactString(player?.id);
      return {
        id,
        name: normalizePlayerName(player),
        number: normalizePlayerNumber(player) || null,
        rsvpStatus: statusByPlayerId.get(id) || 'not_responded'
      };
    })
    .filter((player) => player.id);

  const goingPlayers = availablePlayers.filter((player) => player.rsvpStatus === 'going');
  return { availablePlayers, goingPlayers };
}

function hasLineupAssignments(gamePlan: Record<string, any> | null | undefined) {
  return Boolean(gamePlan?.lineups && typeof gamePlan.lineups === 'object');
}

function normalizeLineupAssignments(lineups: Record<string, unknown> | null | undefined) {
  return Object.entries(lineups || {}).reduce<Record<string, string>>((acc, [key, value]) => {
    const safeKey = compactString(key);
    const safeValue = compactString(value);
    if (!safeKey || !safeValue) return acc;
    acc[safeKey] = safeValue;
    return acc;
  }, {});
}

function buildManualLineupDraft(lineupModule: GameDayLineupPublishModule, formationId: string, lineups: Record<string, string>, previousGamePlan: Record<string, any> | null | undefined) {
  const formation = lineupModule.getLineupFormation(formationId);
  if (!formation) {
    throw new Error('Select a supported formation before saving a lineup draft.');
  }
  const sourcePlan = previousGamePlan || {};
  return {
    ...sourcePlan,
    formationId: formation.id,
    numPeriods: formation.numPeriods,
    lineups,
    isPublished: false,
    publishedAt: sourcePlan.publishedAt || null,
    publishedBy: sourcePlan.publishedBy || null,
    publishedByName: sourcePlan.publishedByName || null,
    publishedVersion: Number.parseInt(sourcePlan.publishedVersion, 10) || 0,
    publishedFormationId: sourcePlan.publishedFormationId || null,
    publishedNumPeriods: Number.parseInt(sourcePlan.publishedNumPeriods, 10) || null,
    publishedLineups: normalizeLineupAssignments(sourcePlan.publishedLineups),
    publishedRecipientPlayerIds: Array.isArray(sourcePlan.publishedRecipientPlayerIds) ? [...new Set(sourcePlan.publishedRecipientPlayerIds.map(compactString).filter(Boolean))] : [],
    publishedRecipientParentIds: Array.isArray(sourcePlan.publishedRecipientParentIds) ? [...new Set(sourcePlan.publishedRecipientParentIds.map(compactString).filter(Boolean))] : [],
    publishedReadBy: Array.isArray(sourcePlan.publishedReadBy) ? [...sourcePlan.publishedReadBy] : []
  };
}

function buildLineupDraftPreview(lineupModule: GameDayLineupPublishModule, formationId: string, availablePlayers: AutoFilledLineupPlayer[], goingPlayers: AutoFilledLineupPlayer[], gamePlan: Record<string, any> | null | undefined): LineupDraftPreviewResult {
  const formation = lineupModule.getLineupFormation(formationId);
  if (!formation) {
    throw new Error('Select a supported formation before saving a lineup draft.');
  }
  let draft: Record<string, any> | null = null;
  if (hasLineupAssignments(gamePlan)) {
    draft = {
      ...(gamePlan || {}),
      formationId: formation.id,
      numPeriods: formation.numPeriods
    };
  } else {
    try {
      draft = lineupModule.buildAutoFilledLineupDraft({ formationId, goingPlayers, previousGamePlan: gamePlan || {} });
    } catch (error: any) {
      if (!String(error?.message || '').includes('No Going players')) throw error;
    }
  }
  return {
    formationId: formation.id,
    formationName: formation.name,
    numPeriods: formation.numPeriods,
    positions: formation.positions.map((position, index) => {
      const player = goingPlayers[index] || null;
      return {
        id: position.id,
        name: position.name,
        playerId: player?.id || null,
        playerName: player?.name || null,
        playerNumber: player?.number || null
      };
    }),
    availablePlayers,
    goingPlayers,
    gamePlan: draft
  };
}

function assertLineupDraftEvent(event: ParentScheduleEvent, user: AuthUser | null) {
  if (!user?.uid) throw new Error('Sign in before saving a lineup draft.');
  if (!event.isDbGame) throw new Error('A scheduled game is required before saving a lineup draft.');
  if (event.type === 'practice') throw new Error('Lineup drafts are available only for games.');
  if (event.isCancelled) throw new Error('Cancelled games cannot save lineup drafts.');
  if (!event.isTeamStaff) throw new Error('Only team coaches and admins can save lineup drafts.');
}

export async function loadAutoFilledLineupDraftPreviewForApp(event: ParentScheduleEvent, user: AuthUser | null, formationId: string): Promise<LineupDraftPreviewResult> {
  assertLineupDraftEvent(event, user);
  const lineupModule = await import('./gameDayLineupPublish');
  if (!lineupModule.LINEUP_FORMATIONS[compactString(formationId)]) {
    throw new Error('Select a supported formation before saving a lineup draft.');
  }
  const [players, rsvps] = await Promise.all([
    loadPlayers(event.teamId),
    loadRsvps(event.teamId, event.id)
  ]);
  const { availablePlayers, goingPlayers } = buildLineupPlayersWithRsvpStatus(players, rsvps);
  return buildLineupDraftPreview(lineupModule, formationId, availablePlayers, goingPlayers, event.gamePlan || {});
}

export async function saveScheduledGameLineupDraftForApp(
  event: ParentScheduleEvent,
  user: AuthUser | null,
  formationId: string,
  options?: { lineups?: Record<string, string> | null }
): Promise<LineupDraftPreviewResult> {
  assertLineupDraftEvent(event, user);
  const lineupModule = await import('./gameDayLineupPublish');
  const [players, rsvps] = await Promise.all([
    loadPlayers(event.teamId),
    loadRsvps(event.teamId, event.id)
  ]);
  const { availablePlayers, goingPlayers } = buildLineupPlayersWithRsvpStatus(players, rsvps);
  const hasLineupOverride = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'lineups'));
  const overrideLineups = hasLineupOverride && options?.lineups && typeof options.lineups === 'object'
    ? normalizeLineupAssignments(options.lineups)
    : null;
  const nextGamePlan = hasLineupOverride
    ? buildManualLineupDraft(lineupModule, formationId, overrideLineups || {}, event.gamePlan || {})
    : lineupModule.buildAutoFilledLineupDraft({ formationId, goingPlayers, previousGamePlan: event.gamePlan || {} });
  const payload: Record<string, unknown> = { gamePlan: nextGamePlan };

  try {
    await withTimeout(Promise.resolve(updateGame(event.teamId, event.id, payload)), 'Lineup draft save');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST lineup draft updateGame.', 'lineup-draft-update', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id });
    await nativePatchDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(event.id)}`, payload);
  }

  return buildLineupDraftPreview(lineupModule, formationId, availablePlayers, goingPlayers, nextGamePlan);
}

export async function publishGamePlanForApp(event: ParentScheduleEvent, user: AuthUser): Promise<PublishGamePlanResult> {
  if (!event.isDbGame) {
    throw new Error('A scheduled game is required before publishing a lineup.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before publishing a lineup.');
  }
  if (!event.gamePlan || !Object.keys(event.gamePlan.lineups || {}).length) {
    throw new Error('No lineup draft is available to publish.');
  }

  const { teamId, id: gameId } = event;
  const lineupModule = await import('./gameDayLineupPublish');
  const currentTeamPlayers = await loadPlayers(teamId);
  const recipientPlayerIds = uniqueNonEmptyStrings(currentTeamPlayers.map((p: any) => p.id));
  const recipientParentIds = uniqueNonEmptyStrings(currentTeamPlayers.flatMap(getPlayerParentUserIds));

  const previousGamePlan = event.gamePlan;
  const nextGamePlan = lineupModule.buildLineupPublishPayload({
    previousGamePlan,
    publishedBy: user.uid,
    publishedByName: user.displayName || user.email || 'Coach',
    publishedAt: new Date(),
    recipientPlayerIds,
    recipientParentIds
  });

  const payload: Record<string, unknown> = {
    gamePlan: nextGamePlan
  };

  try {
    await withTimeout(Promise.resolve(updateGame(teamId, gameId, payload)), 'Lineup publish');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST lineup publish updateGame.', 'lineup-publish-update', error, { fallback: 'rest', teamId, gameId });
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, payload);
  }

  const changedAssignments = lineupModule.countLineupChanges(
    previousGamePlan?.publishedLineups,
    nextGamePlan.publishedLineups
  );

  let notificationError: string | null = null;
  try {
    const { sendTeamChatMessage } = await import('./chatService');
    await sendTeamChatMessage({
      teamId: event.teamId,
      user,
      profile: {
        fullName: user.displayName || null,
        photoUrl: user.photoUrl || null
      },
      text: lineupModule.buildLineupPublishMessage({
        opponentName: event.opponent || event.title || null,
        publishedVersion: nextGamePlan.publishedVersion,
        changedAssignments
      }),
      selectedConversationId: DEFAULT_TEAM_CONVERSATION_ID,
      selectedRecipientTarget: 'full_team',
      selectedRecipientIds: [],
      aiMeta: {
        type: 'lineup-published',
        gameId: event.id,
        publishedVersion: nextGamePlan.publishedVersion,
        changedAssignments,
        recipientPlayerIds,
        recipientParentIds
      }
    });
  } catch (error: any) {
    logScheduleError('Failed to send lineup published chat message.', 'lineup-publish-chat-notification', error, { teamId: event.teamId, gameId: event.id });
    notificationError = error?.message || 'Unknown chat notification error';
  }

  return { gamePlan: nextGamePlan, notificationError };
}


export type PublishScheduledGameLineupResult = {
  gamePlan: Record<string, unknown>;
  changedAssignments: number;
  notificationError: string | null;
};

function getTimerScope() {
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function' && typeof window.clearTimeout === 'function') {
    return window;
  }
  return globalThis;
}

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = primaryDataTimeoutMs): Promise<T> {
  const timers = getTimerScope();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timeoutId = timers.setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId !== undefined) timers.clearTimeout(timeoutId);
  });
}

function getProjectId() {
  const projectId = firebaseAuth.app?.options?.projectId;
  if (!projectId) {
    throw new Error('Firebase project ID is missing.');
  }
  return projectId;
}

function getFirestoreBaseUrl(projectId = getProjectId()) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
}

async function getNativeHeaders(requestUrl: string, forceRefresh = false, assertCurrent?: () => void) {
  const token = await getNativeAuthIdToken(forceRefresh);
  assertCurrent?.();
  if (!token) {
    throw new Error('Native auth token is unavailable.');
  }

  return getPrimaryAppCheckHeaders({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  }, requestUrl);
}

async function nativeFirestoreRequest(path: string, init: RequestInit = {}, assertCurrent?: () => void) {
  const url = `${getFirestoreBaseUrl()}${path}`;
  const runRequest = async () => {
    const method = String(init.method || 'GET').toUpperCase();
    const isReadOnly = method === 'GET' || path.includes(':runQuery');
    const execute = async (forceRefresh: boolean) => {
      assertCurrent?.();
      const headers = await getNativeHeaders(url, forceRefresh, assertCurrent);
      assertCurrent?.();
      return withTimeout(fetch(url, {
        ...init,
        headers: { ...headers, ...(init.headers || {}) }
      }), 'Firestore REST request');
    };
    let response = await execute(!isReadOnly);
    if (response.status === 401) {
      response = await execute(true);
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload?.error?.message || `Firestore request failed (${response.status}).`);
      throw Object.assign(error, { status: response.status, firestoreStatus: payload?.error?.status });
    }
    return payload;
  };
  return !assertCurrent && shouldDedupNativeRestRequest(path, init)
    ? loadDedupedNativeRestRequest(getNativeRestDedupKey(url, init), runRequest)
    : runRequest();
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

async function nativeGetDocument(path: string, assertCurrent?: () => void) {
  try {
    return mapFirestoreDocument(await nativeFirestoreRequest(`/${path}`, {}, assertCurrent) as NativeFirestoreDocument);
  } catch (error: any) {
    if (isNativeDocumentNotFound(error)) {
      return null;
    }
    throw error;
  }
}

function isNativeDocumentNotFound(error: unknown) {
  const message = String((error as any)?.message || '').toLowerCase();
  return (error as any)?.status === 404 || message.includes('not_found') || message.includes('not found');
}

async function nativeListCollection(path: string, options: {
  assertCurrent?: () => void;
  pageSize?: number;
  orderBy?: string;
  stopAfterFullPage?: boolean;
  stopAfterDocumentCount?: number;
} = {}) {
  const requestedPageSize = Number(options.pageSize);
  const pageSize = Number.isFinite(requestedPageSize)
    ? Math.min(Math.max(Math.floor(requestedPageSize), 1), 100)
    : null;
  const documents = await listNativeFirestoreCollectionPages<NativeFirestoreDocument>(
    path,
    (requestPath) => nativeFirestoreRequest(requestPath, {}, options.assertCurrent),
    {
      ...(pageSize ? { pageSize } : {}),
      ...(options.stopAfterFullPage ? { stopAfterFullPage: true } : {}),
      ...(options.stopAfterDocumentCount ? { stopAfterDocumentCount: options.stopAfterDocumentCount } : {}),
      ...(options.orderBy ? { orderBy: options.orderBy } : {})
    }
  );
  return documents
    .map((document) => mapFirestoreDocument(document))
    .filter(Boolean) as FirestoreDocument[];
}

async function nativeRunQuery(
  collectionId: string,
  fieldPath: string,
  op: 'EQUAL' | 'ARRAY_CONTAINS',
  value: string,
  options: { parentPath?: string; limit?: number } = {}
) {
  const payload = await nativeFirestoreRequest(`${options.parentPath || ''}:runQuery`, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op,
            value: encodeFirestoreValue(value)
          }
        },
        ...(options.limit ? { limit: options.limit } : {})
      }
    })
  });

  return Array.isArray(payload)
    ? payload.map((entry) => mapFirestoreDocument(entry.document as NativeFirestoreDocument)).filter(Boolean) as FirestoreDocument[]
    : [];
}

async function nativeGetScheduleEventDocument(path: string): Promise<ScheduleEventFirestoreRecord | null> {
  try {
    return mapScheduleEventDocument(await nativeFirestoreRequest(`/${path}`) as NativeFirestoreDocument);
  } catch (error: any) {
    const message = String(error?.message || '').toLowerCase();
    if (error?.status === 404 || message.includes('not_found') || message.includes('not found')) {
      return null;
    }
    throw error;
  }
}

async function nativeListScheduleEventDocuments(path: string): Promise<ScheduleEventFirestoreRecord[]> {
  const documents = await listNativeFirestoreCollectionPages<NativeFirestoreDocument>(
    path,
    nativeFirestoreRequest
  );
  return mapScheduleEventDocuments(documents);
}

async function nativeQueryScheduleEventDocuments(teamId: string, range: ScheduleDateRange): Promise<ScheduleEventFirestoreRecord[]> {
  const filters = [
    range.startDate
      ? {
          fieldFilter: {
            field: { fieldPath: 'date' },
            op: 'GREATER_THAN_OR_EQUAL',
            value: encodeFirestoreValue(range.startDate)
          }
        }
      : null,
    range.endDate
      ? {
          fieldFilter: {
            field: { fieldPath: 'date' },
            op: 'LESS_THAN_OR_EQUAL',
            value: encodeFirestoreValue(range.endDate)
          }
        }
      : null
  ].filter(Boolean) as Array<Record<string, unknown>>;
  const where = {
    compositeFilter: {
      op: 'AND',
      filters
    }
  };
  const payload = await nativeFirestoreRequest(`/teams/${encodeURIComponent(teamId)}:runQuery`, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'games' }],
        where,
        orderBy: [{ field: { fieldPath: 'date' }, direction: 'ASCENDING' }]
      }
    })
  });

  return Array.isArray(payload)
    ? mapScheduleEventDocuments(payload.map((entry) => entry?.document).filter(Boolean) as NativeFirestoreDocument[])
    : [];
}

async function nativeQueryPracticeSessionDocuments(teamId: string, range: ScheduleDateRange): Promise<FirestoreDocument[]> {
  const filters = [
    range.startDate
      ? {
          fieldFilter: {
            field: { fieldPath: 'date' },
            op: 'GREATER_THAN_OR_EQUAL',
            value: encodeFirestoreValue(range.startDate)
          }
        }
      : null,
    range.endDate
      ? {
          fieldFilter: {
            field: { fieldPath: 'date' },
            op: 'LESS_THAN_OR_EQUAL',
            value: encodeFirestoreValue(range.endDate)
          }
        }
      : null
  ].filter(Boolean) as Array<Record<string, unknown>>;
  const payload = await nativeFirestoreRequest(`/teams/${encodeURIComponent(teamId)}:runQuery`, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'practiceSessions' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters
          }
        },
        orderBy: [{ field: { fieldPath: 'date' }, direction: 'DESCENDING' }]
      }
    })
  });

  return Array.isArray(payload)
    ? payload.map((entry) => mapFirestoreDocument(entry?.document as NativeFirestoreDocument)).filter(Boolean) as FirestoreDocument[]
    : [];
}

async function nativeQuerySharedScheduleDocuments(teamId: string): Promise<FirestoreDocument[]> {
  // Full-history reads intentionally use the team-only
  // collection-group indexes. Adding orderBy(date) would silently exclude
  // legacy shared games where the date field is absent.
  const membershipQueries = [
    { fieldPath: 'homeTeamId', op: 'EQUAL' },
    { fieldPath: 'awayTeamId', op: 'EQUAL' }
  ] as const;
  const payloads = await Promise.all(membershipQueries.map(({ fieldPath, op }) => (
    nativeFirestoreRequest(':runQuery', {
      method: 'POST',
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'sharedGames', allDescendants: true }],
          where: {
            fieldFilter: {
              field: { fieldPath },
              op,
              value: encodeFirestoreValue(teamId)
            }
          }
        }
      })
    })
  )));

  const gamesByPath = new Map<string, FirestoreDocument>();
  for (const payload of payloads) {
    if (!Array.isArray(payload)) throw new Error('Invalid shared schedule query response.');
    for (const entry of payload) {
      if (!entry?.document && typeof entry?.readTime === 'string') continue;
      const document = entry?.document as NativeFirestoreDocument | undefined;
      const decoded = mapFirestoreDocument(document);
      const documentPath = compactString(document?.name).split('/documents/')[1];
      if (!decoded || !documentPath) throw new Error('Invalid shared schedule document.');
      gamesByPath.set(documentPath, { ...decoded, _sharedGamePath: documentPath });
    }
  }
  return [...gamesByPath.values()];
}

async function nativeQuerySharedTournamentScheduleDocuments(
  teamId: string,
  groups: TournamentScheduleGroupQuery[]
): Promise<ScheduleEventFirestoreRecord[]> {
  const games = await nativeQuerySharedScheduleDocuments(teamId);
  return games.flatMap((record) => {
    const projected = projectSharedGameForTeam(record, teamId);
    const game = projected
      ? mapScheduleEventRecord({ ...projected, isPublicProjection: false }, compactString(projected.id))
      : null;
    return game && groups.some((group) => matchesTournamentScheduleGroup(game, group)) ? [game] : [];
  });
}

async function nativeQueryTournamentScheduleGroupDocuments(
  teamId: string,
  groups: TournamentScheduleGroupQuery[]
): Promise<ScheduleEventFirestoreRecord[]> {
  const fieldQueries = groups.flatMap((group) => group.poolName
    ? [{ fieldPath: 'tournament.poolName', value: group.poolName }]
    : [
        { fieldPath: 'tournament.divisionName', value: group.divisionName },
        { fieldPath: 'tournament.division', value: group.divisionName }
      ]);
  const [teamPayloads, sharedGames] = await Promise.all([
    Promise.all(fieldQueries.map(({ fieldPath, value }) => (
      nativeFirestoreRequest(`/teams/${encodeURIComponent(teamId)}:runQuery`, {
        method: 'POST',
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'games' }],
            where: {
              fieldFilter: {
                field: { fieldPath },
                op: 'EQUAL',
                value: encodeFirestoreValue(value)
              }
            }
          }
        })
      })
    ))),
    nativeQuerySharedTournamentScheduleDocuments(teamId, groups)
  ]);

  const gamesById = new Map<string, ScheduleEventFirestoreRecord>();
  teamPayloads.forEach((payload) => {
    const games = Array.isArray(payload)
      ? mapScheduleEventDocuments(payload.map((entry) => entry?.document).filter(Boolean) as NativeFirestoreDocument[])
      : [];
    games.forEach((game) => {
      if (!groups.some((group) => matchesTournamentScheduleGroup(game, group))) return;
      const gameId = compactString(game.id || game.gameId);
      if (gameId && !gamesById.has(gameId)) gamesById.set(gameId, game);
    });
  });
  sharedGames.forEach((game) => {
    const gameId = compactString(game.id || game.gameId);
    if (gameId && !gamesById.has(gameId)) gamesById.set(gameId, game);
  });
  return Array.from(gamesById.values());
}

const nativeDeleteFieldSentinel = { __deleteField: true };

function escapeFirestoreFieldPathSegment(segment: string) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(segment)
    ? segment
    : `\`${segment.replace(/`/g, '\\`')}\``;
}

function buildFirestoreUpdateMaskPath(path: string) {
  return path
    .split('.')
    .filter(Boolean)
    .map((segment) => escapeFirestoreFieldPathSegment(segment))
    .join('.');
}

function assignNestedFirestoreValue(target: Record<string, unknown>, path: string, value: unknown) {
  const segments = path.split('.').filter(Boolean);
  if (!segments.length) return;
  let cursor: Record<string, unknown> = target;
  segments.forEach((segment, index) => {
    if (index === segments.length - 1) {
      cursor[segment] = value;
      return;
    }
    const next = cursor[segment];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      cursor[segment] = {};
    }
    cursor = cursor[segment] as Record<string, unknown>;
  });
}

async function nativePatchDocument(path: string, data: Record<string, unknown>) {
  const nestedData = Object.keys(data).reduce<Record<string, unknown>>((acc, key) => {
    if (data[key] === nativeDeleteFieldSentinel) {
      return acc;
    }
    assignNestedFirestoreValue(acc, key, data[key]);
    return acc;
  }, {});
  const fields = Object.keys(nestedData).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
    acc[key] = encodeFirestoreValue(nestedData[key]);
    return acc;
  }, {});
  const params = new URLSearchParams();
  Object.keys(data).forEach((key) => params.append('updateMask.fieldPaths', buildFirestoreUpdateMaskPath(key)));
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
  return mapFirestoreDocument(await nativeFirestoreRequest(`/${path}`, {
    method: 'POST',
    body: JSON.stringify({ fields })
  }) as NativeFirestoreDocument);
}

async function nativeDeleteDocument(path: string) {
  await nativeFirestoreRequest(`/${path}`, {
    method: 'DELETE'
  });
}

async function nativeDeleteDocumentIfExists(path: string) {
  try {
    await nativeDeleteDocument(path);
  } catch (error: any) {
    const message = String(error?.message || '').toLowerCase();
    if (error?.status === 404 || message.includes('not_found') || message.includes('not found')) {
      return;
    }
    throw error;
  }
}

type NativeDocumentSnapshot = {
  exists: boolean;
  updateTime: string | null;
  document: FirestoreDocument | null;
};

type PendingLivePublishOperation =
  | {
    id: string;
    kind: 'score_update';
    teamId: string;
    gameId: string;
    score: GameScoreSnapshot;
    previousScore?: Partial<GameScoreSnapshot> | null;
    user: Pick<AuthUser, 'uid' | 'displayName' | 'email'>;
    createdAt: string;
  }
  | {
    id: string;
    kind: 'player_game_stat';
    teamId: string;
    gameId: string;
    playerId: string;
    stat: PlayerGameStatInput;
    user: Pick<AuthUser, 'uid' | 'displayName' | 'email'>;
    createdAt: string;
  };

const pendingLivePublishQueueStorageKey = 'allplays.pendingLivePublishQueue.v1';
const liveGameSnapshotStorageKey = 'allplays.liveGameSnapshots.v1';
const livePublishLocks = new Map<string, { active: boolean; waiters: Array<() => void> }>();
let livePublishQueueFlushPromise: Promise<void> | null = null;
let livePublishQueueListenerRegistered = false;

function getLivePublishLock(key: string) {
  if (!livePublishLocks.has(key)) {
    livePublishLocks.set(key, { active: false, waiters: [] });
  }
  return livePublishLocks.get(key)!;
}

async function withLivePublishLock<T>(key: string, work: () => Promise<T>) {
  const lock = getLivePublishLock(key);
  if (lock.active) {
    await new Promise<void>((resolve) => {
      lock.waiters.push(resolve);
    });
  }
  lock.active = true;
  try {
    return await work();
  } finally {
    const next = lock.waiters.shift();
    if (next) {
      next();
    } else {
      lock.active = false;
    }
  }
}

function getFirestoreDocumentName(path: string, projectId = getProjectId()) {
  return `projects/${projectId}/databases/(default)/documents/${path}`;
}

function buildFirestoreFields(data: Record<string, unknown>) {
  return Object.keys(data).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
    acc[key] = encodeFirestoreValue(data[key]);
    return acc;
  }, {});
}

async function nativeCommitWrites(writes: Record<string, unknown>[], assertCurrent?: () => void) {
  return nativeFirestoreRequest(':commit', {
    method: 'POST',
    body: JSON.stringify({ writes })
  }, assertCurrent);
}

async function nativeGetDocumentSnapshot(path: string, assertCurrent?: () => void): Promise<NativeDocumentSnapshot> {
  try {
    const payload = await nativeFirestoreRequest(`/${path}`, {}, assertCurrent) as NativeFirestoreDocument & { updateTime?: string };
    return {
      exists: true,
      updateTime: typeof payload?.updateTime === 'string' ? payload.updateTime : null,
      document: mapFirestoreDocument(payload)
    };
  } catch (error: any) {
    const message = String(error?.message || '').toLowerCase();
    if (error?.status === 404 || message.includes('not_found') || message.includes('not found')) {
      return {
        exists: false,
        updateTime: null,
        document: null
      };
    }
    throw error;
  }
}

function isNativeConflictError(error: any) {
  const message = String(error?.message || '').toLowerCase();
  return error?.status === 409 || error?.status === 412 || message.includes('failed_precondition') || message.includes('aborted');
}

function isNativeOfflineError(error: any) {
  const message = String(error?.message || '').toLowerCase();
  return !error?.status || message.includes('failed to fetch') || message.includes('network') || message.includes('offline') || message.includes('timed out');
}

function getSafeLocalStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function readPendingLivePublishQueue(): PendingLivePublishOperation[] {
  const storage = getSafeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(pendingLivePublishQueueStorageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePendingLivePublishQueue(queue: PendingLivePublishOperation[]) {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  if (!queue.length) {
    storage.removeItem(pendingLivePublishQueueStorageKey);
    return;
  }
  storage.setItem(pendingLivePublishQueueStorageKey, JSON.stringify(queue));
}

type LocalLiveGameSnapshot = {
  homeScore: number;
  awayScore: number;
  playerPoints: Record<string, number>;
};

function readLocalLiveGameSnapshots() {
  const storage = getSafeLocalStorage();
  if (!storage) return {} as Record<string, LocalLiveGameSnapshot>;
  try {
    const raw = storage.getItem(liveGameSnapshotStorageKey);
    if (!raw) return {} as Record<string, LocalLiveGameSnapshot>;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, LocalLiveGameSnapshot> : {};
  } catch {
    return {} as Record<string, LocalLiveGameSnapshot>;
  }
}

function writeLocalLiveGameSnapshots(snapshots: Record<string, LocalLiveGameSnapshot>) {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  if (!Object.keys(snapshots).length) {
    storage.removeItem(liveGameSnapshotStorageKey);
    return;
  }
  storage.setItem(liveGameSnapshotStorageKey, JSON.stringify(snapshots));
}

function makeLiveGameSnapshotKey(teamId: string, gameId: string) {
  return `${compactString(teamId)}::${compactString(gameId)}`;
}

function readLocalLiveGameSnapshot(teamId: string, gameId: string): LocalLiveGameSnapshot {
  const snapshots = readLocalLiveGameSnapshots();
  return snapshots[makeLiveGameSnapshotKey(teamId, gameId)] || { homeScore: 0, awayScore: 0, playerPoints: {} };
}

function writeLocalLiveGameSnapshot(teamId: string, gameId: string, snapshot: LocalLiveGameSnapshot) {
  const snapshots = readLocalLiveGameSnapshots();
  snapshots[makeLiveGameSnapshotKey(teamId, gameId)] = snapshot;
  writeLocalLiveGameSnapshots(snapshots);
}

function updateLocalLiveGameSnapshot(teamId: string, gameId: string, updater: (snapshot: LocalLiveGameSnapshot) => LocalLiveGameSnapshot) {
  writeLocalLiveGameSnapshot(teamId, gameId, updater(readLocalLiveGameSnapshot(teamId, gameId)));
}

function buildPendingLivePublishId() {
  return `pending-live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function enqueuePendingLivePublish(operation: PendingLivePublishOperation) {
  const queue = readPendingLivePublishQueue();
  queue.push(operation);
  queue.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  writePendingLivePublishQueue(queue);
}

function ensureLivePublishQueueFlushListener() {
  if (livePublishQueueListenerRegistered || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener('online', () => {
    void flushPendingLivePublishQueue();
  });
  livePublishQueueListenerRegistered = true;
}

function isPointsLikeStatKey(statKey: unknown) {
  const key = String(statKey || '').trim().toLowerCase();
  return key === 'pts' || key === 'points' || key === 'goals' || key === 'r' || key === 'run' || key === 'runs';
}

function deriveScoreFromTrackerLog(log: Array<Record<string, any>>) {
  return log.reduce((totals, entry) => {
    const undoData = entry?.undoData;
    if (!undoData || undoData.type !== 'stat' || !isPointsLikeStatKey(undoData.statKey)) return totals;
    const value = Number(undoData.value) || 0;
    if (!value) return totals;
    if (undoData.isOpponent) totals.away += value;
    else totals.home += value;
    totals.count += 1;
    return totals;
  }, { home: 0, away: 0, count: 0 });
}

async function loadTrackerEventLog(teamId: string, gameId: string) {
  try {
    if (isNativeRuntime()) {
      return await nativeListCollection(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}/events`);
    }
    const snapshot = await getDocs(collection(db, `teams/${teamId}/games/${gameId}/events`));
    return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
  } catch {
    return [];
  }
}

async function loadLiveScoreIntegrityState(teamId: string, gameId: string) {
  const log = await loadTrackerEventLog(teamId, gameId);
  const derived = deriveScoreFromTrackerLog(log as Array<Record<string, any>>);
  return {
    hasScoringEvents: derived.count > 0,
    homeScore: derived.home,
    awayScore: derived.away
  };
}

function resolveScoreFromIntegrityState(game: Record<string, any> | null | undefined, integrityState: { hasScoringEvents: boolean; homeScore: number; awayScore: number } | null) {
  const liveHome = normalizeGameScoreValue(game?.homeScore);
  const liveAway = normalizeGameScoreValue(game?.awayScore);
  const hasPersistedLiveScore = game?.homeScore !== null && game?.homeScore !== undefined && game?.homeScore !== ''
    && game?.awayScore !== null && game?.awayScore !== undefined && game?.awayScore !== '';
  if (!integrityState?.hasScoringEvents || hasPersistedLiveScore) {
    return { homeScore: liveHome, awayScore: liveAway, reconciled: false };
  }
  return {
    homeScore: integrityState.homeScore,
    awayScore: integrityState.awayScore,
    reconciled: true
  };
}

async function readWithNativeFallback<T>(
  label: string,
  primary: () => Promise<T>,
  fallback: () => Promise<T>,
  timeoutMs = primaryDataTimeoutMs,
  retireBranch?: (source: 'primary' | 'fallback') => void
): Promise<T> {
  const result = await raceFirstSuccessfulRead({
    ...(retireBranch ? { retireBranch } : {}),
    primary,
    fallback,
    label,
    fallbackDelayMs: restReadHedgeDelayMs,
    primaryTimeoutMs: timeoutMs,
    shouldFallbackAfterPrimaryError: (error) => isNativeRuntime() || isRetryableReadTransportError(error)
  });
  if (result.source === 'fallback') {
    logScheduleWarning(
      `Falling back to REST for ${label}.`,
      'read-fallback',
      result.primaryError || new Error(`${label} SDK read exceeded the REST hedge delay.`),
      { fallback: 'rest', label }
    );
  }
  return result.value;
}

function compactString(value: unknown) {
  return String(value || '').trim();
}

function normalizeRsvpDisplayName(value: unknown) {
  const displayName = compactString(value).slice(0, 160);
  return displayName && !displayName.includes('@') ? displayName : null;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  }));

  return results;
}

export async function withCalendarImportSlot<T>(work: () => Promise<T>, guard?: ScheduleReadGuard): Promise<T> {
  guard?.assertCurrent();
  if (activeCalendarImports >= calendarImportConcurrency) {
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        guard?.signal.removeEventListener('abort', cancel);
        resolve();
      };
      const cancel = () => {
        const index = calendarImportWaiters.indexOf(grant);
        if (index < 0) return;
        calendarImportWaiters.splice(index, 1);
        reject(guard?.signal.reason);
      };
      calendarImportWaiters.push(grant);
      guard?.signal.addEventListener('abort', cancel, { once: true });
      if (guard?.signal.aborted) cancel();
    });
  } else {
    activeCalendarImports += 1;
  }
  try {
    return await (guard ? awaitScheduleRead(guard, work) : work());
  } finally {
    const next = calendarImportWaiters.shift();
    if (next) next();
    else activeCalendarImports -= 1;
  }
}

export function normalizeGameScoreValue(value: unknown) {
  const parsed = Number.parseInt(String(value ?? 0), 10);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, parsed);
}

function formatCancelledGameDate(value: unknown) {
  const eventDate = normalizeScheduleDate(value);
  if (!eventDate) return 'date TBD';
  return eventDate.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  });
}

function isTerminalScheduleRecord(game: Pick<ScheduleEventFirestoreRecord, 'status' | 'liveStatus' | 'isCancelled' | 'deleted' | 'isDeleted'>) {
  const status = compactString(game.status).toLowerCase();
  const liveStatus = compactString(game.liveStatus).toLowerCase();
  return status === 'cancelled'
    || status === 'canceled'
    || liveStatus === 'cancelled'
    || liveStatus === 'canceled'
    || game.isCancelled === true
    || game.deleted === true
    || game.isDeleted === true;
}

export function buildCancelScheduledGameChatMessage(event: Pick<ParentScheduleEvent, 'opponent' | 'title' | 'date'>, titleOverride?: string | null) {
  const title = compactString(titleOverride);
  const opponent = compactString(event.opponent);
  const opponentLabel = title || (opponent ? `vs. ${opponent}` : compactString(event.title) || 'Game');
  return `⚠️ Game cancelled: ${opponentLabel} on ${formatCancelledGameDate(event.date)}`;
}

function normalizeEmail(value: unknown) {
  return compactString(value).toLowerCase();
}

function isPublicRsvpReminderManager(team: any, user: AuthUser | null) {
  if (!team || !user?.uid) return false;
  if (team.ownerId === user.uid || (user as any).isAdmin === true) return true;
  const email = normalizeEmail(user.email);
  const hasCanonicalOwner = Boolean(compactString(team.ownerId));
  const ownerEmails = [...new Set([team.ownerEmailLower, team.ownerEmail].map(normalizeEmail).filter(Boolean))];
  if (!hasCanonicalOwner && ownerEmails.length === 1 && email === ownerEmails[0]) return true;
  const adminEmails = Array.isArray(team.adminEmails) ? team.adminEmails.map(normalizeEmail) : [];
  return Boolean(email && adminEmails.includes(email));
}

function isTeamStaff(team: any, user: AuthUser | null) {
  if (!team || !user?.uid) return false;
  if (isPublicRsvpReminderManager(team, user)) return true;
  if (Array.isArray(user.coachOf) && user.coachOf.map(compactString).includes(compactString(team.id))) return true;
  return false;
}

type GameReplayManagerAccessLevel = 'full' | 'selected';

function markDelegatedTeamContext(team: unknown): Record<string, unknown> | null {
  if (!team || typeof team !== 'object' || Array.isArray(team)) return null;
  return { ...(team as Record<string, unknown>), isDelegatedTeamContext: true };
}

function getGameReplayManagerAccessLevel(team: any, user: AuthUser | null): GameReplayManagerAccessLevel | null {
  if (!team || !user?.uid) return null;
  if (isPublicRsvpReminderManager(team, user)) return 'full';
  if (team.isDelegatedTeamContext === true && team?.delegatedAccess?.full === true) return 'full';
  const permission = team?.teamPermissions?.videography;
  if (permission?.mode !== 'selected') return null;
  const memberIds = Array.isArray(permission.memberIds)
    ? permission.memberIds.map(compactString).filter(Boolean)
    : [];
  return memberIds.includes(user.uid) ? 'selected' : null;
}

function canManageGameReplayVideo(team: any, user: AuthUser | null) {
  return getGameReplayManagerAccessLevel(team, user) !== null;
}

type StaffTeamsLoadResult = {
  teams: any[];
  isPartial: boolean;
  verifiedByHttp?: boolean;
  httpAttempted?: boolean;
};

// Share only pending work for the same auth snapshot. A cache clear (including
// team creation) or a replacement user must start a new request, even for the
// same uid. Never keep a settled result as evidence of access.
function sharePendingStaffLoad(loader: (user: AuthUser) => Promise<StaffTeamsLoadResult>) {
  const pending = new WeakMap<AuthUser, { token: string; promise: Promise<StaffTeamsLoadResult> }>();
  return (user: AuthUser, force: boolean) => {
    const token = getStaffDiscoveryToken(user);
    const current = pending.get(user);
    if (!force && current?.token === token) return current.promise;
    const promise = loader(user).finally(() => {
      if (pending.get(user)?.promise === promise) pending.delete(user);
    });
    pending.set(user, { token, promise });
    return promise;
  };
}

const verifyStaffTeams = sharePendingStaffLoad(() => loadStaffTeamsFromRestWithRetry(isNativeRuntime() ? 1 : 2));

async function loadStaffTeamsFromRest(): Promise<StaffTeamsLoadResult> {
  const result = await loadManagedTeamsFromNativeCallable({ timeoutMs: staffTeamDiscoveryTimeoutMs });
  return {
    // The callable already applies the server-side ownership, admin, and coach
    // checks; its serialized team profiles intentionally omit some of those fields.
    teams: result.teams.filter((team: any) => team?.id && isTeamActive(team)),
    isPartial: result.isPartial,
    verifiedByHttp: true,
    httpAttempted: true
  };
}

async function loadStaffTeamsFromRestWithRetry(maxAttempts: number): Promise<StaffTeamsLoadResult> {
  let lastError: unknown = new Error('Managed team verification failed.');
  let lastPartialResult: StaffTeamsLoadResult | null = null;
  const partialTeamsById = new Map<string, any>();
  for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt += 1) {
    try {
      const result = await loadStaffTeamsFromRest();
      if (!result.isPartial) return result;
      result.teams.forEach((team: any) => partialTeamsById.set(team.id, team));
      lastPartialResult = result;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastPartialResult) {
    return { ...lastPartialResult, teams: [...partialTeamsById.values()] };
  }
  throw lastError;
}

async function loadStaffTeams(user: AuthUser, profile?: Promise<Record<string, unknown> | null>): Promise<StaffTeamsLoadResult> {
  const coachTeamIds = Array.isArray(user.coachOf) ? user.coachOf.map(compactString).filter(Boolean) : [];
  const timers = getTimerScope();
  let httpHedgeTimer: ReturnType<typeof setTimeout> | undefined;
  let httpHedgePromise: Promise<StaffTeamsLoadResult> | null = null;
  const startHttpHedge = () => {
    if (!httpHedgePromise) httpHedgePromise = loadStaffTeamsFromRest();
    return httpHedgePromise;
  };
  const cancelHttpHedge = () => {
    if (httpHedgeTimer !== undefined) timers.clearTimeout(httpHedgeTimer);
    httpHedgeTimer = undefined;
  };
  // Only a complete authenticated response covering all known coach links
  // can finish discovery early. Otherwise preserve the SDK/HTTP union below.
  const earlyHttp = new Promise<StaffTeamsLoadResult>((resolve) => {
    if (isNativeRuntime()) return;
    httpHedgeTimer = timers.setTimeout(() => {
      httpHedgeTimer = undefined;
      void startHttpHedge().then(async (result) => {
        if (result.isPartial || !result.teams.length) return;
        const profileLinks = (await profile)?.coachOf;
        const required = Array.isArray(profileLinks)
          ? [...coachTeamIds, ...profileLinks.map(compactString).filter(Boolean)]
          : coachTeamIds;
        const ids = new Set(result.teams.map((team) => team.id));
        if (required.every((id) => ids.has(id))) resolve(result);
      }).catch(() => { /* SDK can still succeed. */ });
    }, staffTeamHttpHedgeDelayMs);
  });
  try {
    const sdk = Promise.resolve(getStaffTeams({
      userId: user.uid,
      email: user.email,
      coachTeamIds
    }));
    const first = await withTimeout(Promise.race([
      sdk.then((result) => ({ sdk: result })),
      earlyHttp.then((result) => ({ http: result }))
    ]), 'staff teams', staffTeamDiscoveryTimeoutMs);
    if ('http' in first) return first.http;
    const staffTeamResult = first.sdk;
    const teamsById = new Map<string, any>();
    staffTeamResult.teams.filter(Boolean).forEach((team: any) => {
      if (team?.id && isTeamActive(team)) teamsById.set(team.id, team);
    });
    const pendingHttpHedge = httpHedgePromise as Promise<StaffTeamsLoadResult> | null;
    if (pendingHttpHedge) {
      try {
        const httpResult = await pendingHttpHedge;
        httpResult.teams.forEach((team: any) => {
          const teamId = compactString(team?.id);
          if (teamId) teamsById.set(teamId, team);
        });
        return {
          teams: [...teamsById.values()],
          isPartial: httpResult.isPartial,
          verifiedByHttp: true,
          httpAttempted: true
        };
      } catch {
        // Preserve the successful SDK projection and let the caller's existing
        // authoritative verification path retry the failed HTTP transport.
      }
    }
    return {
      teams: [...teamsById.values()],
      isPartial: staffTeamResult.isPartial,
      verifiedByHttp: false,
      httpAttempted: false
    };
  } catch (error) {
    // The SDK callable and the authenticated HTTP callable reach the same
    // server-authorized listManagedTeams function. Keep the HTTP transport as
    // a web fallback too: a transient SDK/App Check transport failure must not
    // erase an otherwise valid staff team from the chooser.
    logScheduleWarning('Falling back to authenticated HTTP for staff teams.', 'staff-team-callable-fallback', error, {
      fallback: 'authenticated-http'
    });
    try {
      return await startHttpHedge();
    } catch {
      return { teams: [], isPartial: true, verifiedByHttp: false, httpAttempted: true };
    }
  } finally {
    cancelHttpHedge();
  }
}

async function saveTeamCalendarUrls(teamId: string, calendarUrls: string[]) {
  if (isNativeRuntime()) {
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}`, { calendarUrls });
    return;
  }
  await updateTeam(teamId, { calendarUrls });
}


export type ScheduleImportNormalizedRow = {
  rowNumber?: number;
  eventType: 'game' | 'practice';
  startsAt: string;
  endsAt?: string | null;
  opponent?: string | null;
  title?: string | null;
  location?: string | null;
  arrivalTime?: string | null;
  isHome?: boolean | null;
  notes?: string | null;
  importBatch?: {
    batchId: string;
    totalCount: number;
    rowNumber: number;
    importedAt?: string | null;
    importedBy?: string | null;
    actionId?: string | null;
  } | null;
};

export type ScheduleGameFormInput = {
  opponent: string;
  startDate: Date;
  endDate?: Date | null;
  location?: string | null;
  arrivalTime?: Date | null;
  isHome?: boolean | null;
  notes?: string | null;
  statTrackerConfigId?: string | null;
  competitionType?: string | null;
  countsTowardSeasonRecord?: boolean;
  opponentTeamId?: string | null;
  opponentTeamName?: string | null;
  opponentTeamPhoto?: string | null;
};

export type ScheduleGameUpdateOptions = {
  preservePinnedDiamondFields?: boolean;
};

export type ScheduleTournamentGameFormInput = ScheduleGameFormInput;

export type ScheduleTournamentCreateFormInput = {
  divisionName: string;
  bracketName: string;
  roundName: string;
  poolName?: string | null;
  games: ScheduleTournamentGameFormInput[];
};

export type ScheduleTournamentMetadataInput = Pick<ScheduleTournamentCreateFormInput, 'divisionName' | 'bracketName' | 'roundName' | 'poolName'>;

export class TournamentBlockPartialSaveError extends Error {
  readonly createdIds: string[];
  readonly totalGames: number;
  readonly failedGameNumber: number;
  readonly cause: unknown;

  constructor(createdIds: string[], totalGames: number, failedGameNumber: number, cause: unknown) {
    super(`Tournament block was only partially created: ${createdIds.length} of ${totalGames} games were saved. Refresh Schedule before retrying to avoid duplicate games.`);
    this.name = 'TournamentBlockPartialSaveError';
    this.createdIds = [...createdIds];
    this.totalGames = totalGames;
    this.failedGameNumber = failedGameNumber;
    this.cause = cause;
  }
}

export type ScheduleStatTrackerConfigOption = {
  id: string;
  name: string;
  baseType?: string | null;
  isBasketball?: boolean;
  columns?: string[];
  statDefinitions?: Array<{ id?: string; label?: string; acronym?: string; scope?: string; visibility?: string }>;
};

function normalizeScheduleImportBatch(input: ScheduleImportNormalizedRow['importBatch']) {
  const batchId = compactString(input?.batchId);
  const totalCount = Math.max(0, Number.parseInt(String(input?.totalCount ?? 0), 10) || 0);
  const rowNumber = Math.max(0, Number.parseInt(String(input?.rowNumber ?? 0), 10) || 0);
  if (!batchId || totalCount <= 0 || rowNumber <= 0) {
    return null;
  }
  const actionId = compactString(input?.actionId);
  return {
    batchId,
    totalCount,
    rowNumber,
    importedAt: compactString(input?.importedAt) || new Date().toISOString(),
    importedBy: compactString(input?.importedBy) || null,
    ...(actionId ? { actionId } : {})
  };
}

function requireScheduleImportStaff(teamId: string, user: AuthUser | null) {
  if (!user?.uid) {
    throw new Error('You need to sign in before importing schedule rows.');
  }
  return loadTeam(teamId).then((team) => {
    const teamWithId = team ? { ...team, id: team.id || teamId } : null;
    if (!teamWithId || !isTeamStaff(teamWithId, user)) {
      throw new Error('You do not have permission to manage this team schedule.');
    }
    return teamWithId;
  });
}

async function requireGameReplayManager(teamId: string, gameId: string, user: AuthUser | null) {
  if (!user?.uid) {
    throw new Error('Sign in before managing a game replay.');
  }

  // The server projection is authoritative for selected videographers, while
  // the direct team read preserves the established full-manager path if the
  // callable transport is temporarily unavailable.
  const [delegatedResult, teamResult] = await Promise.allSettled([
    getDelegatedTeamContext(teamId, gameId),
    loadTeam(teamId)
  ]);
  const delegatedTeam = delegatedResult.status === 'fulfilled'
    ? markDelegatedTeamContext(delegatedResult.value)
    : null;
  const team = teamResult.status === 'fulfilled' ? teamResult.value : null;
  const teamWithId = team ? { ...team, id: team.id || teamId, isDelegatedTeamContext: false } : null;
  const candidates = [teamWithId, delegatedTeam && compactString(delegatedTeam.id) === teamId ? delegatedTeam : null]
    .filter(Boolean);
  for (const accessLevel of ['full', 'selected'] as const) {
    const authorizedTeam = candidates.find((candidate) => getGameReplayManagerAccessLevel(candidate, user) === accessLevel);
    if (authorizedTeam) return { team: authorizedTeam, accessLevel };
  }
  throw new Error('You do not have permission to manage this game replay.');
}

function requireScheduleMaterializationManager(teamId: string, user: AuthUser | null) {
  if (!user?.uid) {
    throw new Error('You need to sign in before enabling RSVP for an imported event.');
  }
  return loadTeam(teamId).then((team) => {
    const teamWithId = team ? { ...team, id: team.id || teamId } : null;
    if (!teamWithId || !isPublicRsvpReminderManager(teamWithId, user)) {
      throw new Error('You do not have permission to enable RSVP for this team schedule.');
    }
    return teamWithId;
  });
}

function parseScheduleImportDate(value: string | null | undefined, label: string) {
  const date = new Date(String(value || ''));
  if (Number.isNaN(date.getTime())) {
    throw new Error(`${label} is invalid.`);
  }
  return date;
}

function buildScheduleImportGamePayload(row: ScheduleImportNormalizedRow, user: AuthUser) {
  const startDate = parseScheduleImportDate(row.startsAt, 'Start time');
  const importBatch = normalizeScheduleImportBatch(row.importBatch);
  return {
    type: 'game',
    date: startDate,
    end: row.endsAt ? parseScheduleImportDate(row.endsAt, 'End time') : null,
    opponent: compactString(row.opponent),
    title: null,
    location: compactString(row.location),
    isHome: row.isHome === null || row.isHome === undefined ? null : row.isHome === true,
    arrivalTime: row.arrivalTime ? parseScheduleImportDate(row.arrivalTime, 'Arrival time') : null,
    notes: compactString(row.notes),
    assignments: [],
    status: 'scheduled',
    homeScore: 0,
    awayScore: 0,
    competitionType: 'league',
    countsTowardSeasonRecord: true,
    statTrackerConfigId: null,
    createdBy: user.uid,
    ...(importBatch ? { importBatch } : {})
  };
}

function parseScheduleGameFormDate(value: Date | string | number | null | undefined, label: string) {
  const date = value instanceof Date ? new Date(value) : new Date(value || '');
  if (Number.isNaN(date.getTime())) {
    throw new Error(`${label} is invalid.`);
  }
  return date;
}

function buildScheduledGamePayload(input: ScheduleGameFormInput, user: AuthUser) {
  const opponent = compactString(input.opponent);
  if (!opponent) throw new Error('Games require an opponent.');
  const startDate = parseScheduleGameFormDate(input.startDate, 'Game start time');
  const endDate = input.endDate ? parseScheduleGameFormDate(input.endDate, 'Game end time') : null;
  const arrivalTime = input.arrivalTime ? parseScheduleGameFormDate(input.arrivalTime, 'Arrival time') : null;
  if (endDate && endDate.getTime() <= startDate.getTime()) {
    throw new Error('Game end time must be after the start time.');
  }
  return {
    type: 'game',
    date: startDate,
    end: endDate,
    opponent,
    title: null,
    location: compactString(input.location),
    isHome: input.isHome === null || input.isHome === undefined ? null : input.isHome === true,
    arrivalTime,
    notes: compactString(input.notes),
    assignments: [],
    status: 'scheduled',
    homeScore: 0,
    awayScore: 0,
    competitionType: compactString(input.competitionType) || 'league',
    countsTowardSeasonRecord: input.countsTowardSeasonRecord === false ? false : true,
    statTrackerConfigId: compactString(input.statTrackerConfigId) || null,
    opponentTeamId: compactString(input.opponentTeamId) || null,
    opponentTeamName: compactString(input.opponentTeamName) || null,
    opponentTeamPhoto: compactString(input.opponentTeamPhoto) || null,
    createdBy: user.uid
  };
}

function buildScheduledTournamentMetadata(input: ScheduleTournamentMetadataInput) {
  const divisionName = compactString(input.divisionName);
  const bracketName = compactString(input.bracketName);
  const roundName = compactString(input.roundName);
  const poolName = compactString(input.poolName);
  if (!divisionName || !bracketName || !roundName) {
    throw new Error('Tournament blocks require division, bracket, and round names.');
  }
  return {
    divisionName,
    bracketName,
    roundName,
    ...(poolName ? { poolName } : {})
  };
}

export function buildSingleGameTournamentLegacySchedulePayload(
  game: ScheduleTournamentGameFormInput,
  tournamentMetadata: ScheduleTournamentMetadataInput,
  user: AuthUser
) {
  const tournament = buildScheduledTournamentMetadata(tournamentMetadata);
  const payload = buildScheduledGamePayload({
    ...game,
    competitionType: 'tournament'
  }, user);

  return buildSingleLegacyTournamentGameDocument([payload], tournament);
}

function buildScheduledGameUpdatePayload(input: ScheduleGameFormInput, user: AuthUser, options: ScheduleGameUpdateOptions = {}) {
  const { assignments, status, homeScore, awayScore, createdBy, ...payload } = buildScheduledGamePayload(input, user) as Record<string, unknown>;
  void assignments;
  void status;
  void homeScore;
  void awayScore;
  void createdBy;
  const updatePayload: Record<string, unknown> = {
    ...payload,
    updatedAt: new Date(),
    updatedBy: user.uid
  };
  if (options.preservePinnedDiamondFields === true) {
    delete updatePayload.isHome;
    delete updatePayload.statTrackerConfigId;
    delete updatePayload.opponentTeamId;
  }
  return updatePayload;
}

function buildScheduleImportPracticePayload(row: ScheduleImportNormalizedRow, user: AuthUser) {
  const startDate = parseScheduleImportDate(row.startsAt, 'Start time');
  const importBatch = normalizeScheduleImportBatch(row.importBatch);
  return {
    type: 'practice',
    title: compactString(row.title) || 'Practice',
    date: startDate,
    end: row.endsAt ? parseScheduleImportDate(row.endsAt, 'End time') : null,
    opponent: null,
    location: compactString(row.location),
    arrivalTime: row.arrivalTime ? parseScheduleImportDate(row.arrivalTime, 'Arrival time') : null,
    notes: compactString(row.notes),
    status: 'scheduled',
    homeScore: null,
    awayScore: null,
    statTrackerConfigId: null,
    createdBy: user.uid,
    ...(importBatch ? { importBatch } : {})
  };
}

export type PracticeRecurrenceFormInput = {
  isRecurring: boolean;
  freq?: 'weekly' | 'daily';
  interval?: number;
  byDays?: string[];
  endType?: 'never' | 'until' | 'count';
  untilValue?: string;
  countValue?: number;
};

export type SchedulePracticeFormInput = {
  title: string;
  startDate: Date;
  endDate: Date;
  timeZone?: string | null;
  location?: string | null;
  notes?: string | null;
  scheduleNotifications?: Record<string, unknown> | null;
  recurrence?: PracticeRecurrenceFormInput | null;
};

export type SchedulePracticeEditScope = 'series' | 'occurrence';

export type UpdateScheduledPracticeOptions = {
  eventId: string;
  seriesId?: string | null;
  scope?: SchedulePracticeEditScope;
  instanceDate?: string | null;
};

async function readScheduleStatTrackerConfigOptions(
  normalizedTeamId: string,
  options: { limit?: number } = {}
): Promise<ScheduleStatTrackerConfigOption[]> {
  const boundedOptions = options.limit ? { limit: options.limit } : undefined;
  const configs = await readWithNativeFallback(
    `schedule stat tracker configs ${normalizedTeamId}`,
    () => Promise.resolve(boundedOptions
      ? getConfigs(normalizedTeamId, boundedOptions)
      : getConfigs(normalizedTeamId)),
    () => nativeListCollection(
      `teams/${encodeURIComponent(normalizedTeamId)}/statTrackerConfigs`,
      options.limit ? { pageSize: options.limit, orderBy: 'name' } : {}
    )
  ).catch(() => []);
  return (Array.isArray(configs) ? configs : [])
    .map(scheduleTrackerOption)
    .filter((config) => config.id)
    .sort((first, second) => first.name.localeCompare(second.name));
}

function scheduleTrackerOption(config: any): ScheduleStatTrackerConfigOption {
  return {
    id: compactString(config?.id),
    name: compactString(config?.name) || compactString(config?.label) || compactString(config?.baseType) || 'Tracker config',
    baseType: compactString(config?.baseType) || null,
    isBasketball: config?.isBasketball === true || compactString(config?.baseType).toLowerCase() === 'basketball',
    columns: (Array.isArray(config?.columns) ? config.columns : [])
      .map((column: unknown) => compactString(column))
      .filter(Boolean),
    statDefinitions: (Array.isArray(config?.statDefinitions) ? config.statDefinitions : [])
      .map((definition: any) => ({
        id: compactString(definition?.id),
        label: compactString(definition?.label),
        acronym: compactString(definition?.acronym),
        scope: compactString(definition?.scope),
        visibility: compactString(definition?.visibility)
      }))
      .filter((definition: { id: string; label: string; acronym: string }) => definition.id || definition.label || definition.acronym)
  };
}

async function loadVerifiedTrackerInventory(teamId: string, uid: unknown, request: TrackerInventoryRequest): Promise<TrackerInventory> {
  const deadline = Date.now() + 15_000, caller = new AbortController();
  const { isCurrent, purpose } = request;
  trackerEvidence(purpose === 'single-create' && trackerId(teamId) && trackerId(uid) && isCurrent() === true);
  const session = capturePacketSession(uid);
  const sdk = session.sdk;
  trackerEvidence(sdk || (isNativeRuntime() && session.provider));
  const sdkToken = sdk ? sdk.getIdToken?.bind(sdk) : undefined;
  trackerEvidence(!sdk || sdkToken);
  const project = getProjectId(), teamPath = 'teams/' + teamId, profilePath = 'users/' + uid;
  const configPath = teamPath + '/statTrackerConfigs';
  const root = getFirestoreDocumentName('', project);
  const baseUrl = getFirestoreBaseUrl(project);
  const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

  const check = () => {
    trackerEvidence(isCurrent() === true && getProjectId() === project);
    if (sdk) trackerEvidence(firebaseAuth.currentUser === sdk && firebaseAuth.app === db.app);
  };
  const inventory = await runPacketOperation(session, { signal: caller.signal, deadline, check }, async op => {
    let admitted: ReturnType<typeof trackerCredential> | undefined;
    const readNativeToken = async (force: boolean) => {
      const token = await packetToken(session, force, op.check, op);
      const facts = trackerCredential(token, uid, project);
      trackerEvidence(!admitted || (facts.email === admitted.email && facts.verified === admitted.verified));
      return { token, facts };
    };
    const nativeRead = async (url: string, queryBody?: string) => {
      const send = async (force: boolean, before?: ReturnType<typeof trackerCredential>) => {
        const { token, facts } = await readNativeToken(force);
        trackerEvidence(!before || (facts.email === before.email && facts.verified === before.verified));
        const headers = await op.step(() => getGuardedPrimaryAppCheckHeaders({ Authorization: 'Bearer ' + token, ...(queryBody ? { 'Content-Type': 'application/json' } : {}) }, url, op.check));
        const response = await op.step(() => fetch(url, {
          method: queryBody ? 'POST' : 'GET', body: queryBody, headers, cache: 'no-store', redirect: 'error', signal: op.signal
        }));
        trackerEvidence(!response.redirected && response.url === url);
        return { response, token, facts };
      };
      let reply = await send(false);
      if (reply.response.status === 401) {
        // Even before admission, a resend cannot change the principal facts.
        reply = await send(true, reply.facts);
      }
      trackerEvidence(reply.response.status === 200);
      const body: unknown = await op.step(() => reply.response.json());
      return { body, facts: trackerCredential(reply.token, uid, project) };
    };
    const nativeDocument = async (path: string, parent: string, id: string) => {
      const { body, facts } = await nativeRead(baseUrl + '/' + encodePath(path));
      return { data: trackerData(trackerRestRow(body, root, parent), path, id), facts };
    };
    const sdkDocument = async (path: string, id: string) =>
      trackerData(await op.step(() => readTrackerDocument(path), true), path, id);

    const confirmTrackerStaff = async () => {
      const token = sdkToken ? await op.step(() => sdkToken(false), true) : null;
      if (sdkToken) trackerEvidence(typeof token === 'string');
      const facts = token === null ? null : trackerCredential(token, uid, project);
      const team = facts
        ? { data: await sdkDocument(teamPath, teamId), facts }
        : await nativeDocument(teamPath, 'teams', teamId);
      const sport = trackerTeam(team.data);
      trackerEvidence(isTeamActive(team.data));
      if (!sdk) admitted ??= team.facts;
      if (!trackerDirectStaff(team.data, uid, team.facts)) {
        const profile = sdk ? await sdkDocument(profilePath, uid) : (await nativeDocument(profilePath, 'users', uid)).data;
        trackerEvidence(profile.isAdmin === true);
      }
      if (sdkToken && token !== null) {
        trackerEvidence(await op.step(() => sdkToken(false), true) === token);
        trackerCredential(token, uid, project);
      } else await readNativeToken(false);
      return sport;
    };

    if (sdk) await op.step(waitForTrackerWrites, true);
    const sport = await confirmTrackerStaff();
    const limit = trackerInventoryLimit;
    const readNativeWindow = () => {
      let seen = 0;
      return listNativeFirestoreCollectionPages<TrackerInventoryRow>(encodePath(configPath), async relative => {
        const url = new URL(baseUrl + relative);
        url.searchParams.set('pageSize', String(limit - seen));
        const { body } = await nativeRead(url.href);
        const { documents, nextPageToken } = trackerRestPage(body, limit - seen);
        const page = documents.map(document => trackerRestRow(document, root, configPath));
        seen += page.length;
        return { documents: page, nextPageToken };
      }, { pageSize: limit, maxDocuments: limit, stopAfterDocumentCount: limit, maxPages: limit });
    };

    let rows: TrackerInventoryRow[];
    if (sdk) {
      await op.step(waitForTrackerWrites, true);
      rows = await op.step(() => readTrackerRows(configPath, limit), true);
    } else {
      rows = await readNativeWindow();
    }

    let lastId: string | undefined;
    for (const row of rows) {
      orderedTrackerId(lastId, row.id);
      trackerData(row, configPath + '/' + row.id, row.id);
      lastId = row.id;
    }
    if (sdk) {
      await op.step(waitForTrackerWrites, true);
      // Count predecessors at the cap so a shifted-in row cannot hide a local deletion.
      const last = rows.length === limit ? lastId : undefined;
      const count = await op.step(() => countTrackerRows(configPath, limit, last), true);
      trackerEvidence(count === (last === undefined ? rows.length : limit - 1));
    }

    let result: TrackerInventory | undefined;
    try {
      result = trackerOptions(rows.map(row => trackerOption(row, configPath)), sport);
    } catch (error) {
      // Only row-shape rejection permits the name-window fallback. Session,
      // transport and query-evidence failures above still fail the lookup.
      if (!request.includeNameWindow) throw error;
    }

    if (request.includeNameWindow && (!result || result.capped)) {
      let namedRows: TrackerInventoryRow[];
      if (sdk) {
        await op.step(waitForTrackerWrites, true);
        const window = await op.step(() => readTrackerNameWindow(configPath, limit), true);
        namedRows = window.rows;
        await op.step(waitForTrackerWrites, true);
        trackerEvidence(await op.step(window.count, true) === Math.min(namedRows.length, limit - 1));
      } else {
        // A single ordered query avoids stitching a named window across REST pages.
        const { body } = await nativeRead(baseUrl + '/' + encodePath(teamPath) + ':runQuery', JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'statTrackerConfigs' }],
            orderBy: [{ field: { fieldPath: 'name' }, direction: 'ASCENDING' }],
            limit
          }
        }));
        trackerEvidence(Array.isArray(body) && body.length > 0 && body.length <= limit + 1);
        namedRows = [];
        for (const [index, entry] of body.entries()) {
          trackerEvidence(entry && typeof entry.readTime === 'string' &&
            Object.keys(entry).every(key => key === 'document' || key === 'readTime' || key === 'done') &&
            (entry.done === undefined || (entry.done === true && index === body.length - 1)));
          if (entry.document !== undefined) namedRows.push(trackerRestRow(entry.document, root, configPath));
          else trackerEvidence(index === body.length - 1);
        }
        trackerEvidence(namedRows.length <= limit);
      }
      // This window preserves the ordinary picker's named choices but cannot
      // establish that the team has no configs or that these are all of them.
      trackerEvidence(namedRows.length || result);
      const namedIds = new Set<string>();
      const options = new Map(result?.options.map(option => [option.id, option]));
      for (const row of namedRows) {
        const data = trackerData(row, configPath + '/' + row.id, row.id);
        trackerEvidence(Object.prototype.hasOwnProperty.call(data, 'name') && !namedIds.has(row.id));
        namedIds.add(row.id);
        const { id, name, baseType, columns } = scheduleTrackerOption({ ...data, id: row.id });
        options.set(id, { id, name, baseType: baseType ?? null, columns: columns ?? [] });
      }
      const nameWindowOnly = !result;
      result = { ...trackerOptions([...options.values()], sport), nameWindowOnly };
    }
    trackerEvidence(result);
    trackerEvidence(await confirmTrackerStaff() === sport);
    op.check(!!sdk);
    return result;
  });
  check();
  assertPacketSession(session, !!sdk, true);
  trackerEvidence(Date.now() < deadline);
  return inventory;
}

export function loadScheduleStatTrackerConfigsForApp(teamId: string, user: AuthUser | null): Promise<ScheduleStatTrackerConfigOption[]>;
export function loadScheduleStatTrackerConfigsForApp(teamId: string, user: AuthUser | null, request: TrackerInventoryRequest): Promise<TrackerInventory>;
export async function loadScheduleStatTrackerConfigsForApp(
  teamId: string, user: AuthUser | null, request?: TrackerInventoryRequest
): Promise<ScheduleStatTrackerConfigOption[] | TrackerInventory> {
  if (request !== undefined) {
    try {
      return await loadVerifiedTrackerInventory(teamId, user?.uid, request);
    } catch {
      throw Error('Tracker inventory unavailable.');
    }
  }
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  return readScheduleStatTrackerConfigOptions(normalizedTeamId, { limit: MAX_SCHEDULE_TRACKER_CONFIG_OPTIONS });
}

export async function loadScorekeeperStatTrackerConfigsForApp(
  teamId: string,
  user: AuthUser | null,
  event: Pick<ParentScheduleEvent, 'teamId' | 'type' | 'isDbGame' | 'isCancelled' | 'canUpdateScore'> | null | undefined
): Promise<ScheduleStatTrackerConfigOption[]> {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  if (!user?.uid) throw new Error('You need to sign in before loading tracker setup.');
  const eventTeamId = compactString(event?.teamId);
  const canLoadForScorekeeping = Boolean(
    eventTeamId === normalizedTeamId
    && event?.type === 'game'
    && event.isDbGame
    && !event.isCancelled
    && event.canUpdateScore
  );
  if (!canLoadForScorekeeping) {
    throw new Error('You do not have permission to load tracker setup for this game.');
  }
  // Scorekeeping must retain access to the event's assigned config even when it
  // sorts beyond the bounded set used by schedule form dropdowns.
  return readScheduleStatTrackerConfigOptions(normalizedTeamId);
}

type ScheduledGameSaveOptions = {
  legacyPayload?: Record<string, unknown>;
  requireCreatedId?: boolean;
  timeoutLabel?: string;
};

export async function createScheduledGameForApp(
  teamId: string,
  input: ScheduleGameFormInput,
  user: AuthUser | null,
  options: ScheduledGameSaveOptions = {}
) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const payload = options.legacyPayload || buildScheduledGamePayload(input, user as AuthUser);

  let createdId = '';
  try {
    createdId = compactString(await withTimeout(Promise.resolve(addGame(normalizedTeamId, payload)), options.timeoutLabel || 'Scheduled game create'));
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST scheduled game create.', 'scheduled-game-create', error, { fallback: 'rest', teamId: normalizedTeamId });
    const doc = await nativeCreateDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games`, {
      ...payload,
      createdAt: new Date()
    });
    createdId = compactString(doc?.id);
  }
  if (options.requireCreatedId && !createdId) {
    throw new Error('Tournament game save failed because no game id was returned.');
  }
  invalidateParentScheduleCaches(user);
  return createdId;
}

export async function createScheduledTournamentBlockForApp(teamId: string, input: ScheduleTournamentCreateFormInput, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);

  const tournament = buildScheduledTournamentMetadata(input);
  const games = Array.isArray(input.games) ? input.games : [];
  if (!games.length) {
    throw new Error('Tournament blocks require at least one game.');
  }

  if (games.length === 1) {
    const legacyPayload = buildSingleGameTournamentLegacySchedulePayload(games[0], tournament, user as AuthUser);
    const createdId = await createScheduledGameForApp(normalizedTeamId, games[0], user, {
      legacyPayload,
      requireCreatedId: true,
      timeoutLabel: 'Scheduled tournament game create'
    });
    return [createdId];
  }

  // Normalize and validate every row before the first write. This prevents a
  // malformed later row from leaving a partially-created tournament block.
  const legacyPayloads = buildLegacyTournamentGameDocuments(games.map((game) => buildScheduledGamePayload({
    ...game,
    competitionType: 'tournament'
  }, user as AuthUser)), tournament);
  const createdIds: string[] = [];

  for (let index = 0; index < games.length; index += 1) {
    try {
      const createdId = await createScheduledGameForApp(normalizedTeamId, games[index], user, {
        legacyPayload: legacyPayloads[index],
        requireCreatedId: true,
        timeoutLabel: `Scheduled tournament game ${index + 1} create`
      });
      createdIds.push(createdId);
    } catch (error) {
      if (!createdIds.length) throw error;
      throw new TournamentBlockPartialSaveError(createdIds, games.length, index + 1, error);
    }
  }

  return createdIds;
}

export async function updateScheduledGameForApp(
  teamId: string,
  gameId: string,
  input: ScheduleGameFormInput,
  user: AuthUser | null,
  options: ScheduleGameUpdateOptions = {}
) {
  const normalizedTeamId = compactString(teamId);
  const normalizedGameId = compactString(gameId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  if (!normalizedGameId) throw new Error('Game is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const payload = buildScheduledGameUpdatePayload(input, user as AuthUser, options);

  try {
    await withTimeout(Promise.resolve(updateGame(normalizedTeamId, normalizedGameId, payload)), 'Scheduled game update');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST scheduled game update.', 'scheduled-game-update', error, { fallback: 'rest', teamId: normalizedTeamId, gameId: normalizedGameId });
    await nativePatchDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games/${encodeURIComponent(normalizedGameId)}`, payload);
  }
  invalidateParentScheduleCaches(user, { teamId: normalizedTeamId, id: normalizedGameId });
  return { updated: true, eventId: normalizedGameId };
}

class GameReplayPreconditionError extends Error {}

function toTimestampFingerprint(secondsValue: unknown, nanosecondsValue: unknown) {
  const seconds = Number(secondsValue);
  const nanoseconds = Number(nanosecondsValue);
  if (!Number.isSafeInteger(seconds)
    || !Number.isInteger(nanoseconds)
    || nanoseconds < 0
    || nanoseconds >= 1_000_000_000) {
    return null;
  }
  return { timestampSeconds: seconds, timestampNanoseconds: nanoseconds };
}

function toMillisecondTimestampFingerprint(milliseconds: number) {
  if (!Number.isFinite(milliseconds)) return { invalidTimestamp: String(milliseconds) };
  let seconds = Math.floor(milliseconds / 1000);
  let nanoseconds = Math.round((milliseconds - (seconds * 1000)) * 1_000_000);
  if (nanoseconds >= 1_000_000_000) {
    seconds += 1;
    nanoseconds -= 1_000_000_000;
  }
  return { timestampSeconds: seconds, timestampNanoseconds: nanoseconds };
}

function toReplayFingerprintValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return toMillisecondTimestampFingerprint(value.getTime());
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return ['number', 'NaN'];
    if (value === Number.POSITIVE_INFINITY) return ['number', 'Infinity'];
    if (value === Number.NEGATIVE_INFINITY) return ['number', '-Infinity'];
    if (Object.is(value, -0)) return ['number', '-0'];
    return ['number', value];
  }
  if (typeof value !== 'object') return String(value);

  const replayTimestamp = getReplayTimestampComponents(value);
  if (replayTimestamp) {
    return toTimestampFingerprint(replayTimestamp.seconds, replayTimestamp.nanoseconds);
  }

  const timestampValue = value as {
    seconds?: unknown;
    nanoseconds?: unknown;
    _seconds?: unknown;
    _nanoseconds?: unknown;
    toMillis?: () => unknown;
    toDate?: () => unknown;
  };
  const hasTimestampMethod = typeof timestampValue.toMillis === 'function'
    || typeof timestampValue.toDate === 'function';
  if (hasTimestampMethod) {
    const exactTimestamp = toTimestampFingerprint(
      timestampValue.seconds ?? timestampValue._seconds,
      timestampValue.nanoseconds ?? timestampValue._nanoseconds
    );
    if (exactTimestamp) return exactTimestamp;
  }
  if (typeof timestampValue.toMillis === 'function') {
    return toMillisecondTimestampFingerprint(Number(timestampValue.toMillis()));
  }
  if (typeof timestampValue.toDate === 'function') {
    const date = timestampValue.toDate();
    if (date instanceof Date) return toMillisecondTimestampFingerprint(date.getTime());
  }
  if (seen.has(value)) throw new Error('Replay metadata cannot contain a circular value.');
  seen.add(value);
  if (Array.isArray(value)) {
    const normalized = value.map((entry) => toReplayFingerprintValue(entry, seen));
    seen.delete(value);
    return normalized;
  }

  const normalized = Object.keys(value as Record<string, unknown>)
    .sort()
    .reduce<Record<string, unknown>>((result, key) => {
      const fieldValue = (value as Record<string, unknown>)[key];
      if (fieldValue !== undefined) result[key] = toReplayFingerprintValue(fieldValue, seen);
      return result;
    }, {});
  seen.delete(value);
  return normalized;
}

function getReplayArchiveFingerprint(value: unknown) {
  return JSON.stringify(toReplayFingerprintValue(value));
}

export function isSharedScheduleTarget(gameId: string, field: (key: string) => unknown) {
  const hasShareMarker = (value: unknown) => value !== null && value !== undefined && value !== '';
  return gameId.startsWith('shared_')
    || gameId.startsWith('sharedh_')
    || gameId.startsWith('shared::')
    || field('isSharedGame') === true
    || hasShareMarker(field('sharedGameId'))
    || hasShareMarker(field('sharedGamePath'))
    || hasShareMarker(field('_sharedGamePath'))
    || hasShareMarker(field('sharedScheduleId'))
    || hasShareMarker(field('sharedScheduleSourceTeamId'))
    || hasShareMarker(field('sharedScheduleOpponentTeamId'))
    || hasShareMarker(field('sharedScheduleOpponentGameId'));
}

async function persistGameReplayVideo(
  teamId: string,
  gameId: string,
  replayVideo: YouTubeReplayVideo | null,
  updatedAt: Date,
  expectedReplayState: ReplayArchiveState,
  managerAccessLevel: GameReplayManagerAccessLevel
) {
  const payload: Record<string, unknown> = { replayVideo, updatedAt };
  legacyReplayArchiveFieldNames.forEach((field) => {
    payload[field] = deleteField();
  });
  if (!replayVideo) payload.replayVideoFallbackDisabled = true;
  const unconfirmedError = (cause: unknown) => {
    const replayError = new Error('The replay update could not be confirmed. Refresh this game before trying again.');
    (replayError as Error & { cause?: unknown }).cause = cause;
    return replayError;
  };
  try {
    const gameRef = doc(db, `teams/${teamId}/games/${gameId}`);
    await withTimeout(runTransaction(db, async (transaction: any) => {
      const snapshot = await transaction.get(gameRef);
      if (!snapshot.exists()) {
        throw new GameReplayPreconditionError('This game is no longer available. Refresh Schedule and try again.');
      }
      const currentGame = snapshot.data() || {};
      if (isSharedScheduleTarget(gameId, key => currentGame[key])) {
        throw new GameReplayPreconditionError('Replay links must be managed from the original team game, not a shared schedule copy.');
      }
      const currentReplayState = getReplayArchiveState(currentGame);
      if (getReplayArchiveFingerprint(currentReplayState) !== getReplayArchiveFingerprint(expectedReplayState)) {
        throw new GameReplayPreconditionError('The linked replay changed since this game loaded. Refresh the game and review it before trying again.');
      }
      const isFinalLifecycle = isCompletedGameForReplay(currentGame);
      if (replayVideo && !isFinalLifecycle) {
        throw new GameReplayPreconditionError('Mark the game final before linking its replay.');
      }
      const hasRemovableReplay = hasReplayArchiveEvidence(currentReplayState)
        || (isFinalLifecycle && hasReplayVideoSourceEvidence({ ...currentGame, rawReplayState: currentReplayState }));
      if (!replayVideo && !hasRemovableReplay) {
        throw new GameReplayPreconditionError('This game no longer has a replay to remove. Refresh the game before trying again.');
      }
      if (!replayVideo && !isFinalLifecycle && managerAccessLevel !== 'full') {
        throw new GameReplayPreconditionError('Only a full team manager can remove a replay while this game is not final.');
      }
      transaction.set(gameRef, payload, { merge: true });
    }), 'Game replay update');
  } catch (error) {
    if (error instanceof GameReplayPreconditionError) throw error;
    throw unconfirmedError(error);
  }
}

export type GameReplayMutationOptions = {
  expectedReplayState?: ReplayArchiveState;
  title?: string;
};

export async function linkGameYouTubeReplayForApp(
  teamId: string,
  gameId: string,
  replayUrl: string,
  user: AuthUser | null,
  options: GameReplayMutationOptions = {}
) {
  const normalizedTeamId = compactString(teamId);
  const normalizedGameId = compactString(gameId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  if (!normalizedGameId) throw new Error('Game is required.');
  const normalizedReplay = normalizeYouTubeReplayUrl(replayUrl);
  if (!normalizedReplay) {
    throw new Error('Paste a complete YouTube video link. Channel and live-feed links cannot be used as a game replay.');
  }

  const managerAccess = await requireGameReplayManager(normalizedTeamId, normalizedGameId, user);

  const linkedAt = new Date();
  const normalizedTitle = compactString(options.title).replace(/\s+/g, ' ').slice(0, 120);
  const replayVideo: YouTubeReplayVideo = {
    ...normalizedReplay,
    ...(normalizedTitle ? { title: normalizedTitle } : {}),
    status: 'ready',
    linkedBy: user!.uid,
    linkedAt
  };
  await persistGameReplayVideo(
    normalizedTeamId,
    normalizedGameId,
    replayVideo,
    linkedAt,
    getReplayArchiveState(options.expectedReplayState),
    managerAccess.accessLevel
  );
  invalidateParentScheduleCaches(user, { teamId: normalizedTeamId, id: normalizedGameId });
  return replayVideo;
}

export async function removeGameReplayForApp(
  teamId: string,
  gameId: string,
  user: AuthUser | null,
  expectedReplayState: ReplayArchiveState = {}
) {
  const normalizedTeamId = compactString(teamId);
  const normalizedGameId = compactString(gameId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  if (!normalizedGameId) throw new Error('Game is required.');

  const managerAccess = await requireGameReplayManager(normalizedTeamId, normalizedGameId, user);

  const updatedAt = new Date();
  await persistGameReplayVideo(
    normalizedTeamId,
    normalizedGameId,
    null,
    updatedAt,
    getReplayArchiveState(expectedReplayState),
    managerAccess.accessLevel
  );
  invalidateParentScheduleCaches(user, { teamId: normalizedTeamId, id: normalizedGameId });
  return { removed: true, updatedAt };
}

function sanitizePracticeRecurrenceInput(input?: PracticeRecurrenceFormInput | null) {
  const byDays = Array.isArray(input?.byDays) ? input?.byDays.map((value) => compactString(value).toUpperCase()).filter(Boolean) : [];
  return {
    isRecurring: input?.isRecurring === true,
    freq: input?.freq === 'daily' ? 'daily' : 'weekly',
    interval: Math.max(1, Number(input?.interval || 1)),
    byDays,
    endType: input?.endType === 'until' || input?.endType === 'count' ? input.endType : 'never',
    untilValue: compactString(input?.untilValue),
    countValue: Math.max(1, Number(input?.countValue || 10))
  };
}

function buildScheduledPracticePayload(input: SchedulePracticeFormInput, user: AuthUser, options?: {
  editingPracticeId?: string | null;
  editingSeriesId?: string | null;
}) {
  const title = compactString(input.title) || 'Practice';
  const startDate = new Date(input.startDate);
  const endDate = new Date(input.endDate);
  if (Number.isNaN(startDate.getTime())) throw new Error('Practice start time is invalid.');
  if (Number.isNaN(endDate.getTime())) throw new Error('Practice end time is invalid.');
  if (endDate.getTime() <= startDate.getTime()) throw new Error('Practice end time must be after the start time.');

  const practiceData: Record<string, unknown> = {
    type: 'practice',
    title,
    date: startDate,
    end: endDate,
    opponent: null,
    location: compactString(input.location),
    notes: compactString(input.notes),
    scheduleNotifications: input.scheduleNotifications || {},
    status: 'scheduled',
    homeScore: null,
    awayScore: null,
    statTrackerConfigId: null,
    createdBy: user.uid
  };

  const recurrence = sanitizePracticeRecurrenceInput(input.recurrence);
  applyPracticeRecurrenceFields({
    practiceData,
    isRecurring: recurrence.isRecurring,
    editingPracticeId: options?.editingPracticeId || null,
    editingSeriesId: options?.editingSeriesId || null,
    recurrenceConfig: recurrence,
    startDate,
    endDate,
    timeZone: compactString(input.timeZone) || Intl.DateTimeFormat().resolvedOptions().timeZone,
    Timestamp,
    deleteField,
    generateSeriesId
  });

  return practiceData;
}

function buildNativePracticePatchPayload(input: SchedulePracticeFormInput, user: AuthUser, options?: { editingPracticeId?: string | null; editingSeriesId?: string | null }) {
  const payload = buildScheduledPracticePayload(input, user, options) as Record<string, unknown>;
  const recurrence = sanitizePracticeRecurrenceInput(input.recurrence);
  const recurrenceFieldNames = ['isSeriesMaster', 'recurrence', 'seriesId', 'startTime', 'endTime', 'endDayOffset', 'exDates', 'overrides'];
  Object.keys(payload).forEach((key) => {
    if (payload[key] === undefined || (options?.editingPracticeId && !recurrence.isRecurring && recurrenceFieldNames.includes(key))) {
      payload[key] = nativeDeleteFieldSentinel;
    }
  });
  return payload;
}

function buildOccurrenceOverridePayload(input: SchedulePracticeFormInput) {
  const title = compactString(input.title) || 'Practice';
  const startDate = new Date(input.startDate);
  const endDate = new Date(input.endDate);
  if (Number.isNaN(startDate.getTime())) throw new Error('Practice start time is invalid.');
  if (Number.isNaN(endDate.getTime())) throw new Error('Practice end time is invalid.');
  if (endDate.getTime() <= startDate.getTime()) throw new Error('Practice end time must be after the start time.');
  const startDay = new Date(startDate);
  const endDay = new Date(endDate);
  startDay.setHours(0, 0, 0, 0);
  endDay.setHours(0, 0, 0, 0);
  return {
    title,
    startTime: startDate.toTimeString().slice(0, 5),
    endTime: endDate.toTimeString().slice(0, 5),
    endDayOffset: Math.max(0, Math.round((endDay.getTime() - startDay.getTime()) / 86400000)),
    location: compactString(input.location),
    notes: compactString(input.notes)
  };
}

export async function createScheduledPracticeForApp(teamId: string, input: SchedulePracticeFormInput, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const payload = buildScheduledPracticePayload(input, user as AuthUser);

  try {
    const createdId = await withTimeout(Promise.resolve(addPractice(normalizedTeamId, payload)), 'Scheduled practice create');
    invalidateParentScheduleCaches(user);
    return createdId;
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST scheduled practice create.', 'scheduled-practice-create', error, { fallback: 'rest', teamId: normalizedTeamId });
    const doc = await nativeCreateDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games`, {
      ...buildNativePracticePatchPayload(input, user as AuthUser),
      createdAt: new Date()
    });
    invalidateParentScheduleCaches(user);
    return doc?.id || '';
  }
}

export async function updateScheduledPracticeForApp(teamId: string, input: SchedulePracticeFormInput, user: AuthUser | null, options: UpdateScheduledPracticeOptions) {
  const normalizedTeamId = compactString(teamId);
  const normalizedEventId = compactString(options?.eventId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  if (!normalizedEventId) throw new Error('Practice is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const scope = options?.scope === 'occurrence' ? 'occurrence' : 'series';
  const occurrence = scope === 'occurrence'
    ? (options?.instanceDate ? { masterId: normalizedEventId, instanceDate: compactString(options.instanceDate) } : parseRecurringPracticeOccurrenceId(normalizedEventId))
    : null;

  if (scope === 'occurrence') {
    if (!occurrence?.masterId || !occurrence?.instanceDate) throw new Error('A recurring practice occurrence is required.');
    const payload = buildOccurrenceOverridePayload(input);
    try {
      await withTimeout(Promise.resolve(updateOccurrence(normalizedTeamId, occurrence.masterId, occurrence.instanceDate, payload)), 'Scheduled practice occurrence update');
    } catch (error) {
      if (!isNativeRuntime()) throw error;
      logScheduleWarning('Falling back to REST scheduled practice occurrence update.', 'scheduled-practice-occurrence-update', error, { fallback: 'rest', teamId: normalizedTeamId, masterId: occurrence.masterId, instanceDate: occurrence.instanceDate });
      const dotPayload = Object.keys(payload).reduce<Record<string, unknown>>((acc, key) => {
        acc[`overrides.${occurrence.instanceDate}.${key}`] = payload[key as keyof typeof payload];
        return acc;
      }, {});
      await nativePatchDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games/${encodeURIComponent(occurrence.masterId)}`, {
        ...dotPayload,
        updatedAt: new Date(),
        updatedBy: (user as AuthUser).uid
      });
    }
    invalidateParentScheduleCaches(user);
    return { updated: true, scope, eventId: occurrence.masterId, instanceDate: occurrence.instanceDate };
  }

  const payload = buildScheduledPracticePayload(input, user as AuthUser, {
    editingPracticeId: normalizedEventId,
    editingSeriesId: options?.seriesId || null
  });
  try {
    await withTimeout(Promise.resolve(updateEvent(normalizedTeamId, normalizedEventId, payload)), 'Scheduled practice series update');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST scheduled practice series update.', 'scheduled-practice-series-update', error, { fallback: 'rest', teamId: normalizedTeamId, eventId: normalizedEventId });
    await nativePatchDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games/${encodeURIComponent(normalizedEventId)}`, {
      ...buildNativePracticePatchPayload(input, user as AuthUser, {
        editingPracticeId: normalizedEventId,
        editingSeriesId: options?.seriesId || null
      }),
      updatedAt: new Date(),
      updatedBy: (user as AuthUser).uid
    });
  }
  invalidateParentScheduleCaches(user);
  return { updated: true, scope, eventId: normalizedEventId };
}

export async function revertScheduledPracticeOccurrenceForApp(teamId: string, eventId: string, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const occurrence = parseRecurringPracticeOccurrenceId(eventId);
  if (!occurrence) throw new Error('A recurring practice occurrence is required.');

  try {
    await withTimeout(Promise.resolve(clearOccurrenceOverride(normalizedTeamId, occurrence.masterId, occurrence.instanceDate)), 'Scheduled practice occurrence revert');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST scheduled practice occurrence revert.', 'scheduled-practice-occurrence-revert', error, { fallback: 'rest', teamId: normalizedTeamId, masterId: occurrence.masterId, instanceDate: occurrence.instanceDate });
    await nativePatchDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games/${encodeURIComponent(occurrence.masterId)}`, {
      [`overrides.${occurrence.instanceDate}`]: nativeDeleteFieldSentinel,
      updatedAt: new Date(),
      updatedBy: (user as AuthUser).uid
    });
  }
  invalidateParentScheduleCaches(user);
  return { reverted: true, eventId: occurrence.masterId, instanceDate: occurrence.instanceDate };
}

export async function loadScheduledPracticeSeriesForEdit(teamId: string, eventId: string, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const occurrence = parseRecurringPracticeOccurrenceId(eventId);
  const sourceEventId = occurrence?.masterId || compactString(eventId);
  if (!sourceEventId) throw new Error('Practice is required.');

  const game = await readWithNativeFallback(
    `scheduled practice master ${sourceEventId}`,
    () => Promise.resolve(getGame(normalizedTeamId, sourceEventId)),
    () => nativeGetDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games/${encodeURIComponent(sourceEventId)}`)
  );
  if (!game || game.type !== 'practice') throw new Error('Practice series not found.');

  const startDate = toEventDate(game.date) || new Date();
  const endDate = toEventDate(game.end) || new Date(startDate.getTime() + 90 * 60000);
  const recurrence = sanitizePracticeRecurrenceInput({
    isRecurring: Boolean(game.isSeriesMaster && game.recurrence),
    freq: game.recurrence?.freq,
    interval: game.recurrence?.interval,
    byDays: Array.isArray(game.recurrence?.byDays) ? game.recurrence.byDays : [],
    endType: game.recurrence?.until ? 'until' : (game.recurrence?.count ? 'count' : 'never'),
    untilValue: game.recurrence?.until ? (normalizeScheduleDate(game.recurrence.until)?.toISOString().slice(0, 10) || '') : '',
    countValue: Number(game.recurrence?.count || 10)
  });

  return {
    eventId: sourceEventId,
    seriesId: compactString(game.seriesId) || null,
    input: {
      title: compactString(game.title) || 'Practice',
      startDate,
      endDate,
      location: compactString(game.location),
      notes: compactString(game.notes),
      scheduleNotifications: game.scheduleNotifications && typeof game.scheduleNotifications === 'object' ? game.scheduleNotifications : {},
      recurrence
    } as SchedulePracticeFormInput
  };
}

export async function createScheduleImportGame(teamId: string, row: ScheduleImportNormalizedRow, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const payload = buildScheduleImportGamePayload(row, user as AuthUser);
  if (!payload.opponent) throw new Error('Game rows require an opponent.');
  const actionId = compactString(payload.importBatch?.actionId);
  if (actionId) {
    const createdId = await createIdempotentScheduleImportEvent(
      normalizedTeamId,
      `${actionId}_event_${payload.importBatch?.rowNumber || 0}`,
      payload,
      actionId
    );
    invalidateParentScheduleCaches(user);
    return createdId;
  }

  try {
    const createdId = await withTimeout(Promise.resolve(addGame(normalizedTeamId, payload)), 'Schedule import game create');
    invalidateParentScheduleCaches(user);
    return createdId;
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST schedule import game create.', 'schedule-import-game-create', error, { fallback: 'rest', teamId: normalizedTeamId });
    const doc = await nativeCreateDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games`, {
      ...payload,
      createdAt: new Date()
    });
    invalidateParentScheduleCaches(user);
    return doc?.id || '';
  }
}

export async function finalizeScheduleImportBatch(teamId: string, batchId: string, totalCount: number, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  const normalizedBatchId = compactString(batchId);
  const safeTotalCount = Math.max(0, Number.parseInt(String(totalCount || 0), 10) || 0);
  if (!normalizedTeamId) throw new Error('Team is required.');
  if (!normalizedBatchId || safeTotalCount <= 0) return;
  await requireScheduleImportStaff(normalizedTeamId, user);

  await withTimeout(runTransaction(db, async (transaction: any) => {
    transaction.set(doc(db, `teams/${normalizedTeamId}/scheduleImportNotificationBatches/${normalizedBatchId}`), {
      batchId: normalizedBatchId,
      totalCount: safeTotalCount,
      importCompletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      finalizedBy: user?.uid || null
    }, { merge: true });
  }), 'Schedule import batch finalize');
}

export async function createScheduleImportPractice(teamId: string, row: ScheduleImportNormalizedRow, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) throw new Error('Team is required.');
  await requireScheduleImportStaff(normalizedTeamId, user);
  const payload = buildScheduleImportPracticePayload(row, user as AuthUser);
  const actionId = compactString(payload.importBatch?.actionId);
  if (actionId) {
    const createdId = await createIdempotentScheduleImportEvent(
      normalizedTeamId,
      `${actionId}_event_${payload.importBatch?.rowNumber || 0}`,
      payload,
      actionId
    );
    invalidateParentScheduleCaches(user);
    return createdId;
  }

  try {
    const createdId = await withTimeout(Promise.resolve(addPractice(normalizedTeamId, payload)), 'Schedule import practice create');
    invalidateParentScheduleCaches(user);
    return createdId;
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST schedule import practice create.', 'schedule-import-practice-create', error, { fallback: 'rest', teamId: normalizedTeamId });
    const doc = await nativeCreateDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games`, {
      ...payload,
      createdAt: new Date()
    });
    invalidateParentScheduleCaches(user);
    return doc?.id || '';
  }
}

async function createIdempotentScheduleImportEvent(
  teamId: string,
  eventId: string,
  payload: Record<string, any>,
  actionId: string
) {
  const path = `teams/${teamId}/games/${eventId}`;
  const assertReusable = (existing: Record<string, any> | null | undefined) => {
    if (!existing) return;
    if (
      compactString(existing.importBatch?.actionId) !== actionId
      || Number(existing.importBatch?.rowNumber || 0) !== Number(payload.importBatch?.rowNumber || 0)
    ) {
      throw new Error('The deterministic schedule import row ID is already in use.');
    }
  };

  if (isNativeRuntime()) {
    const existing = await nativeGetDocument(path);
    if (existing) {
      assertReusable(existing);
      return eventId;
    }
    await nativePatchDocument(path, {
      ...payload,
      createdAt: new Date()
    });
    return eventId;
  }

  await withTimeout(runTransaction(db, async (transaction: any) => {
    const eventRef = doc(db, path);
    const snapshot = await transaction.get(eventRef);
    if (snapshot?.exists?.()) {
      assertReusable(typeof snapshot.data === 'function' ? snapshot.data() : null);
      return;
    }
    transaction.set(eventRef, {
      ...payload,
      createdAt: serverTimestamp()
    });
  }), 'Schedule import idempotent event create');
  return eventId;
}

async function getCalendarMaterializationDigest(teamId: string, calendarEventId: string, startsAt: Date) {
  if (!globalThis.crypto?.subtle) {
    throw new Error('This device cannot safely create a stable tracked event ID.');
  }
  const input = new TextEncoder().encode(`${teamId}:${calendarEventId}:${startsAt.toISOString()}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function enableRsvpForImportedCalendarEvent(event: ParentScheduleEvent, user: AuthUser | null) {
  const teamId = compactString(event.teamId);
  const calendarEventId = compactString(event.id);
  if (!teamId || !calendarEventId) throw new Error('The imported calendar event is missing its team or event ID.');
  if (event.isDbGame) throw new Error('RSVP is already enabled for this event.');
  if (event.isCancelled) throw new Error('RSVP cannot be enabled for a cancelled event.');
  if (!event.isImported || event.sourceType !== 'calendar') {
    throw new Error('Only imported calendar events can be converted to tracked events.');
  }
  if (!(event.date instanceof Date) || Number.isNaN(event.date.getTime())) {
    throw new Error('The imported calendar event has an invalid start time.');
  }
  const opponent = compactString(event.opponent);
  const title = compactString(event.title) || 'Practice';
  if (event.type === 'game' && !opponent) throw new Error('The imported game needs an opponent before RSVP can be enabled.');

  await requireScheduleMaterializationManager(teamId, user);
  const calendarOccurrenceId = getCalendarOccurrenceTrackingId(calendarEventId, event.date);
  const digest = await getCalendarMaterializationDigest(teamId, calendarEventId, event.date);
  const actionId = `calendar-materialize:${digest}`;
  const trackedEventId = `calendar_${digest}`;
  const importedAt = new Date().toISOString();
  const importBatch = {
    batchId: actionId,
    totalCount: 1,
    rowNumber: 1,
    importedAt,
    importedBy: user?.uid || null,
    actionId
  };
  const payload = {
    type: event.type,
    date: event.date,
    end: event.endDate || null,
    opponent: event.type === 'game' ? opponent : null,
    title: event.type === 'practice' ? title : null,
    location: compactString(event.location),
    isHome: event.type === 'game' ? (event.isHome ?? null) : null,
    arrivalTime: event.arrivalTime || null,
    notes: compactString(event.notes),
    assignments: [],
    status: 'scheduled',
    homeScore: event.type === 'game' ? 0 : null,
    awayScore: event.type === 'game' ? 0 : null,
    competitionType: event.type === 'game' ? (compactString(event.competitionType) || 'league') : null,
    countsTowardSeasonRecord: event.type === 'game' ? (event.countsTowardSeasonRecord ?? true) : null,
    statTrackerConfigId: null,
    calendarEventUid: calendarOccurrenceId,
    source: 'calendar',
    sourceMetadata: {
      sourceType: 'calendar',
      sourceLabel: compactString(event.sourceLabel) || 'Imported calendar'
    },
    importBatch,
    createdBy: user?.uid || null
  };

  await createIdempotentScheduleImportEvent(teamId, trackedEventId, payload, actionId);
  invalidateParentScheduleCaches(user);
  return trackedEventId;
}

export async function addTeamCalendarUrl(teamId: string, url: string, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) {
    throw new Error('Team is required.');
  }
  if (!user?.uid) {
    throw new Error('You need to sign in before adding a calendar.');
  }

  const validation = validateExternalCalendarUrl(url);
  if (!validation.valid) {
    throw new Error(validation.error || 'Enter a valid .ics calendar URL.');
  }

  const team = await loadTeam(normalizedTeamId);
  const teamWithId = team ? { ...team, id: team.id || normalizedTeamId } : null;
  if (!teamWithId || !isTeamStaff(teamWithId, user)) {
    throw new Error('You do not have permission to manage this team schedule.');
  }

  const existingUrls = Array.isArray(teamWithId.calendarUrls)
    ? teamWithId.calendarUrls.map(compactString).filter(Boolean)
    : [];
  if (existingUrls.includes(validation.url)) {
    return { calendarUrls: existingUrls, added: false };
  }

  const calendarUrls = [...existingUrls, validation.url];
  await saveTeamCalendarUrls(normalizedTeamId, calendarUrls);
  return { calendarUrls, added: true };
}

export async function removeTeamCalendarUrl(teamId: string, url: string, user: AuthUser | null) {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId) {
    throw new Error('Team is required.');
  }
  if (!user?.uid) {
    throw new Error('You need to sign in before removing a calendar.');
  }

  const normalizedUrl = compactString(url);
  if (!normalizedUrl) {
    throw new Error('Calendar URL is required.');
  }

  const team = await loadTeam(normalizedTeamId);
  const teamWithId = team ? { ...team, id: team.id || normalizedTeamId } : null;
  if (!teamWithId || !isTeamStaff(teamWithId, user)) {
    throw new Error('You do not have permission to manage this team schedule.');
  }

  const existingUrls = Array.isArray(teamWithId.calendarUrls)
    ? teamWithId.calendarUrls.map(compactString).filter(Boolean)
    : [];
  const calendarUrls = existingUrls.filter((calendarUrl: string) => calendarUrl !== normalizedUrl);
  if (calendarUrls.length === existingUrls.length) {
    return { calendarUrls: existingUrls, removed: false };
  }

  await saveTeamCalendarUrls(normalizedTeamId, calendarUrls);
  return { calendarUrls, removed: true };
}

async function loadPlayers(teamId: string) {
  return readWithNativeFallback(
    `players ${teamId}`,
    () => Promise.resolve(getPlayers(teamId, { includeInactive: true })),
    async () => {
      const documents = await listNativeFirestoreCollectionPages<NativeFirestoreDocument>(
        `teams/${encodeURIComponent(teamId)}/players`,
        nativeFirestoreRequest
      );
      return documents
        .map((document) => mapFirestoreDocument(document))
        .filter(Boolean) as FirestoreDocument[];
    }
  );
}

async function loadPlayer({ teamId, playerId, hasCanonicalKey }: ParentScopeLink): Promise<Record<string, unknown> | null> {
  return readWithNativeFallback(
    `player ${teamId}/${playerId}`,
    async () => {
      // Resolve a definitive denial before the native REST fallback can mask it.
      const snapshot = await getDoc(doc(db, 'teams', teamId, 'players', playerId))
        .catch((error: unknown) => handleParentPlayerReadError(error, hasCanonicalKey));
      if (snapshot === null) return null;
      const player = verifiedParentDocument(snapshot, playerId);
      return player && { ...player, id: playerId };
    },
    () => nativeGetDocument(`teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(playerId)}`)
  );
}

function normalizePlayerName(player: any) {
  return compactString(player?.name || player?.displayName || player?.playerName) || 'Player';
}

function normalizePlayerNumber(player: any) {
  return compactString(player?.number ?? player?.num ?? player?.jerseyNumber ?? player?.playerNumber ?? '');
}

function normalizePlayerPhotoUrl(player: any) {
  return compactString(player?.photoUrl || player?.photo);
}

function isActiveRosterPlayer(player: any) {
  return player?.active !== false && player?.archived !== true && (!player?.status || player.status === 'active');
}

async function loadAggregatedStats(teamId: string, gameId: string) {
  return readWithNativeFallback(
    `aggregated stats ${teamId}/${gameId}`,
    async () => {
      const snapshot = await getDocs(collection(db, `teams/${teamId}/games/${gameId}/aggregatedStats`));
      return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
    },
    () => nativeListCollection(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}/aggregatedStats`)
  );
}

function normalizeAggregatedStatTotals(stats: Record<string, unknown> = {}) {
  return Object.entries(stats).reduce<Record<string, number>>((totals, [key, value]) => {
    const normalizedKey = compactString(key).toLowerCase();
    if (!normalizedKey) return totals;
    totals[normalizedKey] = normalizeGameScoreValue(value);
    return totals;
  }, {});
}

export async function loadHomeScoringPlayers(teamId: string, gameId: string): Promise<ScheduleHomeScoringPlayer[]> {
  if (!teamId || !gameId) return [];
  const [players, statRows] = await Promise.all([
    loadPlayers(teamId),
    loadAggregatedStats(teamId, gameId).catch(() => [])
  ]);
  const statsByPlayerId = new Map((statRows || []).map((row: any) => [String(row.id || ''), row?.stats || {}]));
  return (Array.isArray(players) ? players : [])
    .filter(isActiveRosterPlayer)
    .map((player: any) => {
      const id = compactString(player?.id);
      if (!id) return null;
      const stats = normalizeAggregatedStatTotals((statsByPlayerId.get(id) || {}) as Record<string, unknown>);
      return {
        id,
        name: normalizePlayerName(player),
        number: normalizePlayerNumber(player),
        photoUrl: normalizePlayerPhotoUrl(player),
        points: normalizeGameScoreValue(stats.pts),
        fouls: normalizeGameScoreValue(stats.fouls),
        stats
      };
    })
    .filter(Boolean) as ScheduleHomeScoringPlayer[];
}

export async function loadOpponentScoringPlayers(teamId: string): Promise<ScheduleHomeScoringPlayer[]> {
  if (!teamId) return [];
  const players = await loadPlayers(teamId);
  return (Array.isArray(players) ? players : [])
    .filter(isActiveRosterPlayer)
    .map((player: any) => {
      const id = compactString(player?.id);
      if (!id) return null;
      return {
        id,
        name: normalizePlayerName(player),
        number: normalizePlayerNumber(player),
        photoUrl: normalizePlayerPhotoUrl(player),
        points: 0,
        fouls: 0,
        stats: {}
      };
    })
    .filter(Boolean) as ScheduleHomeScoringPlayer[];
}

export async function loadOpponentStatsForGame(teamId: string, gameId: string): Promise<Record<string, ScheduleOpponentStatsEntry>> {
  const normalizedTeamId = compactString(teamId);
  const normalizedGameId = compactString(gameId);
  if (!normalizedTeamId || !normalizedGameId) return {};

  const game = await readWithNativeFallback(
    `game opponent stats ${normalizedTeamId}/${normalizedGameId}`,
    () => Promise.resolve(getGame(normalizedTeamId, normalizedGameId)),
    () => nativeGetDocument(`teams/${encodeURIComponent(normalizedTeamId)}/games/${encodeURIComponent(normalizedGameId)}`)
  ).catch(() => null);
  const opponentStats = game && typeof game === 'object' ? (game as Record<string, unknown>).opponentStats : null;
  if (!opponentStats || typeof opponentStats !== 'object' || Array.isArray(opponentStats)) {
    return {};
  }

  return Object.entries(opponentStats).reduce<Record<string, ScheduleOpponentStatsEntry>>((acc, [entryId, entry]) => {
    const normalizedEntryId = compactString(entryId);
    if (!normalizedEntryId || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return acc;
    }
    acc[normalizedEntryId] = { ...(entry as Record<string, unknown>) };
    return acc;
  }, {});
}

function getProfileArray(profile: Record<string, unknown>, key: string) {
  const value = profile[key];
  return Array.isArray(value) ? value : [];
}

function getUserArray(user: AuthUser, key: keyof AuthUser | 'parentTeamIds' | 'parentPlayerKeys') {
  const value = (user as any)[key];
  return Array.isArray(value) ? value : [];
}

function collectParentScopeLinks(user: AuthUser, profile: Record<string, unknown>): ParentScopeLink[] {
  const linksByKey = new Map<string, ParentScopeLink>();

  // Keys backed by the fresh Firestore profile. A link is "snapshot-only"
  // when it comes from the in-memory auth user (hydrated once at sign-in)
  // but is absent here; the profile may have lost it after sign-in, so a
  // snapshot-only link is not proof of membership on its own (#5252).
  const profileBackedKeys = new Set<string>();
  getProfileArray(profile, 'parentOf').forEach((entry: any) => {
    const teamId = compactString(entry?.teamId);
    const playerId = compactString(entry?.playerId || entry?.childId);
    if (teamId && playerId) profileBackedKeys.add(`${teamId}::${playerId}`);
  });
  const canonicalKeys = new Set<string>();
  getProfileArray(profile, 'parentPlayerKeys').forEach((key) => {
    const parsed = parseParentPlayerKey(key);
    if (parsed) canonicalKeys.add(`${parsed.teamId}::${parsed.playerId}`);
  });

  const addLink = (link: Omit<ParentScopeLink, 'profileBacked' | 'hasCanonicalKey'>) => {
    const key = `${link.teamId}::${link.playerId}`;
    const hasCanonicalKey = canonicalKeys.has(key);
    const profileBacked = hasCanonicalKey || profileBackedKeys.has(key);
    const existing = linksByKey.get(key);
    if (!existing) {
      linksByKey.set(key, { ...link, profileBacked, hasCanonicalKey });
      return;
    }
    linksByKey.set(key, {
      ...existing,
      teamName: existing.teamName || link.teamName,
      playerName: existing.playerName === 'Player' ? link.playerName : existing.playerName,
      playerNumber: existing.playerNumber || link.playerNumber,
      playerPhotoUrl: existing.playerPhotoUrl || link.playerPhotoUrl,
      hasMetadata: existing.hasMetadata || link.hasMetadata,
      profileBacked: existing.profileBacked || profileBacked
    });
  };

  const addParentOfEntry = (entry: any) => {
    const teamId = compactString(entry?.teamId);
    const playerId = compactString(entry?.playerId || entry?.childId);
    if (!teamId || !playerId) return;
    const teamName = compactString(entry?.teamName);
    const playerName = compactString(entry?.playerName || entry?.childName || entry?.name);
    const playerNumber = compactString(entry?.playerNumber || entry?.number);
    const playerPhotoUrl = compactString(entry?.playerPhotoUrl || entry?.photoUrl) || null;
    addLink({
      teamId,
      teamName,
      playerId,
      playerName: playerName || 'Player',
      playerNumber,
      playerPhotoUrl,
      hasMetadata: Boolean(teamName || playerName || playerNumber || playerPhotoUrl)
    });
  };

  const profileParentOf = getProfileArray(profile, 'parentOf');
  const profileParentPlayerKeys = getProfileArray(profile, 'parentPlayerKeys');
  // Union the Firestore profile and the in-memory auth user instead of
  // letting one source win (#5246, regression of #2525). Either store can
  // hold a link the other lacks: the profile may have a parent link created
  // after sign-in (web-app invite auto-link), while the auth user may carry
  // a link the stored profile has not been repaired to include yet. Links
  // are still validated against the live team/player records downstream,
  // and snapshot-only links additionally need live parent membership on the
  // player document when the profile carries a parent-scope record, so
  // unioning cannot resurrect a revoked link (#5252). When the profile
  // carries no parent-scope fields at all it has not hydrated yet and the
  // snapshot is the only evidence available.
  const parentOf = mergeParentOfLinks(getUserArray(user, 'parentOf'), profileParentOf);
  const parentPlayerKeys = mergeParentScopeStrings(getUserArray(user, 'parentPlayerKeys'), profileParentPlayerKeys);

  parentOf.forEach(addParentOfEntry);
  parentPlayerKeys
    .map(parseParentPlayerKey)
    .filter(Boolean)
    .forEach((parsed) => {
      addLink({
        teamId: parsed!.teamId,
        teamName: '',
        playerId: parsed!.playerId,
        playerName: 'Player',
        hasMetadata: false
      });
    });

  return [...linksByKey.values()];
}

type ParentScheduleChildrenResult = {
  children: ParentScheduleChild[];
  isPartial: boolean;
};

async function resolveParentScheduleChildren(
  user: AuthUser,
  profile: Record<string, unknown>,
  options: { targetTeamId?: string } = {}
): Promise<ParentScheduleChildrenResult> {
  const targetTeamId = compactString(options.targetTeamId);
  const links = collectParentScopeLinks(user, profile)
    .filter((link) => !targetTeamId || link.teamId === targetTeamId);
  if (!links.length) return { children: [], isPartial: false };
  // Whether the loaded profile is a live parent-scope record (#5252).
  const profileAuthoritative = profileHasParentScope(profile);

  const linksByTeam = new Map<string, ParentScopeLink[]>();
  let isPartial = false;
  links.forEach((link) => {
    if (!linksByTeam.has(link.teamId)) linksByTeam.set(link.teamId, []);
    linksByTeam.get(link.teamId)?.push(link);
  });

  const batches = await mapWithConcurrency([...linksByTeam.entries()], parentScheduleTeamConcurrency, async ([teamId, teamLinks]) => {
    const rawTeam = await loadRawTeam(teamId, true).catch((error) => {
      isPartial = true;
      logScheduleWarning('Unable to validate parent-linked team.', 'parent-team-scope-load', error, { teamId });
      return undefined;
    });
    if (rawTeam === undefined) return [];
    if (rawTeam === null) return [];
    if (rawTeam && !isTeamActive(rawTeam as Record<string, any>)) return [];

    const linkedPlayers = await mapWithConcurrency(teamLinks, parentSchedulePlayerConcurrency, async (link) => {
      const player = await loadPlayer(link).catch((error) => {
        // The REST fallback can also deny the exact read after an SDK transport failure.
        if (!link.hasCanonicalKey && error?.status === 403 && error?.firestoreStatus === 'PERMISSION_DENIED') return null;
        isPartial = true;
        logScheduleWarning('Unable to validate parent-linked player.', 'parent-player-scope-load', error, {
          teamId,
          playerId: link.playerId
        });
        return null;
      });
      return { playerId: link.playerId, player };
    });
    const playersById = new Map<string, any>();
    linkedPlayers.forEach(({ playerId, player }) => {
      if (player) {
        const id = compactString(player?.id || player?.playerId);
        playersById.set(id || playerId, player);
      }
    });

    const teamName = compactString((rawTeam as any)?.name) || compactString((rawTeam as any)?.teamName) || '';
    return teamLinks
      .map((link) => {
        const player = playersById.get(link.playerId) || null;
        if (!player || !isActiveRosterPlayer(player)) return null;
        // A snapshot-only link (in the sign-in snapshot but absent from the
        // fresh profile) may be a revoked link the auth user still carries:
        // the profile lost it when the parent was unlinked, but the stale
        // snapshot kept it. When the profile carries a parent-scope record
        // it is live evidence, so only the live player document can still
        // prove that membership — require it here (#5252). When the profile
        // carries no parent-scope fields at all it has not hydrated yet,
        // so the snapshot is the only evidence available
        // and is trusted as before. Profile-backed links are already proven
        // by the fresh profile read above.
        if (!link.profileBacked && profileAuthoritative && !playerListsParent(player, user.uid)) return null;
        return {
          teamId: link.teamId,
          teamName: teamName || link.teamName,
          playerId: link.playerId,
          playerName: player ? normalizePlayerName(player) : link.playerName || 'Player',
          isLinkedParentChild: true
        };
      })
      .filter(Boolean) as ParentScheduleChild[];
  });

  return { children: batches.flat(), isPartial };
}

function incompleteParentScheduleAccess() {
  return new Error('Unable to confirm linked players. Please try again.');
}

export async function loadParentScheduleChildren(user: AuthUser | null, options: { profile?: Record<string, unknown> } = {}): Promise<ParentScheduleChild[]> {
  if (!user?.uid) return [];
  // A plain array cannot carry partial-read evidence. Recheck the complete
  // scope once and never present an incomplete result as the whole family.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const profile = options.profile ?? await loadProfileDocument(user.uid, { verifyParentAccess: true }).catch(() => null);
    if (!profile) continue;
    const result = await resolveParentScheduleChildren(user, profile as Record<string, unknown>);
    if (!result.isPartial) return result.children;
  }
  throw incompleteParentScheduleAccess();
}

export async function loadParentScheduleScope(
  user: AuthUser | null,
  options: ParentScheduleScopeLoadOptions = {}
): Promise<ParentScheduleScope> {
  if (!user?.uid) {
    return {
      profile: {},
      children: [],
      staffTeams: []
    };
  }
  return loadParentScheduleScopeAttempt(user, options, true);
}

async function loadParentScheduleScopeAttempt(
  user: AuthUser,
  options: ParentScheduleScopeLoadOptions,
  retry: boolean
): Promise<ParentScheduleScope> {
  const scopeCacheKey = getParentScheduleScopeCacheKey(user.uid);
  const scopeToken = getAppDataCacheInvalidationToken(scopeCacheKey);
  // Retry a failed request-scoped native profile loader with a fresh verified read.
  const profilePromise = (retry && options.nativeProfileLoader
    ? options.nativeProfileLoader()
    : loadProfileDocument(user.uid, { verifyParentAccess: true })).catch(() => null);
  const staffPromise = loadSharedVerifiedStaffTeams(user, profilePromise, options, options.force === true || !retry);
  const profile = await profilePromise;
  // A rejected read cannot establish that this is a legacy profile with
  // no scope fields. That fallback could restore a revoked sign-in link.
  if (!profile) {
    await staffPromise;
    if (retry) return loadParentScheduleScopeAttempt(user, options, false);
    throw incompleteParentScheduleAccess();
  }
  const [childResult, staffTeamResult] = await Promise.all([
    resolveParentScheduleChildren(user, profile as Record<string, unknown>),
    staffPromise
  ]);
  if (retry && childResult.isPartial && !childResult.children.length) {
    return loadParentScheduleScopeAttempt(user, options, false);
  }
  if (!staffTeamResult.isPartial && !childResult.isPartial) {
    invalidateTeamsBootstrapIfParentLinksChanged(user, childResult.children, scopeToken);
  }
  return {
    profile: profile as Record<string, unknown>,
    children: childResult.children,
    isPartial: staffTeamResult.isPartial || childResult.isPartial,
    staffTeamsPartial: staffTeamResult.isPartial,
    staffTeams: staffTeamResult.teams
      .map((team: any) => {
        const teamId = compactString(team?.id);
        return teamId ? { teamId, teamName: compactString(team?.name) || teamId } : null;
      })
      .filter(Boolean) as ParentScheduleStaffTeam[]
  };
}

const verifiedStaffTtlMs = 5 * 60 * 1000;
const verifiedStaffDiscovery = new WeakMap<AuthUser, {
  token: string;
  pending?: Promise<StaffTeamsLoadResult>;
  cached?: { result: StaffTeamsLoadResult; expiresAt: number; coachLinks: string };
}>();

function getStaffDiscoveryToken(user: AuthUser) {
  return [
    getAppDataCacheInvalidationToken(getParentScheduleScopeCacheKey(user.uid)),
    getAppDataCacheInvalidationToken(getTeamsSummaryBootstrapCacheKey(user.uid))
  ].join('/');
}

function getCurrentStaffDiscovery(user: AuthUser, token: string) {
  const entry = verifiedStaffDiscovery.get(user);
  return entry?.token === token ? entry : undefined;
}

function staffProfileCoachLinks(profile: Record<string, unknown>) {
  return JSON.stringify(Array.isArray(profile.coachOf)
    ? [...new Set(profile.coachOf.map(compactString).filter(Boolean))].sort()
    : []);
}

function staffMembershipKey(ids: unknown[]) {
  return JSON.stringify([...new Set(ids.map(compactString).filter(Boolean))].sort());
}

function parentLinkMembershipKey(children: ParentScheduleChild[]) {
  return JSON.stringify([...new Set(children.map(({ teamId, playerId }) => JSON.stringify([teamId, playerId])))].sort());
}

function invalidateTeamsBootstrapIfParentLinksChanged(
  user: AuthUser,
  children: ParentScheduleChild[],
  scopeToken: string
) {
  if (getAppDataCacheInvalidationToken(getParentScheduleScopeCacheKey(user.uid)) !== scopeToken) return;
  const bootstrap = getCachedAppData<{ scheduleScope: ParentScheduleScope }>(getTeamsSummaryBootstrapCacheKey(user.uid));
  if (bootstrap && parentLinkMembershipKey(bootstrap.scheduleScope.children) !== parentLinkMembershipKey(children)) {
    invalidateTeamsSummaryBootstrap(user);
  }
}

function invalidateTeamsSummaryBootstrap(user: AuthUser) {
  // My Teams passes its bootstrap scope into the shared Home/Schedule summary
  // loader. Retire the old scope without discarding verified staff discovery.
  const entry = getCurrentStaffDiscovery(user, getStaffDiscoveryToken(user));
  invalidateCachedAppData(getTeamsSummaryBootstrapCacheKey(user.uid));
  if (entry) entry.token = getStaffDiscoveryToken(user);
}

function loadSharedVerifiedStaffTeams(
  user: AuthUser,
  profilePromise: Promise<Record<string, unknown> | null>,
  options: ParentScheduleScopeLoadOptions,
  force: boolean
): Promise<StaffTeamsLoadResult> {
  // Share only staff discovery within this auth snapshot. Parent links and
  // player access are verified live, even when staff discovery is warm.
  const token = getStaffDiscoveryToken(user);
  const current = getCurrentStaffDiscovery(user, token);
  if (!force && current?.pending) return current.pending;
  if (!force && current?.cached && current.cached.expiresAt > Date.now()) {
    const { result, coachLinks } = current.cached;
    return profilePromise.then((profile) => {
      if (getStaffDiscoveryToken(user) !== token || (profile && staffProfileCoachLinks(profile) !== coachLinks)) {
        const latest = getCurrentStaffDiscovery(user, getStaffDiscoveryToken(user));
        if (latest?.pending) return latest.pending;
        return loadSharedVerifiedStaffTeams(user, profilePromise, options, true);
      }
      return result;
    });
  }
  const entry = { token, cached: current?.cached, pending: undefined as Promise<StaffTeamsLoadResult> | undefined };
  const initialStaff = (async () => {
    if (options.nativeStaffTeamsLoader) {
      try {
        const result = await options.nativeStaffTeamsLoader();
        return {
          teams: result.teams.filter((team: any) => team?.id && isTeamActive(team)),
          isPartial: result.isPartial, verifiedByHttp: true, httpAttempted: true
        };
      } catch {
        // Fall back to normal staff discovery if the native request fails.
      }
    }
    return loadStaffTeams(user, profilePromise);
  })();
  const pending = Promise.all([profilePromise, initialStaff])
    .then(async ([profile, initial]) => {
      const result = profile ? await resolveScopeStaffTeams(user, profile, initial, force) : initial;
      if (profile && !result.isPartial && result.verifiedByHttp === true
        && verifiedStaffDiscovery.get(user) === entry && getStaffDiscoveryToken(user) === token) {
        const bootstrapKey = getTeamsSummaryBootstrapCacheKey(user.uid);
        const bootstrap = getCachedAppData<{ scheduleScope: ParentScheduleScope }>(bootstrapKey);
        const membership = staffMembershipKey(result.teams.map((team) => team.id));
        const previousMembership = entry.cached && staffMembershipKey(entry.cached.result.teams.map((team) => team.id));
        const bootstrapMembership = bootstrap ? staffMembershipKey(bootstrap.scheduleScope.staffTeams?.map((team) => team.teamId) ?? []) : undefined;
        if ((previousMembership !== undefined && previousMembership !== membership)
          || (bootstrapMembership !== undefined && bootstrapMembership !== membership)) {
          invalidateTeamsSummaryBootstrap(user);
        }
        entry.cached = { result, expiresAt: Date.now() + verifiedStaffTtlMs, coachLinks: staffProfileCoachLinks(profile) };
      }
      return result;
    })
    .catch(() => ({ teams: [], isPartial: true, verifiedByHttp: false, httpAttempted: true }))
    .finally(() => { entry.pending = undefined; });
  entry.pending = pending;
  verifiedStaffDiscovery.set(user, entry);
  return pending;
}

async function resolveScopeStaffTeams(
  user: AuthUser,
  profile: Record<string, unknown>,
  initialStaffTeamResult: StaffTeamsLoadResult,
  force: boolean
) {
  let staffTeamResult = initialStaffTeamResult;
  const declaredCoachTeamIds = [
    ...(Array.isArray(user.coachOf) ? user.coachOf : []),
    ...(Array.isArray((profile as any).coachOf) ? (profile as any).coachOf : [])
  ].map(compactString).filter(Boolean);
  const uniqueDeclaredCoachTeamIds = [...new Set(declaredCoachTeamIds)];
  const staffUser = {
    ...user,
    coachOf: uniqueDeclaredCoachTeamIds
  };
  if (staffTeamResult.isPartial) {
    try {
      const retryResult = await loadStaffTeams(staffUser);
      const teamsById = new Map<string, any>();
      [...staffTeamResult.teams, ...retryResult.teams].forEach((team: any) => {
        const teamId = compactString(team?.id);
        if (teamId) teamsById.set(teamId, team);
      });
      staffTeamResult = {
        teams: [...teamsById.values()],
        isPartial: retryResult.isPartial,
        verifiedByHttp: retryResult.verifiedByHttp,
        httpAttempted: retryResult.httpAttempted
      };
    } catch {
      staffTeamResult = { ...staffTeamResult, isPartial: true };
    }
  }
  const discoveredStaffTeamIds = new Set(staffTeamResult.teams.map((team: any) => compactString(team?.id)).filter(Boolean));
  const hasMissingDeclaredCoachTeam = uniqueDeclaredCoachTeamIds.some((teamId) => !discoveredStaffTeamIds.has(teamId));
  const hasStaffRole = Array.isArray(user.roles) && user.roles.some((role) => (
    role === 'coach' || role === 'admin' || role === 'platformAdmin'
  ));
  const shouldVerifyEmptyStaffResult = staffTeamResult.teams.length === 0
    && (hasStaffRole || uniqueDeclaredCoachTeamIds.length > 0 || user.isAdmin === true || user.isPlatformAdmin === true);
  const nativeRuntime = isNativeRuntime();
  const shouldVerifyStaffResultWithHttp = nativeRuntime
    ? (staffTeamResult.isPartial || hasMissingDeclaredCoachTeam || shouldVerifyEmptyStaffResult)
    // Browser callable results have proved nondeterministically incomplete in
    // production even when they are nonempty and claim to be complete. Merge
    // every result with the bounded authenticated HTTP projection so a team
    // that is not duplicated in profile role hints cannot disappear.
    : staffTeamResult.verifiedByHttp !== true && staffTeamResult.httpAttempted !== true;
  if (shouldVerifyStaffResultWithHttp) {
    try {
      // A production function deployment or cold start can outlive the first
      // browser request even when the SDK returns a nonempty (but incomplete)
      // result. Give the authoritative projection one bounded retry before
      // allowing a partial chooser to render.
      const restResult = await verifyStaffTeams(user, force);
      const teamsById = new Map<string, any>();
      [...staffTeamResult.teams, ...restResult.teams].forEach((team: any) => {
        const teamId = compactString(team?.id);
        if (teamId) teamsById.set(teamId, team);
      });
      staffTeamResult = {
        teams: [...teamsById.values()],
        isPartial: restResult.isPartial,
        verifiedByHttp: true,
        httpAttempted: true
      };
    } catch {
      staffTeamResult = { ...staffTeamResult, isPartial: true };
    }
  }
  return staffTeamResult;
}

function hasRecordedAttendance(attendance: any) {
  return !!attendance && Array.isArray(attendance.players) && attendance.players.length > 0;
}

function hasHomePacket(session: any) {
  return !!session?.homePacketContent && Array.isArray(session.homePacketContent.blocks) && session.homePacketContent.blocks.length > 0;
}

function getPracticeAttendanceSummary(attendance: any) {
  if (!hasRecordedAttendance(attendance)) return null;
  const players: Array<{ status?: string }> = Array.isArray(attendance.players) ? attendance.players : [];
  const rosterSize = Math.max(players.length, Number.parseInt(attendance?.rosterSize, 10) || 0);
  const present = players.filter((player) => player.status === 'present' || player.status === 'late').length;
  const late = players.filter((player) => player.status === 'late').length;
  const absent = players.filter((player) => player.status === 'absent').length;
  return [
    `${present}/${rosterSize} present`,
    late > 0 ? `${late} late` : '',
    absent > 0 ? `${absent} absent` : ''
  ].filter(Boolean).join(', ');
}

function getPracticePacketSummary(homePacket: any) {
  const blocks = Array.isArray(homePacket?.blocks) ? homePacket.blocks : [];
  if (blocks.length === 0) return null;
  const minutes = homePacket?.totalMinutes || blocks.reduce((sum: number, block: any) => sum + (Number.parseInt(block?.duration, 10) || 0), 0);
  return `${blocks.length} drill${blocks.length === 1 ? '' : 's'} · ${minutes} min`;
}

function normalizePracticePacketCompletions(completions: any[]): PracticePacketCompletion[] {
  return (Array.isArray(completions) ? completions : [])
    .map((completion) => ({
      ...completion,
      id: compactString(completion?.id),
      parentUserId: compactString(completion?.parentUserId) || null,
      parentName: compactString(completion?.parentName) || null,
      childId: compactString(completion?.childId) || null,
      childName: compactString(completion?.childName) || null,
      status: compactString(completion?.status) || null
    }))
    .filter((completion) => completion.childId);
}

function toEventDate(value: unknown) {
  return normalizeScheduleDate(value) || new Date();
}

function makeEventKey(teamId: string, id: string, childId: string, date: Date, type: string) {
  return `${teamId}::${id}::${childId}::${date.toISOString()}::${type}`;
}

function getTrackedCalendarEventUidsFromLoadedGames(games: any[] = []) {
  return (Array.isArray(games) ? games : [])
    .map((game) => compactString(game?.calendarEventUid))
    .filter(Boolean);
}

function mergeLoadedGameWithStandingsPool(loadedGame: ScheduleEventFirestoreRecord, standingsGames: ScheduleEventFirestoreRecord[]) {
  const loadedGameId = compactString(loadedGame.id || loadedGame.gameId);
  return [
    loadedGame,
    ...(Array.isArray(standingsGames) ? standingsGames : []).filter((game) => {
      const gameId = compactString(game?.id || game?.gameId);
      return !loadedGameId || gameId !== loadedGameId;
    })
  ];
}

function mergeScheduleStandingsGames(
  scheduleGames: ScheduleEventFirestoreRecord[],
  standingsGroups: ScheduleEventFirestoreRecord[][]
) {
  const merged = [...scheduleGames];
  const seenIds = new Set(scheduleGames.map((game) => compactString(game.id || game.gameId)).filter(Boolean));
  standingsGroups.flat().forEach((game) => {
    const gameId = compactString(game?.id || game?.gameId);
    if (gameId && seenIds.has(gameId)) return;
    if (gameId) seenIds.add(gameId);
    merged.push(game);
  });
  return merged;
}

async function loadTournamentScheduleStandingsGames(
  teamId: string,
  scheduleGames: ScheduleEventFirestoreRecord[]
) {
  const groups = new Map<string, TournamentScheduleGroupQuery>();
  scheduleGames.forEach((game) => {
    const group = getTournamentScheduleGroupQuery(game);
    if (!group || compactString(game.competitionType).toLowerCase() !== 'tournament') return;
    groups.set(JSON.stringify([group.divisionName, group.poolName]), group);
  });
  if (!groups.size) return scheduleGames;

  const standingsGames = await loadGames(teamId, { tournamentGroups: [...groups.values()] });
  return mergeScheduleStandingsGames(scheduleGames, [standingsGames]);
}

async function loadRawTeam(teamId: string, verifyParentAccess = false) {
  return readWithNativeFallback(
    `team ${teamId}`,
    () => verifyParentAccess ? readParentTeam(teamId) : Promise.resolve(getTeam(teamId)),
    () => nativeGetDocument(`teams/${encodeURIComponent(teamId)}`)
  );
}

async function loadTeam(teamId: string, requireCurrent = false) {
  const team = await loadRawTeam(teamId, requireCurrent);
  return team && isTeamActive(team as Record<string, any>) ? team : null;
}

type ScheduleDateRange = { startDate?: Date | null; endDate?: Date | null };
type ScheduleGamesQuery = ScheduleDateRange & {
  tournamentGroup?: TournamentScheduleGroupQuery | null;
  tournamentGroups?: TournamentScheduleGroupQuery[] | null;
};
type ScheduleDateRangeByTeam = Record<string, ScheduleDateRange | undefined>;

function isEventWithinRange(game: any, range: ScheduleDateRange) {
  if (!range.startDate && !range.endDate) return true;
  const date = toEventDate(game?.date);
  if (Number.isNaN(date.getTime())) return true;
  if (range.startDate && date < range.startDate) return false;
  if (range.endDate && date > range.endDate) return false;
  return true;
}

function getPublicCalendarProjectionRange(range: ScheduleDateRange): Required<ScheduleDateRange> {
  const now = Date.now();
  if (range.startDate && range.endDate) {
    return { startDate: range.startDate, endDate: range.endDate };
  }
  if (range.endDate) {
    return {
      startDate: new Date(range.endDate.getTime() - defaultScheduleHistoryWindowMs),
      endDate: range.endDate
    };
  }
  return {
    startDate: range.startDate || new Date(now - defaultScheduleHistoryWindowMs),
    endDate: new Date(now + defaultCalendarLookAheadMs)
  };
}

async function loadGames(teamId: string, range: ScheduleGamesQuery = {}): Promise<ScheduleEventFirestoreRecord[]> {
  return readWithNativeFallback(
    `games ${teamId}`,
    async () => mapScheduleEventRecords(await getGames(teamId, range)),
    async () => {
      const tournamentGroups = range.tournamentGroups?.length
        ? range.tournamentGroups
        : range.tournamentGroup ? [range.tournamentGroup] : [];
      const docs = tournamentGroups.length
        ? await nativeQueryTournamentScheduleGroupDocuments(teamId, tournamentGroups)
        : (range.startDate || range.endDate)
          ? await nativeQueryScheduleEventDocuments(teamId, range)
          : await nativeListScheduleEventDocuments(`teams/${encodeURIComponent(teamId)}/games`);
      const windowed = tournamentGroups.length
        ? docs.filter((doc) => tournamentGroups.some((group) => matchesTournamentScheduleGroup(doc, group)))
        : (range.startDate || range.endDate)
          ? docs.filter((doc) => isEventWithinRange(doc, range))
          : docs;
      return windowed.sort((a, b) => toEventDate(a.date).getTime() - toEventDate(b.date).getTime());
    }
  );
}

async function loadCurrentGames(teamId: string) {
  return readWithNativeFallback(
    `current games ${teamId}`,
    async () => mapScheduleEventRecords(await getGames(teamId, { requireCompleteSharedGames: true })),
    async () => {
      // The ordinary REST fallback only lists team games. The count needs
      // all pages plus both shared-game queries, and must merge legacy mirrors.
      const [teamGames, sharedGames] = await Promise.all([
        nativeListCollection(`teams/${encodeURIComponent(teamId)}/games`),
        nativeQuerySharedScheduleDocuments(teamId)
      ]);
      return mapScheduleEventRecords(mergeGamesForTeam(teamGames, sharedGames, teamId));
    }
  );
}

async function loadGameById(teamId: string, gameId: string, sharedGamePath = ''): Promise<ScheduleEventFirestoreRecord | null> {
  const normalizedSharedGamePath = normalizeSharedGameDocumentPath(sharedGamePath);
  if (sharedGamePath && !normalizedSharedGamePath) {
    throw new Error('The shared game path is invalid.');
  }
  if (normalizedSharedGamePath) {
    const reversibleGameId = `shared_${encodeURIComponent(normalizedSharedGamePath)}`;
    const preserveRouteIdentity = (game: ScheduleEventFirestoreRecord | null) => game
      ? { ...game, id: gameId }
      : null;
    return readWithNativeFallback(
      `shared game ${teamId}/${gameId}`,
      async () => preserveRouteIdentity(mapScheduleEventRecord(await getGame(teamId, reversibleGameId), gameId)),
      async () => {
        const encodedPath = normalizedSharedGamePath.split('/').map(encodeURIComponent).join('/');
        const decoded = await nativeGetDocument(encodedPath);
        if (!decoded) return null;
        const projected = projectSharedGameForTeam({
          ...decoded,
          id: normalizedSharedGamePath.split('/').pop() || '',
          _sharedGamePath: normalizedSharedGamePath
        }, teamId);
        if (!projected) return null;
        return preserveRouteIdentity(mapScheduleEventRecord({ ...projected, isPublicProjection: false }, gameId));
      }
    );
  }
  return readWithNativeFallback(
    `game ${teamId}/${gameId}`,
    async () => mapScheduleEventRecord(await getGame(teamId, gameId), gameId),
    () => nativeGetScheduleEventDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`)
  );
}

async function loadPracticeSessions(teamId: string, range: ScheduleDateRange = {}, requireCurrent = false) {
  return readWithNativeFallback(
    `practice sessions ${teamId}`,
    () => requireCurrent ? getCurrentPracticeSessions(teamId) : Promise.resolve(getPracticeSessions(teamId, range)),
    async () => {
      const docs = (range.startDate || range.endDate)
        ? await nativeQueryPracticeSessionDocuments(teamId, range)
        : await nativeListCollection(`teams/${encodeURIComponent(teamId)}/practiceSessions`);
      const windowed = (range.startDate || range.endDate)
        ? docs.filter((doc) => isEventWithinRange(doc, range))
        : docs;
      return windowed.sort((a, b) => toEventDate(b.date).getTime() - toEventDate(a.date).getTime());
    }
  );
}

async function loadPracticeSessionByEventId(teamId: string, eventId: string) {
  return readWithNativeFallback(
    `practice session ${teamId}/${eventId}`,
    () => Promise.resolve(getPracticeSessionByEvent(teamId, eventId)),
    async () => {
      const sessions = await nativeRunQuery(
        'practiceSessions',
        'eventId',
        'EQUAL',
        eventId,
        { parentPath: `/teams/${encodeURIComponent(teamId)}`, limit: 1 }
      );
      return sessions[0] || null;
    }
  );
}

async function loadRsvps(teamId: string, gameId: string) {
  return readWithNativeFallback(
    `rsvps ${teamId}/${gameId}`,
    () => Promise.resolve(getRsvps(teamId, gameId)),
    async () => {
      const basePath = `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`;
      const rsvps = await nativeListCollection(`${basePath}/rsvps`);
      const notes = await nativeListCollection(`${basePath}/rsvpNotes`).catch(() => []);
      return mergeRsvpNotesIntoRsvps(rsvps.map(stripRsvpPrivateNoteFields), notes);
    }
  );
}

async function loadOwnRsvps(teamId: string, gameId: string, userId: string, playerIds: string[]) {
  return readWithNativeFallback(
    `own rsvps ${teamId}/${gameId}`,
    () => Promise.resolve(getMyRsvps(teamId, gameId, userId, playerIds)),
    async () => (await loadOwnRsvpDocuments(playerIds.map((childId) => ({ teamId, id: gameId, childId } as ParentScheduleEvent)), userId)).rsvps
  );
}

const rsvpPrivateNoteFields = [
  'note',
  'notes',
  'adminNote',
  'adminOnlyNote',
  'privateNote',
  'availabilityNote',
  'privateAvailabilityNote'
];

function stripRsvpPrivateNoteFields(rsvp: any) {
  const sanitized = { ...(rsvp || {}) };
  rsvpPrivateNoteFields.forEach((fieldName) => {
    delete sanitized[fieldName];
  });
  return sanitized;
}

function mergeRsvpNotesIntoRsvps(rsvps: any[] = [], notes: any[] = []) {
  const notesById = new Map(
    (Array.isArray(notes) ? notes : [])
      .filter((note) => note?.id)
      .map((note) => [compactString(note.id), note])
  );
  return (Array.isArray(rsvps) ? rsvps : []).map((rsvp) => {
    const note = notesById.get(compactString(rsvp?.id));
    if (!note) return rsvp;
    return {
      ...rsvp,
      note: compactString(note.note) || null
    };
  });
}

async function loadRsvpNoteById(teamId: string, gameId: string, rsvpId: string) {
  const encodedPath = `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}/rsvpNotes/${encodeURIComponent(rsvpId)}`;
  return readWithNativeFallback(
    `rsvp note ${teamId}/${gameId}/${rsvpId}`,
    async () => {
      const snap = await getDoc(doc(db, `teams/${teamId}/games/${gameId}/rsvpNotes`, rsvpId));
      return snap.exists() ? { id: snap.id, ...snap.data() } : null;
    },
    () => nativeGetDocument(encodedPath)
  );
}

async function mergeOwnRsvpNotes(teamId: string, gameId: string, rsvps: any[], userId: string) {
  const ownRsvpIds = [...new Set((Array.isArray(rsvps) ? rsvps : [])
    .filter((rsvp) => compactString(rsvp?.userId) === userId)
    .map((rsvp) => compactString(rsvp?.id))
    .filter(Boolean))];
  if (ownRsvpIds.length === 0) {
    return { rsvps, noteReadsComplete: true };
  }

  const results = await Promise.allSettled(ownRsvpIds.map((rsvpId) => loadRsvpNoteById(teamId, gameId, rsvpId)));
  const notes = results
    .filter((result) => result.status === 'fulfilled' && result.value)
    .map((result) => (result as PromiseFulfilledResult<any>).value);
  return {
    rsvps: mergeRsvpNotesIntoRsvps(rsvps, notes),
    noteReadsComplete: results.every((result) => result.status === 'fulfilled')
  };
}

function isRideRequestReadDenied(error: unknown) {
  const status = Number((error as any)?.status);
  const code = compactString((error as any)?.code).toLowerCase();
  const message = compactString((error as any)?.message).toLowerCase();
  return status === 403 || code.includes('permission-denied') || message.includes('permission denied') || message.includes('missing or insufficient permissions');
}

async function loadNativeRideRequestsForOffer(teamId: string, gameId: string, offer: FirestoreDocument, scope: RideRequestReadScope, assertCurrent?: () => void) {
  assertCurrent?.();
  const requestsPath = `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}/rideOffers/${encodeURIComponent(offer.id)}/requests`;
  if (scope.canManageTeamRequests || compactString(offer.driverUserId) === scope.requesterUserId) {
    return nativeListCollection(requestsPath, { assertCurrent });
  }
  if (!scope.requesterUserId || scope.childIds.length === 0) return [];

  const requests = await Promise.all(scope.childIds.map(async (childId) => {
    const requestId = `${scope.requesterUserId}__${childId}`;
    try {
      return await nativeGetDocument(`${requestsPath}/${encodeURIComponent(requestId)}`, assertCurrent);
    } catch (error) {
      if (isNativeDocumentNotFound(error)) return null;
      // A stale or no-longer-linked child scope can be denied. Treat that exact
      // probe as unavailable; never fall back to a collection list.
      if (isRideRequestReadDenied(error)) return null;
      throw error;
    }
  }));
  return requests.filter(Boolean) as FirestoreDocument[];
}

async function loadRideOffers(teamId: string, gameId: string, scope: RideRequestReadScope, checkOwner: () => void) {
  const fallbackGameIds: string[] = [];
  const retired = new Set<string>();
  const checkBranch = (source: string) => () => {
    if (retired.has(source)) throw new Error('Rideshare read finished.');
    checkOwner();
  };
  const assertCurrent = checkBranch('fallback');
  const assertPrimary = checkBranch('primary');
  return readWithNativeFallback(
    `ride offers ${teamId}/${gameId}`,
    async () => {
      assertPrimary();
      return listRideOffersForEvent(teamId, gameId, {
        fallbackGameIds,
        requesterUserId: scope.requesterUserId,
        childIds: scope.childIds,
        canManageTeamRequests: scope.canManageTeamRequests,
        assertCurrent: assertPrimary
      });
    },
    async () => {
      const candidateIds = [gameId, ...fallbackGameIds].filter(Boolean);
      for (const candidateId of candidateIds) {
        assertCurrent();
        const offers = await nativeListCollection(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(candidateId)}/rideOffers`, { assertCurrent });
        const withRequests = await Promise.all(offers.map(async (offer) => ({
          ...offer,
          sourceGameId: candidateId,
          requests: await loadNativeRideRequestsForOffer(teamId, candidateId, offer, scope, assertCurrent)
        })));
        if (withRequests.length > 0 || candidateId === candidateIds[candidateIds.length - 1]) {
          return withRequests;
        }
      }
      return [];
    },
    primaryDataTimeoutMs,
    (source) => retired.add(source)
  );
}

function normalizeRideOffers(offers: any[]): ScheduleRideOffer[] {
  return (Array.isArray(offers) ? offers : []).map((offer) => ({
    ...offer,
    id: compactString(offer?.id),
    sourceGameId: compactString(offer?.sourceGameId),
    driverUserId: compactString(offer?.driverUserId),
    driverName: compactString(offer?.driverName) || null,
    seatCapacity: Math.max(0, Number.parseInt(String(offer?.seatCapacity ?? 0), 10) || 0),
    seatCountConfirmed: Math.max(0, Number.parseInt(String(offer?.seatCountConfirmed ?? 0), 10) || 0),
    direction: normalizeRideOfferDirection(offer?.direction),
    note: compactString(offer?.note) || null,
    status: normalizeRideOfferStatus(offer?.status),
    requests: (Array.isArray(offer?.requests) ? offer.requests : []).map((request: any) => ({
      ...request,
      id: compactString(request?.id),
      parentUserId: compactString(request?.parentUserId),
      childId: compactString(request?.childId),
      childName: compactString(request?.childName) || null,
      status: normalizeRideRequestStatus(request?.status)
    }))
  })).filter((offer) => offer.id);
}

async function loadAssignmentClaims(teamId: string, gameId: string) {
  return readWithNativeFallback(
    `assignment claims ${teamId}/${gameId}`,
    () => Promise.resolve(getAssignmentClaims(teamId, gameId)),
    async () => {
      const docs = await nativeListCollection(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}/assignmentClaims`);
      return docs.reduce<Record<string, FirestoreDocument>>((acc, claim) => {
        acc[claim.id] = claim;
        return acc;
      }, {});
    }
  );
}

function normalizeAssignmentRole(role: unknown) {
  return String(role || '').trim();
}

function normalizeAssignmentRoleKey(role: unknown) {
  return normalizeAssignmentRole(role).toLowerCase();
}

function assertAssignmentRoleCanBeClaimDocumentId(role: string) {
  if (role.includes('/') || role === '.' || role === '..' || /^__.*__$/.test(role)) {
    throw new Error('Task name contains unsupported characters.');
  }
}

function assertAssignmentEvent(event: ParentScheduleEvent) {
  if (!event.isDbGame) {
    throw new Error('Assignments open after this event is tracked in the schedule.');
  }
  if (event.isCancelled) {
    throw new Error('Assignments are closed for cancelled events.');
  }
}

function assertAssignmentManagementEvent(event: ParentScheduleEvent, user: AuthUser | null) {
  assertAssignmentEvent(event);
  if (!user?.uid) {
    throw new Error('Sign in before managing assignments.');
  }
  if (!event.isTeamAdmin) {
    throw new Error('Only team owners and admins can manage assignments.');
  }
}

function normalizeAssignments(assignments: any[]): ScheduleAssignment[] {
  return (Array.isArray(assignments) ? assignments : [])
    .map((assignment) => normalizeScheduleAssignment(assignment))
    .filter((assignment) => assignment.role || assignment.value);
}

function normalizeScheduleAssignmentInput(input: ScheduleAssignmentInput): ScheduleAssignment {
  const role = normalizeAssignmentRole(input?.role).slice(0, 80);
  if (!role) {
    throw new Error('Role is required.');
  }
  const claimable = input?.claimable === true;
  if (claimable) {
    assertAssignmentRoleCanBeClaimDocumentId(role);
  }
  const value = claimable ? '' : compactString(input?.value).slice(0, 100);
  return {
    role,
    value,
    claimable,
    claim: null
  };
}

function toPersistedScheduleAssignment(assignment: ScheduleAssignment): ScheduleAssignment {
  const normalized = normalizeScheduleAssignment(assignment);
  return {
    role: normalized.role,
    value: normalized.claimable ? '' : normalized.value,
    claimable: normalized.claimable === true
  };
}

function assertUniqueAssignmentRole(assignments: ScheduleAssignment[], role: string, ignoreIndex = -1) {
  const nextKey = normalizeAssignmentRoleKey(role);
  const duplicateIndex = assignments.findIndex((assignment, index) => (
    index !== ignoreIndex && normalizeAssignmentRoleKey(assignment.role) === nextKey
  ));
  if (duplicateIndex >= 0) {
    throw new Error('An assignment with that role already exists.');
  }
}

function summarizeRsvps(rsvps: any[]): ScheduleRsvpSummary {
  return (Array.isArray(rsvps) ? rsvps : []).reduce<Required<ScheduleRsvpSummary>>((acc, rsvp) => {
    const response = normalizeRsvpResponse(rsvp?.response);
    if (response === 'going') acc.going += 1;
    else if (response === 'maybe') acc.maybe += 1;
    else if (response === 'not_going') acc.notGoing += 1;
    else acc.notResponded += 1;
    acc.total += 1;
    return acc;
  }, { going: 0, maybe: 0, notGoing: 0, notResponded: 0, total: 0 });
}

function resolvePracticeSessionForEvent(event: any, eventDate: Date | null, sessionsByEventId: Map<string, any>, sessions: any[], matchedSessionIds: Set<string>) {
  const candidates = [event?.id, event?.eventId, event?.calendarEventUid, event?.uid].filter(Boolean);
  for (const key of candidates) {
    if (sessionsByEventId.has(key)) {
      const found = sessionsByEventId.get(key);
      if (found?.id) matchedSessionIds.add(found.id);
      return found;
    }
  }

  const masterId = event?.id || event?.eventId;
  if (!masterId) return null;
  const recurringMatches = sessions.filter((session) => typeof session.eventId === 'string' && session.eventId.startsWith(`${masterId}__`));
  if (!recurringMatches.length) return null;
  if (!eventDate) return recurringMatches[0];
  const target = eventDate.getTime();
  recurringMatches.sort((a, b) => Math.abs((a._parsedDate?.getTime?.() || 0) - target) - Math.abs((b._parsedDate?.getTime?.() || 0) - target));
  if (recurringMatches[0]?.id) matchedSessionIds.add(recurringMatches[0].id);
  return recurringMatches[0];
}

function toNullableScore(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const score = Number(value);
  return Number.isFinite(score) ? score : null;
}

function getScheduleSourceLabel(game: any) {
  const metadata = game?.sourceMetadata || game?.registrationSource || {};
  const provider = compactString(metadata.sourceLabel || metadata.providerName || metadata.provider || metadata.sourceName || metadata.sourceType || game?.source);
  if (provider) return provider;
  if (game?.source === 'calendar') return 'Imported calendar';
  if (game?.source === 'registration') return 'Registration import';
  return 'ALL PLAYS schedule';
}

export function expandSchedulePracticeOccurrences(game: ScheduleEventFirestoreRecord) {
  // The shared expander copies the master, then sets end only when it can calculate one.
  return expandRecurrence({
    ...game,
    end: undefined,
    endTime: game.recurrenceEndTime,
    endDayOffset: game.endDayOffset ?? undefined
  });
}

function createScheduleEvent(input: {
  teamId: string;
  teamName: string;
  livePlaysSportHint?: string;
  livePlaysManagerHint?: boolean;
  sport?: string | null;
  teamNotificationEmail?: string | null;
  child: ParentScheduleChild;
  id: string;
  type: 'game' | 'practice';
  date: Date;
  endDate?: unknown;
  location?: string | null;
  locationDetail?: string | null;
  opponent?: string | null;
  opponentTeamId?: string | null;
  opponentTeamName?: string | null;
  opponentTeamPhoto?: string | null;
  sharedScheduleId?: string | null;
  sharedScheduleSourceTeamId?: string | null;
  sharedScheduleOpponentTeamId?: string | null;
  sharedScheduleOpponentGameId?: string | null;
  hasReplayShareMarker?: boolean;
  counterpartTitle?: string | null;
  title?: string | null;
  isDbGame: boolean;
  isCancelled?: boolean;
  status?: string | null;
  liveStatus?: string | null;
  liveClockMs?: unknown;
  liveClockRunning?: unknown;
  liveClockPeriod?: string | null;
  liveClockUpdatedAt?: unknown;
  homeScore?: unknown;
  awayScore?: unknown;
  postGameNotes?: string | null;
  summary?: string | null;
  videoUrl?: string | null;
  replayVideo?: unknown;
  rawReplayState?: ReplayArchiveState;
  rawReplayLifecycle?: {
    type?: unknown;
    status?: unknown;
    liveStatus?: unknown;
  };
  practiceFeedItems?: any[];
  isSharedGame?: boolean;
  isHome?: boolean | null;
  kitColor?: string | null;
  arrivalTime?: unknown;
  notes?: string | null;
  seasonLabel?: string | null;
  competitionType?: string | null;
  countsTowardSeasonRecord?: boolean | null;
  tournament?: Record<string, any> | null;
  trackingEngine?: string | null;
  diamondScorebookInstanceId?: unknown;
  diamondRevision?: unknown;
  diamondProjectionStatus?: string | null;
  diamondProjectionComplete?: boolean;
  diamondProjectionRevision?: unknown;
  diamondProjectionCheckpointHash?: string | null;
  statTrackerConfigId?: string | null;
  diamondStatConfigSnapshotHash?: string | null;
  diamondProjectionHash?: string | null;
  isPublicProjection?: boolean;
  sourceType?: string | null;
  sourceLabel?: string | null;
  isImported?: boolean;
  visibility?: string | null;
  assignments?: any[];
  rsvpSummary?: ScheduleRsvpSummary | null;
  canUpdateScore?: boolean;
  practiceAttendance?: any;
  practiceHomePacket?: any;
  practiceSessionId?: string | null;
  availabilityPreferences?: any;
  isTeamAdmin?: boolean;
  isTeamStaff?: boolean;
  canManageReplayVideo?: boolean;
  canManageReplayVideoAsFullManager?: boolean;
  isTeamRsvpReminderManager?: boolean;
  gamePlan?: Record<string, any> | null;
  rotationPlan?: Record<string, any> | null;
  rotationActual?: Record<string, any> | null;
  coachingNotes?: any[];
  liveEvents?: any[];
}): ParentScheduleEvent {
  const arrivalTime = normalizeScheduleDate(input.arrivalTime);
  const endDate = normalizeScheduleDate(input.endDate);
  const availabilityPreferences = normalizeAvailabilityPreferences(input.availabilityPreferences || {});
  const attendanceSummary = getPracticeAttendanceSummary(input.practiceAttendance);
  const packetSummary = getPracticePacketSummary(input.practiceHomePacket);
  const availabilityNotesVisible = canViewAvailabilityNotes(availabilityPreferences, input.isTeamAdmin === true);
  const rawReplayState = input.rawReplayState !== undefined
    ? getReplayArchiveState(input.rawReplayState)
    : getReplayArchiveState({ replayVideo: input.replayVideo });
  return {
    eventKey: makeEventKey(input.teamId, input.id, input.child.playerId, input.date, input.type),
    id: input.id,
    teamId: input.teamId,
    teamName: input.teamName || input.child.teamName || input.teamId,
    sport: compactString(input.sport) || null,
    ...(STANDARD_LIVE_PLAYS_ENABLED ? {
      livePlaysSportHint: input.livePlaysSportHint,
      livePlaysManagerHint: input.livePlaysManagerHint
    } : {}),
    teamNotificationEmail: compactString(input.teamNotificationEmail) || null,
    type: input.type,
    date: input.date,
    endDate,
    location: input.location || 'TBD',
    locationDetail: compactString(input.locationDetail) || null,
    opponent: input.opponent || null,
    opponentTeamId: compactString(input.opponentTeamId) || null,
    opponentTeamName: input.opponentTeamName || null,
    opponentTeamPhoto: input.opponentTeamPhoto || null,
    sharedScheduleId: compactString(input.sharedScheduleId) || null,
    sharedScheduleSourceTeamId: compactString(input.sharedScheduleSourceTeamId) || null,
    sharedScheduleOpponentTeamId: compactString(input.sharedScheduleOpponentTeamId) || null,
    sharedScheduleOpponentGameId: compactString(input.sharedScheduleOpponentGameId) || null,
    hasReplayShareMarker: input.hasReplayShareMarker === true,
    counterpartTitle: compactString(input.counterpartTitle) || null,
    title: input.title || null,
    childId: input.child.playerId,
    childName: input.child.playerName,
    isLinkedParentChild: input.child.isLinkedParentChild === true,
    isStaffTeamScope: input.child.isStaffTeamScope === true,
    isDbGame: input.isDbGame,
    isCancelled: input.isCancelled === true,
    status: input.status || null,
    liveStatus: input.liveStatus || null,
    liveClockMs: toNullableScore(input.liveClockMs),
    liveClockRunning: typeof input.liveClockRunning === 'boolean' ? input.liveClockRunning : null,
    liveClockPeriod: input.liveClockPeriod || null,
    liveClockUpdatedAt: normalizeScheduleDate(input.liveClockUpdatedAt),
    homeScore: input.type === 'game' ? toNullableScore(input.homeScore) : null,
    awayScore: input.type === 'game' ? toNullableScore(input.awayScore) : null,
    postGameNotes: input.postGameNotes || null,
    summary: input.summary || null,
    videoUrl: input.videoUrl || null,
    replayVideo: normalizeStoredYouTubeReplay(rawReplayState.replayVideo),
    rawReplayState,
    rawReplayLifecycle: input.rawReplayLifecycle,
    practiceFeedItems: Array.isArray(input.practiceFeedItems) ? input.practiceFeedItems : [],
    canUpdateScore: input.canUpdateScore === true,
    isHome: input.isHome ?? null,
    kitColor: input.kitColor || null,
    arrivalTime,
    notes: input.notes || null,
    seasonLabel: input.seasonLabel || null,
    competitionType: input.competitionType || null,
    countsTowardSeasonRecord: input.countsTowardSeasonRecord ?? null,
    tournament: input.tournament && typeof input.tournament === 'object' ? input.tournament : null,
    trackingEngine: compactString(input.trackingEngine) || null,
    diamondScorebookInstanceId:
      compactString(input.diamondScorebookInstanceId) || null,
    diamondRevision: toNullableScore(input.diamondRevision),
    diamondProjectionStatus: compactString(input.diamondProjectionStatus) || null,
    diamondProjectionComplete: input.diamondProjectionComplete === true,
    diamondProjectionRevision: toNullableScore(input.diamondProjectionRevision),
    diamondProjectionCheckpointHash:
      compactString(input.diamondProjectionCheckpointHash) || null,
    statTrackerConfigId: input.statTrackerConfigId || null,
    diamondStatConfigSnapshotHash:
      compactString(input.diamondStatConfigSnapshotHash) || null,
    diamondProjectionHash: compactString(input.diamondProjectionHash) || null,
    isPublicProjection: input.isPublicProjection === true,
    sourceType: input.sourceType || (input.isDbGame ? 'db' : 'calendar'),
    sourceLabel: input.sourceLabel || (input.isDbGame ? 'ALL PLAYS schedule' : 'Team calendar'),
    isImported: input.isImported === true || !input.isDbGame,
    visibility: input.visibility || null,
    myRsvp: 'not_responded',
    myRsvpNote: null,
    myRsvpNoteHydrated: false,
    assignmentClaimsHydrated: false,
    rsvpSummary: input.rsvpSummary || null,
    rideshareSummary: null,
    assignments: Array.isArray(input.assignments) ? input.assignments : [],
    openAssignmentCount: countOpenScheduleAssignments(Array.isArray(input.assignments) ? input.assignments : []),
    availabilityLocked: isAvailabilityLocked(input.date, availabilityPreferences),
    availabilityCutoffLabel: formatAvailabilityCutoff(availabilityPreferences),
    availabilityPreferences,
    availabilityNoteVisibility: availabilityPreferences.noteVisibility,
    availabilityNotesVisible,
    availabilityNotes: [],
    practiceAttendanceSummary: attendanceSummary,
    practiceHomePacketSummary: packetSummary,
    practiceSessionId: input.practiceSessionId || null,
    practiceHomePacket: packetSummary ? input.practiceHomePacket : null,
    practicePacketCompletions: [],
    isTeamAdmin: input.isTeamAdmin === true,
    isTeamStaff: input.isTeamStaff === true,
    canManageReplayVideo: input.canManageReplayVideo === true,
    canManageReplayVideoAsFullManager: input.canManageReplayVideoAsFullManager === true,
    isSharedGame: input.isSharedGame === true,
    isTeamRsvpReminderManager: input.isTeamRsvpReminderManager === true,
    gamePlan: input.gamePlan || null,
    rotationPlan: input.rotationPlan || null,
    rotationActual: input.rotationActual || null,
    coachingNotes: Array.isArray(input.coachingNotes) ? input.coachingNotes : [],
    liveEvents: Array.isArray(input.liveEvents) ? input.liveEvents : []
  };
}

async function buildTeamSchedule(
  teamId: string,
  teamChildren: ParentScheduleChild[],
  user: AuthUser,
  options: { includePastGames?: boolean; range?: ScheduleDateRange; onSourcePartial?: () => void; requireCurrentSources?: boolean } = {}
) {
  const events: ParentScheduleEvent[] = [];
  // Default schedule views only need upcoming + recent games; window the games
  // query so teams with several seasons of history don't read hundreds of docs
  // on every load (#2034). Explicit history views pass includePastGames.
  const gamesRange: ScheduleDateRange = options.range || (options.includePastGames
    ? {}
    : { startDate: new Date(Date.now() - defaultScheduleHistoryWindowMs) });
  const requireCurrent = options.requireCurrentSources === true;
  const teamPromise = loadTeam(teamId, requireCurrent);
  const calendarLoadPromise: Promise<{
    calendarUrls: string[];
    calendarResults: Array<Awaited<ReturnType<typeof fetchAndParseCalendar>>>;
  }> = teamPromise.then(async (team) => {
    if (!team) {
      return { calendarUrls: [], calendarResults: [] };
    }
    const calendarUrls = Array.isArray(team.calendarUrls) ? team.calendarUrls.map(compactString).filter(Boolean) : [];
    if (calendarUrls.length > 0) {
      const calendarResults = await Promise.all(calendarUrls.map(async (calendarUrl: string) => {
        try {
          return await withCalendarImportSlot(() => requireCurrent
            ? fetchAndParseCalendar(calendarUrl, { forceRefresh: true })
            : fetchAndParseCalendar(calendarUrl));
        } catch (error) {
          logScheduleWarning('Unable to load team calendar.', 'team-calendar-load', error, { teamId, calendarUrl });
          options.onSourcePartial?.();
          return [];
        }
      }));
      return { calendarUrls, calendarResults };
    }
    if (team.hasCalendarSources === true) {
      try {
        return {
          calendarUrls,
          calendarResults: [await getPublicTeamCalendarEvents(
            teamId,
            getPublicCalendarProjectionRange(gamesRange)
          )]
        };
      } catch (error) {
        logScheduleWarning('Unable to load projected team calendar.', 'team-calendar-projection-load', error, { teamId });
        throw error;
      }
    }
    return { calendarUrls, calendarResults: [] };
  });
  // The calendar request starts as soon as the team document is available, but
  // remains part of the same complete team result. Attach a handler immediately
  // so a fast calendar rejection cannot become unhandled while stored schedule
  // reads finish; awaiting the original promise below still preserves the error.
  void calendarLoadPromise.catch(() => {});
  const [team, dbGames, practiceSessions] = await Promise.all([
    teamPromise,
    requireCurrent
      ? loadCurrentGames(teamId)
      : loadGames(teamId, gamesRange),
    loadPracticeSessions(teamId, gamesRange, requireCurrent)
  ]);
  if (!team) {
    if (requireCurrent) throw new Error('The requested team is unavailable.');
    return events;
  }
  const loadedScheduleGames = dbGames || [];
  let scheduleGames = loadedScheduleGames;
  if ((gamesRange.startDate || gamesRange.endDate) && hasTournamentScheduleGames(loadedScheduleGames)) {
    try {
      const standingsGames = await loadTournamentScheduleStandingsGames(teamId, loadedScheduleGames);
      scheduleGames = enrichTournamentScheduleStandings(loadedScheduleGames, team, standingsGames);
    } catch (error) {
      logScheduleWarning('Unable to load complete tournament standings.', 'tournament-standings-load', error, { teamId });
    }
  } else {
    scheduleGames = enrichTournamentScheduleStandings(loadedScheduleGames, team, loadedScheduleGames);
  }
  const trackedUids = getTrackedCalendarEventUidsFromLoadedGames(scheduleGames);

  const teamName = compactString(team.name) || teamId;
  const teamWithId = { ...team, id: team.id || teamId };
  const isStaff = isTeamStaff(teamWithId, user);
  const isRsvpReminderManager = isPublicRsvpReminderManager(teamWithId, user);
  teamChildren.forEach((child) => {
    child.teamName = child.teamName || teamName;
  });
  const availabilityPreferences = normalizeAvailabilityPreferences(team.availabilityPreferences);
  const visibleSessions = filterVisiblePracticeSessions(practiceSessions || [], scheduleGames);
  const sessionsByEventId = new Map<string, any>();
  const sessions: any[] = [];
  const matchedSessionIds = new Set<string>();

  visibleSessions.forEach((session: any) => {
    if (session?.eventId) sessionsByEventId.set(session.eventId, session);
    sessions.push({ ...session, _parsedDate: normalizeScheduleDate(session.date) });
  });

  for (const game of scheduleGames) {
    const isPractice = game.type === 'practice';
    const type = isPractice ? 'practice' : 'game';
    const isCancelled = isTerminalScheduleRecord(game);

    if (isPractice && game.isSeriesMaster && game.recurrence) {
      for (const occurrence of expandSchedulePracticeOccurrences(game)) {
        const date = normalizeScheduleDate(occurrence.date) || (occurrence.date ? new Date(occurrence.date) : null);
        if (!date) continue;
        const id = `${occurrence.masterId}__${occurrence.instanceDate}`;
        const session = resolvePracticeSessionForEvent({ id }, date, sessionsByEventId, sessions, matchedSessionIds);
        teamChildren.forEach((child) => {
          events.push(createScheduleEvent({
            teamId,
            teamName,
            sport: compactString(team.sport) || null,
            teamNotificationEmail: team.notificationEmail || null,
            child,
            id,
            type: 'practice',
            date,
            endDate: occurrence.end || occurrence.endDate || game.endDate || game.end || null,
            location: occurrence.location || 'TBD',
            locationDetail: compactString(occurrence.locationDetail) || game.locationDetail || null,
            opponent: 'TBD',
            title: occurrence.title || null,
            isDbGame: true,
            isCancelled,
            status: game.status || null,
            liveStatus: game.liveStatus || null,
            liveClockMs: game.liveClockMs ?? null,
            liveClockRunning: game.liveClockRunning ?? null,
            liveClockPeriod: game.liveClockPeriod || null,
            liveClockUpdatedAt: game.liveClockUpdatedAt || null,
            homeScore: game.homeScore ?? null,
            awayScore: game.awayScore ?? null,
            canUpdateScore: false,
            arrivalTime: game.arrivalTime || null,
            notes: compactString(occurrence.notes) || null,
            seasonLabel: game.seasonLabel || null,
            competitionType: game.competitionType || null,
            countsTowardSeasonRecord: game.countsTowardSeasonRecord ?? null,
            tournament: game.tournament || null,
            trackingEngine: game.trackingEngine || null,
            diamondScorebookInstanceId: game.diamondScorebookInstanceId || null,
            diamondRevision: game.diamondRevision ?? null,
            diamondProjectionStatus: game.diamondProjectionStatus || null,
            diamondProjectionComplete: game.diamondProjectionComplete === true,
            diamondProjectionRevision: game.diamondProjectionRevision ?? null,
            diamondProjectionCheckpointHash: game.diamondProjectionCheckpointHash || null,
            statTrackerConfigId: game.statTrackerConfigId || null,
            diamondStatConfigSnapshotHash: game.diamondStatConfigSnapshotHash || null,
            diamondProjectionHash: game.diamondProjectionHash || null,
            isPublicProjection: game.isPublicProjection === true,
            sourceType: game.sourceMetadata?.sourceType || game.source || 'db',
            sourceLabel: getScheduleSourceLabel(game),
            isImported: Boolean(game.sourceMetadata || game.source === 'calendar' || game.source === 'registration'),
            visibility: game.visibility || null,
            assignments: [],
            practiceAttendance: hasRecordedAttendance(session?.attendance) ? session.attendance : null,
            practiceHomePacket: hasHomePacket(session) ? session.homePacketContent : null,
            practiceSessionId: compactString(session?.id) || null,
            availabilityPreferences,
            isTeamAdmin: isRsvpReminderManager,
            isTeamStaff: isStaff,
            isTeamRsvpReminderManager: isRsvpReminderManager,
            gamePlan: game.gamePlan || null,
            rotationPlan: game.rotationPlan || null,
            rotationActual: game.rotationActual || null,
            coachingNotes: Array.isArray(game.coachingNotes) ? game.coachingNotes : []
          }));
        });
      }
    } else {
      const date = toEventDate(game.date);
      const id = compactString(game.id || game.gameId);
      if (!id) continue;
      const session = isPractice ? resolvePracticeSessionForEvent(game, date, sessionsByEventId, sessions, matchedSessionIds) : null;
      teamChildren.forEach((child) => {
        events.push(createScheduleEvent({
          teamId,
          teamName,
          sport: compactString(team.sport) || null,
          teamNotificationEmail: team.notificationEmail || null,
          child,
          id,
          type,
          date,
          endDate: game.endDate || game.end || game.endTime || null,
          location: game.location || 'TBD',
          locationDetail: game.locationDetail || null,
          opponent: game.opponent || (type === 'game' && game.opponentTeamName) || 'TBD',
          opponentTeamId: game.opponentTeamId || null,
          opponentTeamName: game.opponentTeamName || game.awayTeamName || null,
          opponentTeamPhoto: game.opponentTeamPhoto || null,
          sharedScheduleId: game.sharedScheduleId || null,
          sharedScheduleSourceTeamId: game.sharedScheduleSourceTeamId || null,
          sharedScheduleOpponentTeamId: game.sharedScheduleOpponentTeamId || null,
          sharedScheduleOpponentGameId: game.sharedScheduleOpponentGameId || null,
          hasReplayShareMarker: game.hasReplayShareMarker === true,
          counterpartTitle: teamName ? `vs. ${teamName}` : null,
          title: game.title || null,
          isDbGame: true,
          isCancelled,
          status: game.status || null,
          liveStatus: game.liveStatus || null,
          liveClockMs: game.liveClockMs ?? null,
          liveClockRunning: game.liveClockRunning ?? null,
          liveClockPeriod: game.liveClockPeriod || null,
          liveClockUpdatedAt: game.liveClockUpdatedAt || null,
          homeScore: game.homeScore ?? null,
          awayScore: game.awayScore ?? null,
          postGameNotes: game.postGameNotes || null,
          summary: game.summary || null,
          videoUrl: game.videoUrl || null,
          replayVideo: game.replayVideo || null,
          rawReplayState: game.rawReplayState,
          rawReplayLifecycle: game.rawReplayLifecycle,
          practiceFeedItems: Array.isArray(game.practiceFeedItems) ? game.practiceFeedItems : [],
          isSharedGame: game.isSharedGame === true,
          canUpdateScore: type === 'game' && hasScorekeepingTeamAccess(user, teamWithId, game, null),
          ...(STANDARD_LIVE_PLAYS_ENABLED ? livePlaysCandidateHints(user, teamWithId, game, date) : {}),
          isHome: game.isHome ?? null,
          kitColor: game.kitColor || null,
          arrivalTime: game.arrivalTime || null,
          notes: game.notes || null,
          seasonLabel: game.seasonLabel || null,
          competitionType: game.competitionType || null,
          countsTowardSeasonRecord: game.countsTowardSeasonRecord ?? null,
          tournament: game.tournament || null,
          trackingEngine: game.trackingEngine || null,
          diamondScorebookInstanceId:
            compactString(game.diamondScorebookInstanceId) || null,
          diamondRevision: game.diamondRevision ?? null,
          diamondProjectionStatus: game.diamondProjectionStatus || null,
          diamondProjectionComplete: game.diamondProjectionComplete === true,
          diamondProjectionRevision: game.diamondProjectionRevision ?? null,
          diamondProjectionCheckpointHash: game.diamondProjectionCheckpointHash || null,
          statTrackerConfigId: game.statTrackerConfigId || null,
          diamondStatConfigSnapshotHash: game.diamondStatConfigSnapshotHash || null,
          diamondProjectionHash: game.diamondProjectionHash || null,
          isPublicProjection: game.isPublicProjection === true,
          sourceType: game.sourceMetadata?.sourceType || game.source || 'db',
          sourceLabel: getScheduleSourceLabel(game),
          isImported: Boolean(game.sourceMetadata || game.source === 'calendar' || game.source === 'registration'),
          visibility: game.visibility || null,
          assignments: Array.isArray(game.assignments) ? game.assignments : [],
          rsvpSummary: game.rsvpSummary || null,
          practiceAttendance: isPractice && hasRecordedAttendance(session?.attendance) ? session.attendance : null,
          practiceHomePacket: isPractice && hasHomePacket(session) ? session.homePacketContent : null,
          practiceSessionId: isPractice ? compactString(session?.id) || null : null,
          availabilityPreferences,
          isTeamAdmin: isRsvpReminderManager,
          isTeamStaff: isStaff,
          canManageReplayVideo: canManageGameReplayVideo(teamWithId, user),
          canManageReplayVideoAsFullManager: getGameReplayManagerAccessLevel(teamWithId, user) === 'full',
          isTeamRsvpReminderManager: isRsvpReminderManager,
          gamePlan: game.gamePlan || null,
          rotationPlan: game.rotationPlan || null,
          rotationActual: game.rotationActual || null,
          coachingNotes: Array.isArray(game.coachingNotes) ? game.coachingNotes : []
        }));
      });
    }
  }

  const { calendarUrls, calendarResults } = await calendarLoadPromise;
  if (calendarResults.length > 0) {
    calendarResults.flat().forEach((calendarEvent: any) => {
      const calendarEventTrackingId = getCalendarEventTrackingId(calendarEvent);
      if (
        isCalendarOccurrenceTracked(calendarEventTrackingId, calendarEvent.dtstart, trackedUids)
        || isTrackedCalendarEvent(calendarEvent, trackedUids)
      ) return;
      const date = normalizeScheduleDate(calendarEvent.dtstart);
      if (!date) return;
      const hasConflict = scheduleGames.some((dbGame: any) => Math.abs(toEventDate(dbGame.date).getTime() - date.getTime()) < 60000);
      if (hasConflict) return;
      const isPractice = calendarEvent.isPublicProjection === true
        ? calendarEvent.type === 'practice'
        : isPracticeEvent(calendarEvent.summary);
      const type = isPractice ? 'practice' : 'game';
      const cleanSummary = calendarEvent.summary?.replace(/\[CANCELED\]\s*/gi, '') || '';
      const id = calendarEventTrackingId || `ics-${date.getTime()}`;
      const session = isPractice ? resolvePracticeSessionForEvent(calendarEvent, date, sessionsByEventId, sessions, matchedSessionIds) : null;
      teamChildren.forEach((child) => {
        events.push(createScheduleEvent({
          teamId,
          teamName,
          sport: compactString(team.sport) || null,
          teamNotificationEmail: team.notificationEmail || null,
          child,
          id,
          type,
          date,
          endDate: calendarEvent.dtend || calendarEvent.end || null,
          location: calendarEvent.location || 'TBD',
          locationDetail: getCalendarLocationDetail(calendarEvent.description),
          opponent: extractOpponent(cleanSummary, teamName),
          title: isPractice ? cleanSummary || 'Practice' : null,
          isDbGame: false,
          isCancelled: calendarEvent.status?.toUpperCase?.() === 'CANCELLED' || calendarEvent.summary?.includes('[CANCELED]'),
          sourceType: 'calendar',
          sourceLabel: 'Imported calendar',
          isImported: true,
          practiceAttendance: isPractice && hasRecordedAttendance(session?.attendance) ? session.attendance : null,
          practiceHomePacket: isPractice && hasHomePacket(session) ? session.homePacketContent : null,
          practiceSessionId: isPractice ? compactString(session?.id) || null : null,
          availabilityPreferences,
          isTeamAdmin: isRsvpReminderManager,
          isTeamStaff: isStaff,
          isTeamRsvpReminderManager: isRsvpReminderManager
        }));
      });
    });
  }

  sessions
    .filter((session) => session._parsedDate && !(session.id && matchedSessionIds.has(session.id)))
    .forEach((session) => {
      teamChildren.forEach((child) => {
        events.push(createScheduleEvent({
          teamId,
          teamName,
          sport: compactString(team.sport) || null,
          teamNotificationEmail: team.notificationEmail || null,
          child,
          id: compactString(session.eventId || session.id),
          type: 'practice',
          date: session._parsedDate,
          endDate: session.endDate || session.end || null,
          location: session.location || 'TBD',
          opponent: null,
          title: session.title || 'Practice',
          isDbGame: false,
          sourceType: 'practice-session',
          sourceLabel: 'Practice packet',
          isImported: false,
          practiceAttendance: hasRecordedAttendance(session?.attendance) ? session.attendance : null,
          practiceHomePacket: hasHomePacket(session) ? session.homePacketContent : null,
          practiceSessionId: compactString(session?.id) || null,
          availabilityPreferences,
          isTeamAdmin: isRsvpReminderManager,
          isTeamStaff: isStaff,
          isTeamRsvpReminderManager: isRsvpReminderManager
        }));
      });
    });

  events.forEach((event) => {
    event.calendarUrls = calendarUrls;
  });

  return events;
}

export async function loadTeamOverviewSchedule(teamId: string, teamName: string, user: AuthUser | null): Promise<ParentScheduleEvent[]> {
  const normalizedTeamId = compactString(teamId);
  if (!normalizedTeamId || !user?.uid) return [];

  const scope = await loadParentScheduleScope(user);
  const hasTeamAccess = scope.children.some((child) => child.teamId === normalizedTeamId)
    || scope.staffTeams?.some((team) => team.teamId === normalizedTeamId) === true;
  if (!hasTeamAccess) return [];

  const normalizedTeamName = compactString(teamName) || normalizedTeamId;
  return buildTeamSchedule(normalizedTeamId, [{
    teamId: normalizedTeamId,
    teamName: normalizedTeamName,
    playerId: `staff-team-${normalizedTeamId}`,
    playerName: normalizedTeamName,
    isStaffTeamScope: true
  }], user);
}

async function buildTargetedTeamScheduleEvent(
  teamId: string,
  eventId: string,
  teamChildren: ParentScheduleChild[],
  user: AuthUser,
  delegatedTeamContext: Record<string, unknown> | null = null,
  sharedGamePath = ''
) {
  const occurrenceMatch = eventId.match(/^(.*)__([0-9]{4}-[0-9]{2}-[0-9]{2})$/);
  const [team, initialGame] = await Promise.all([
    delegatedTeamContext ? Promise.resolve(delegatedTeamContext) : loadTeam(teamId),
    loadGameById(teamId, eventId, sharedGamePath)
  ]);
  if (!team) return [];

  const loadedGame = initialGame || (occurrenceMatch?.[1]
    ? await loadGameById(teamId, occurrenceMatch[1]).catch(() => null)
    : null);
  if (!loadedGame) return [];

  const tournamentGroup = hasTournamentScheduleGames([loadedGame])
    ? getTournamentScheduleGroupQuery(loadedGame)
    : null;
  let game = loadedGame;
  if (tournamentGroup) {
    try {
      const standingsGames = mergeLoadedGameWithStandingsPool(
        loadedGame,
        await loadGames(teamId, { tournamentGroups: [tournamentGroup] })
      );
      game = enrichTournamentScheduleStandings([loadedGame], team, standingsGames)[0];
    } catch (error) {
      logScheduleWarning('Unable to load complete tournament standings.', 'tournament-standings-load', error, { teamId });
    }
  }

  const teamName = compactString(team.name) || teamId;
  const teamWithId = { ...team, id: team.id || teamId };
  const isPractice = game.type === 'practice';
  const type = isPractice ? 'practice' : 'game';
  const availabilityPreferences = normalizeAvailabilityPreferences(team.availabilityPreferences);
  const isStaff = isTeamStaff(teamWithId, user);
  const isRsvpReminderManager = isPublicRsvpReminderManager(teamWithId, user);
  const session = isPractice ? await loadPracticeSessionByEventId(teamId, eventId).catch(() => null) : null;
  const date = toEventDate(game.date);
  const normalizedId = compactString(game.id || game.gameId || eventId);
  const isCancelled = isTerminalScheduleRecord(game);
  if (!normalizedId) return [];

  if (isPractice && game.isSeriesMaster && game.recurrence) {
    const occurrenceDateKey = occurrenceMatch?.[2] || null;
    if (!occurrenceDateKey) return [];
    const occurrence = expandSchedulePracticeOccurrences(game).find((candidate) => (
      compactString(candidate?.instanceDate) === occurrenceDateKey ||
      compactString(`${candidate?.masterId || normalizedId}__${candidate?.instanceDate || ''}`) === eventId
    ));
    if (!occurrence) return [];

    const occurrenceDate = normalizeScheduleDate(occurrence.date) || (occurrence.date ? new Date(occurrence.date) : null);
    if (!occurrenceDate) return [];
    return teamChildren.map((child) => createScheduleEvent({
      teamId,
      teamName,
      sport: compactString(team.sport) || null,
      teamNotificationEmail: team.notificationEmail || null,
      child,
      id: eventId,
      type: 'practice',
      date: occurrenceDate,
      endDate: occurrence.end || occurrence.endDate || game.endDate || game.end || null,
      location: occurrence.location || 'TBD',
      locationDetail: compactString(occurrence.locationDetail) || game.locationDetail || null,
      opponent: 'TBD',
      title: occurrence.title || null,
      isDbGame: true,
      isCancelled,
      status: game.status || null,
      liveStatus: game.liveStatus || null,
      liveClockMs: game.liveClockMs ?? null,
      liveClockRunning: game.liveClockRunning ?? null,
      liveClockPeriod: game.liveClockPeriod || null,
      liveClockUpdatedAt: game.liveClockUpdatedAt || null,
      homeScore: game.homeScore ?? null,
      awayScore: game.awayScore ?? null,
      canUpdateScore: false,
      arrivalTime: game.arrivalTime || null,
      notes: game.notes || null,
      seasonLabel: game.seasonLabel || null,
      competitionType: game.competitionType || null,
      countsTowardSeasonRecord: game.countsTowardSeasonRecord ?? null,
      tournament: game.tournament || null,
      trackingEngine: game.trackingEngine || null,
      diamondScorebookInstanceId: game.diamondScorebookInstanceId || null,
      diamondRevision: game.diamondRevision ?? null,
      diamondProjectionStatus: game.diamondProjectionStatus || null,
      diamondProjectionComplete: game.diamondProjectionComplete === true,
      diamondProjectionRevision: game.diamondProjectionRevision ?? null,
      diamondProjectionCheckpointHash: game.diamondProjectionCheckpointHash || null,
      statTrackerConfigId: game.statTrackerConfigId || null,
      diamondStatConfigSnapshotHash: game.diamondStatConfigSnapshotHash || null,
      diamondProjectionHash: game.diamondProjectionHash || null,
      isPublicProjection: game.isPublicProjection === true,
      sourceType: game.sourceMetadata?.sourceType || game.source || 'db',
      sourceLabel: getScheduleSourceLabel(game),
      isImported: Boolean(game.sourceMetadata || game.source === 'calendar' || game.source === 'registration'),
      visibility: game.visibility || null,
      assignments: Array.isArray(game.assignments) ? game.assignments : [],
      rsvpSummary: game.rsvpSummary || null,
      practiceAttendance: hasRecordedAttendance(session?.attendance) ? session?.attendance : null,
      practiceHomePacket: hasHomePacket(session) ? session?.homePacketContent : null,
      practiceSessionId: compactString(session?.id) || null,
      availabilityPreferences,
      isTeamAdmin: isRsvpReminderManager,
      isTeamStaff: isStaff,
      isTeamRsvpReminderManager: isRsvpReminderManager,
      gamePlan: game.gamePlan || null,
      rotationPlan: game.rotationPlan || null,
      rotationActual: game.rotationActual || null,
      coachingNotes: Array.isArray(game.coachingNotes) ? game.coachingNotes : []
    }));
  }

  teamChildren.forEach((child) => {
    child.teamName = child.teamName || teamName;
  });

  return teamChildren.map((child) => createScheduleEvent({
    teamId,
    teamName,
    sport: compactString(team.sport) || null,
    teamNotificationEmail: team.notificationEmail || null,
    child,
    id: normalizedId,
    type,
    date,
    endDate: game.endDate || game.end || game.endTime || null,
    location: game.location || 'TBD',
    locationDetail: game.locationDetail || null,
    opponent: game.opponent || (type === 'game' && game.opponentTeamName) || 'TBD',
    opponentTeamId: game.opponentTeamId || null,
    opponentTeamName: game.opponentTeamName || game.awayTeamName || null,
    opponentTeamPhoto: game.opponentTeamPhoto || null,
    sharedScheduleId: game.sharedScheduleId || null,
    sharedScheduleSourceTeamId: game.sharedScheduleSourceTeamId || null,
    sharedScheduleOpponentTeamId: game.sharedScheduleOpponentTeamId || null,
    sharedScheduleOpponentGameId: game.sharedScheduleOpponentGameId || null,
    hasReplayShareMarker: game.hasReplayShareMarker === true,
    counterpartTitle: teamName ? `vs. ${teamName}` : null,
    title: game.title || null,
    isDbGame: true,
    isCancelled,
    status: game.status || null,
    liveStatus: game.liveStatus || null,
    liveClockMs: game.liveClockMs ?? null,
    liveClockRunning: game.liveClockRunning ?? null,
    liveClockPeriod: game.liveClockPeriod || null,
    liveClockUpdatedAt: game.liveClockUpdatedAt || null,
    homeScore: game.homeScore ?? null,
    awayScore: game.awayScore ?? null,
    ...(isPractice ? {} : {
      postGameNotes: game.postGameNotes || null,
      summary: game.summary || null,
      practiceFeedItems: Array.isArray(game.practiceFeedItems) ? game.practiceFeedItems : []
    }),
    videoUrl: game.videoUrl || null,
    replayVideo: game.replayVideo || null,
    rawReplayState: game.rawReplayState,
    rawReplayLifecycle: game.rawReplayLifecycle,
    isSharedGame: game.isSharedGame === true,
    canUpdateScore: type === 'game' && hasScorekeepingTeamAccess(user, teamWithId, game, null),
    ...(STANDARD_LIVE_PLAYS_ENABLED ? livePlaysCandidateHints(user, teamWithId, game, date) : {}),
    isHome: game.isHome ?? null,
    kitColor: game.kitColor || null,
    arrivalTime: game.arrivalTime || null,
    notes: game.notes || null,
    seasonLabel: game.seasonLabel || null,
    competitionType: game.competitionType || null,
    countsTowardSeasonRecord: game.countsTowardSeasonRecord ?? null,
    tournament: game.tournament || null,
    trackingEngine: game.trackingEngine || null,
    diamondScorebookInstanceId:
      compactString(game.diamondScorebookInstanceId) || null,
    diamondRevision: game.diamondRevision ?? null,
    diamondProjectionStatus: game.diamondProjectionStatus || null,
    diamondProjectionComplete: game.diamondProjectionComplete === true,
    diamondProjectionRevision: game.diamondProjectionRevision ?? null,
    diamondProjectionCheckpointHash: game.diamondProjectionCheckpointHash || null,
    statTrackerConfigId: game.statTrackerConfigId || null,
    diamondStatConfigSnapshotHash: game.diamondStatConfigSnapshotHash || null,
    diamondProjectionHash: game.diamondProjectionHash || null,
    isPublicProjection: game.isPublicProjection === true,
    sourceType: game.sourceMetadata?.sourceType || game.source || 'db',
    sourceLabel: getScheduleSourceLabel(game),
    isImported: Boolean(game.sourceMetadata || game.source === 'calendar' || game.source === 'registration'),
    visibility: game.visibility || null,
    assignments: Array.isArray(game.assignments) ? game.assignments : [],
    rsvpSummary: game.rsvpSummary || null,
    practiceAttendance: isPractice && hasRecordedAttendance(session?.attendance) ? session.attendance : null,
    practiceHomePacket: isPractice && hasHomePacket(session) ? session.homePacketContent : null,
    practiceSessionId: isPractice ? compactString(session?.id) || null : null,
    availabilityPreferences,
    isTeamAdmin: isRsvpReminderManager,
    isTeamStaff: isStaff,
    canManageReplayVideo: canManageGameReplayVideo(teamWithId, user),
    canManageReplayVideoAsFullManager: getGameReplayManagerAccessLevel(teamWithId, user) === 'full',
    isTeamRsvpReminderManager: isRsvpReminderManager,
    gamePlan: game.gamePlan || null,
    rotationPlan: game.rotationPlan || null,
    rotationActual: game.rotationActual || null,
    coachingNotes: Array.isArray(game.coachingNotes) ? game.coachingNotes : []
  }));
}

function getRsvpPlayerIds(rsvp: any) {
  const directIds = Array.isArray(rsvp?.playerIds) ? rsvp.playerIds : [];
  const ids = [
    ...directIds,
    rsvp?.playerId,
    rsvp?.childId
  ].map((value) => compactString(value)).filter(Boolean);
  return [...new Set(ids)];
}

function rsvpTimestampMillis(rsvp: any) {
  const value = rsvp?.respondedAt || rsvp?.updatedAt || rsvp?.createdAt;
  const date = normalizeScheduleDate(value);
  return date?.getTime() || 0;
}

function isPlayerSpecificRsvpOverride(rsvp: any, playerId: string) {
  const responderUserId = compactString(rsvp?.userId);
  const documentId = compactString(rsvp?.id);
  return Boolean(responderUserId && documentId === `${responderUserId}__${playerId}`);
}

function resolveMyRsvpNotesByChildForGame(allScheduleEvents: ParentScheduleEvent[], teamId: string, gameId: string, rsvps: any[], userId: string) {
  const scopedPlayerIds = [...new Set((Array.isArray(allScheduleEvents) ? allScheduleEvents : [])
    .filter((event) => event.teamId === teamId && event.id === gameId)
    .map((event) => event.childId)
    .filter(Boolean))];
  const scopedSet = new Set(scopedPlayerIds);
  const byChild = new Map<string, { note: string; respondedAtMillis: number; playerSpecific: boolean }>();

  (Array.isArray(rsvps) ? rsvps : []).forEach((rsvp) => {
    if (String(rsvp?.userId || '') !== userId) return;
    const note = compactString(rsvp?.note);
    const playerIds = getRsvpPlayerIds(rsvp);
    const scopedPlayerIdsForRsvp = playerIds.length ? playerIds : scopedPlayerIds;
    const respondedAtMillis = rsvpTimestampMillis(rsvp);

    scopedPlayerIdsForRsvp.forEach((playerId) => {
      if (!scopedSet.has(playerId)) return;
      const existing = byChild.get(playerId);
      const playerSpecific = isPlayerSpecificRsvpOverride(rsvp, playerId);
      if (!existing
        || (playerSpecific && !existing.playerSpecific)
        || (playerSpecific === existing.playerSpecific && respondedAtMillis >= existing.respondedAtMillis)) {
        byChild.set(playerId, { note, respondedAtMillis, playerSpecific });
      }
    });
  });

  return Object.fromEntries([...byChild.entries()].map(([playerId, value]) => [playerId, value.note]));
}

async function hydrateEventDetails(events: ParentScheduleEvent[], user: AuthUser, includeOptionalDetails = true) {
  const uniqueEvents = new Map(events
    .filter((event) => event.isDbGame && !event.isCancelled && event.teamId && event.id)
    .map((event) => [JSON.stringify([event.teamId, event.id]), event]));

  const authoritativeRsvpEvents: ParentScheduleEvent[] = [];
  const authoritativeRsvpResponseEvents: ParentScheduleEvent[] = [];
  await Promise.all([...uniqueEvents.values()].map(async ({ teamId, id: gameId }) => {
    const matchingEvents = events.filter((event) => event.teamId === teamId && event.id === gameId);
    const firstEvent = matchingEvents[0];
    if (!firstEvent) return;

    const isTeamStaff = matchingEvents.some((event) => event.isTeamStaff === true || event.isTeamAdmin === true);
    const canManageTeamRequests = matchingEvents.some((event) => event.isTeamAdmin === true);
    const hydration = isTeamStaff
      ? await loadCachedEventHydrationDetails(
        teamId,
        gameId,
        user.uid,
        matchingEvents.map((event) => event.childId),
        canManageTeamRequests,
        includeOptionalDetails
      )
      : await loadCachedOwnEventHydrationDetails(matchingEvents, user.uid, includeOptionalDetails);
    const { rsvps: loadedRsvps, rsvpsLoaded } = hydration;
    const ownRsvpNotes = rsvpsLoaded
      ? await mergeOwnRsvpNotes(teamId, gameId, loadedRsvps, user.uid)
      : { rsvps: loadedRsvps, noteReadsComplete: false };
    const rsvps = ownRsvpNotes.rsvps;
    const myRsvpByChild = resolveMyRsvpByChildForGame(events, teamId, gameId, rsvps, user.uid);
    const myRsvpNotesByChild = resolveMyRsvpNotesByChildForGame(events, teamId, gameId, rsvps, user.uid);
    const summary = firstEvent.rsvpSummary || summarizeRsvps(rsvps);
    const rideshareSummary = hydration.ride?.isCurrent()
      ? getEventRideshareSummary(hydration.ride.offers) as ScheduleRideSummary
      : null;
    const assignments = hydration.claimsLoaded
      ? mergeAssignmentsWithClaims(firstEvent.assignments, hydration.claims) as ScheduleAssignment[]
      : null;
    const preferences = firstEvent.availabilityPreferences || {};
    const isTeamAdmin = matchingEvents.some((event) => event.isTeamAdmin === true);
    const availabilityNotesVisible = canViewAvailabilityNotes(preferences, isTeamAdmin);
    const availabilityNotes = buildAvailabilityNoteRows(rsvps, preferences, isTeamAdmin);

    matchingEvents.forEach((event) => {
      if (rsvpsLoaded) {
        event.myRsvp = normalizeRsvpResponse(myRsvpByChild[event.childId]);
        if (!ownRsvpNotes.noteReadsComplete) {
          authoritativeRsvpResponseEvents.push(event);
        }
      }
      if (rsvpsLoaded && ownRsvpNotes.noteReadsComplete) {
        event.myRsvpNote = myRsvpNotesByChild[event.childId] || null;
        event.myRsvpNoteHydrated = true;
        authoritativeRsvpEvents.push(event);
      }
      event.rsvpSummary = summary;
      if (rideshareSummary) {
        event.rideshareSummary = rideshareSummary;
      }
      if (assignments) {
        event.assignments = assignments;
        event.openAssignmentCount = countOpenScheduleAssignments(assignments);
        event.assignmentClaimsHydrated = true;
      }
      event.availabilityNotesVisible = availabilityNotesVisible;
      event.availabilityNotes = availabilityNotes;
    });
  }));

  reconcileSessionRsvpResponses(authoritativeRsvpResponseEvents, user.uid);
  return authoritativeRsvpEvents;
}

function shouldEagerlyHydrateParentHomeEvent(event: ParentScheduleEvent, nowMs = Date.now()) {
  const eventTime = event.date?.getTime?.();
  if (!Number.isFinite(eventTime)) return false;
  return eventTime >= nowMs - parentHomeHydrationLookBehindMs
    && eventTime <= nowMs + parentHomeHydrationLookAheadMs;
}

type RideReadOwner = { isCurrent: () => boolean; userId?: string; inFlightScope: string };

function rideSessionUid() {
  return compactString(isNativeRuntime() ? getNativeAuthUserId() : firebaseAuth.currentUser?.uid);
}

async function loadCachedRideOffers(
  teamId: string, gameId: string, readScope: Partial<RideRequestReadScope>, force = false, caller?: RideReadOwner
) {
  const scope = normalizeRideRequestReadScope(readScope);
  const sdk = firebaseAuth.currentUser;
  const uid = rideSessionUid();
  const expected = caller?.userId || scope.requesterUserId;
  if ((caller?.userId && caller.userId !== uid) || (expected && sdk && sdk.uid !== expected)
    || (expected && uid && uid !== expected) || (caller && !caller.isCurrent())) {
    throw new Error('Rideshare view changed.');
  }

  const baseKey = getScheduleEventRideOffersCacheKey(teamId, gameId);
  const cacheKey = getScheduleEventRideOffersCacheKey(teamId, gameId, scope);
  const keys = rideOfferCacheKeysByEvent.get(baseKey) ?? new Map<string, RideCacheOwner>();
  rideOfferCacheKeysByEvent.set(baseKey, keys);
  const previous = keys.get(cacheKey);
  const owner = previous && previous.sdk === sdk && previous.uid === uid ? previous : { sdk, uid };
  if (previous && previous !== owner) invalidateCachedAppData(cacheKey);
  keys.set(cacheKey, owner);

  const ownsKey = () => rideOfferCacheKeysByEvent.get(baseKey)?.get(cacheKey) === owner
    && firebaseAuth.currentUser === sdk && rideSessionUid() === uid;
  const isCurrent = () => ownsKey() && (!caller || caller.isCurrent());
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('Rideshare view changed.');
  };
  const offers = await loadCachedAppData(
    cacheKey,
    () => loadRideOffers(teamId, gameId, scope, assertCurrent),
    {
      ttlMs: scheduleHydrationCacheTtlMs, persist: false, force,
      inFlightScope: caller?.inFlightScope, shouldCache: isCurrent
    }
  );
  // The panel owns delivery of already dispatched reads. Hydration can still
  // be waiting on claims or notes, including for cache hits and joined loads.
  return { offers, isCurrent, ownsKey };
}

function loadCachedAssignmentClaims(teamId: string, gameId: string) {
  return loadCachedAppData(
    getScheduleEventAssignmentClaimsCacheKey(teamId, gameId),
    () => loadAssignmentClaims(teamId, gameId),
    { ttlMs: scheduleHydrationCacheTtlMs, persist: false }
  );
}

async function loadCachedEventHydrationDetails(
  teamId: string,
  gameId: string,
  userId: string,
  childIds: string[],
  canManageTeamRequests: boolean,
  includeOptionalDetails = true
) {
  const rsvpsPromise = loadCachedAppData(
    getScheduleEventHydrationCacheKey(teamId, gameId),
    () => loadRsvps(teamId, gameId),
    { ttlMs: scheduleHydrationCacheTtlMs, persist: false }
  );
  const results = await Promise.allSettled([
    rsvpsPromise,
    ...(includeOptionalDetails ? [loadCachedRideOffers(teamId, gameId, {
      requesterUserId: userId,
      childIds,
      canManageTeamRequests
    }), loadCachedAssignmentClaims(teamId, gameId)] : [])
  ]);
  const [rsvpsResult, offersResult, claimsResult] = results;
  if (rsvpsResult.status === 'rejected' && (!includeOptionalDetails || results.every((result) => result.status === 'rejected'))) {
    throw (rsvpsResult as PromiseRejectedResult).reason;
  }
  return {
    rsvps: rsvpsResult.status === 'fulfilled' ? rsvpsResult.value : [],
    rsvpsLoaded: rsvpsResult.status === 'fulfilled',
    ride: offersResult?.status === 'fulfilled' && offersResult.value.isCurrent() ? offersResult.value : null,
    claims: claimsResult?.status === 'fulfilled' ? claimsResult.value : {},
    claimsLoaded: claimsResult?.status === 'fulfilled'
  };
}

async function loadCachedOwnEventHydrationDetails(events: ParentScheduleEvent[], userId: string, includeOptionalDetails = true) {
  const firstEvent = events[0];
  const teamId = firstEvent?.teamId || '';
  const gameId = firstEvent?.id || '';
  const normalizedPlayerIds = uniqueNonEmptyStrings(events.map((event) => event.childId)).sort();
  const rsvpsPromise = loadCachedAppData(
    `${getScheduleEventHydrationCacheKey(teamId, gameId)}:own:${userId}:${normalizedPlayerIds.join(',')}`,
    () => loadOwnRsvps(teamId, gameId, userId, normalizedPlayerIds),
    { ttlMs: scheduleHydrationCacheTtlMs, persist: false }
  );
  const results = await Promise.allSettled([
    rsvpsPromise,
    ...(includeOptionalDetails ? [loadCachedRideOffers(teamId, gameId, {
      requesterUserId: userId,
      childIds: normalizedPlayerIds,
      canManageTeamRequests: false
    }), loadCachedAssignmentClaims(teamId, gameId)] : [])
  ]);
  const [rsvpsResult, offersResult, claimsResult] = results;
  if (rsvpsResult.status === 'rejected' && (!includeOptionalDetails || results.every((result) => result.status === 'rejected'))) {
    throw (rsvpsResult as PromiseRejectedResult).reason;
  }
  return {
    rsvps: rsvpsResult.status === 'fulfilled' ? rsvpsResult.value : [],
    rsvpsLoaded: rsvpsResult.status === 'fulfilled',
    ride: offersResult?.status === 'fulfilled' && offersResult.value.isCurrent() ? offersResult.value : null,
    claims: claimsResult?.status === 'fulfilled' ? claimsResult.value : {},
    claimsLoaded: claimsResult?.status === 'fulfilled'
  };
}

export async function hydrateParentScheduleEventOptionalDetails(
  schedule: ParentScheduleLoadResult, view?: { userId: string; isCurrent: () => boolean }
) {
  const caller = view && { ...view, inFlightScope: 'ride-detail:' + ++rideDetailGeneration };
  const userId = compactString(firebaseAuth.currentUser?.uid);
  const rideChecks = new Map<ParentScheduleEvent, () => boolean>();
  const hydratedSchedule = {
    ...schedule,
    events: schedule.events.map((event) => ({ ...event }))
  };
  const uniqueEvents = [...new Map(hydratedSchedule.events
    .filter((event) => event.isDbGame && !event.isCancelled && event.teamId && event.id)
    .map((event) => [JSON.stringify([event.teamId, event.id]), event])).values()];

  await Promise.all(uniqueEvents.map(async (firstEvent) => {
    const matchingEvents = hydratedSchedule.events.filter((event) => event.teamId === firstEvent.teamId && event.id === firstEvent.id);
    const canManageTeamRequests = matchingEvents.some((event) => event.isTeamAdmin === true);
    const [offersResult, claimsResult] = await Promise.allSettled([
      loadCachedRideOffers(firstEvent.teamId, firstEvent.id, {
        requesterUserId: userId,
        childIds: matchingEvents.map((event) => event.childId),
        canManageTeamRequests
      }, false, caller),
      loadCachedAssignmentClaims(firstEvent.teamId, firstEvent.id)
    ]);
    matchingEvents.forEach((event) => {
      if (offersResult.status === 'fulfilled' && offersResult.value.isCurrent()) {
        rideChecks.set(event, offersResult.value.isCurrent);
        event.rideshareSummary = getEventRideshareSummary(offersResult.value.offers) as ScheduleRideSummary;
      }
      if (claimsResult.status === 'fulfilled') {
        event.assignments = mergeAssignmentsWithClaims(event.assignments, claimsResult.value) as ScheduleAssignment[];
        event.openAssignmentCount = countOpenScheduleAssignments(event.assignments);
        event.assignmentClaimsHydrated = true;
      }
    });
  }));
  return {
    ...hydratedSchedule,
    ...(view && { canApplyRide: (event: ParentScheduleEvent) => rideChecks.get(event)?.() === true })
  };
}

export async function hydrateParentScheduleDetails(schedule: ParentScheduleLoadResult, user: AuthUser | null): Promise<ParentScheduleLoadResult> {
  if (!user?.uid || !schedule.events.length) {
    return schedule;
  }
  const hydratedEvents = schedule.events.filter((event) => shouldEagerlyHydrateParentHomeEvent(event));
  const authoritativeEvents = await hydrateEventDetails(hydratedEvents, user);
  finalizeSessionRsvpHydration(hydratedEvents, authoritativeEvents, user.uid);
  return schedule;
}

// Team card counts can share an in-flight lookup, but must not use settled
// staff access from navigation. Invalidation also discards pending work.
const currentScheduleStaffLoads = new WeakMap<AuthUser, { token: string; promise: Promise<StaffTeamsLoadResult> }>();

function loadCurrentScheduleStaffTeams(user: AuthUser, profile: Record<string, unknown>) {
  const token = getStaffDiscoveryToken(user);
  const pending = currentScheduleStaffLoads.get(user);
  if (pending?.token === token) return pending.promise;
  const promise = loadStaffTeams(user, Promise.resolve(profile))
    .catch(() => ({ teams: [], isPartial: true }))
    .finally(() => {
      if (currentScheduleStaffLoads.get(user)?.promise === promise) currentScheduleStaffLoads.delete(user);
    });
  currentScheduleStaffLoads.set(user, { token, promise });
  return promise;
}

async function loadScheduleStaffTeams(
  user: AuthUser,
  profile: Record<string, unknown>,
  options: ParentScheduleLoadOptions
) {
  let staffTeamResult: StaffTeamsLoadResult;
  if (options.parentScope?.staffTeams) {
    staffTeamResult = { teams: options.parentScope.staffTeams, isPartial: options.parentScope.isPartial === true };
  } else if (options.requireCurrentSources) {
    staffTeamResult = await loadCurrentScheduleStaffTeams(user, profile);
  } else if (options.previewParentChildren || (!options.targetTeamId && !options.delegatedGameId
    && getCurrentStaffDiscovery(user, getStaffDiscoveryToken(user))?.cached)) {
    staffTeamResult = await loadSharedVerifiedStaffTeams(
      user, Promise.resolve(profile), options, options.forceStaffDiscovery === true || options.force === true
    );
  } else if (options.nativeStaffTeamsLoader) {
    try {
      const sharedResult = await options.nativeStaffTeamsLoader();
      staffTeamResult = {
        teams: sharedResult.teams.filter((team: any) => team?.id && isTeamActive(team)),
        isPartial: sharedResult.isPartial,
        verifiedByHttp: true,
        httpAttempted: true
      };
      if (staffTeamResult.isPartial) {
        const retryResult = await loadStaffTeams(user, Promise.resolve(profile));
        const teamsById = new Map<string, any>();
        [...staffTeamResult.teams, ...retryResult.teams].forEach((team: any) => {
          const teamId = compactString(team?.id || team?.teamId);
          if (teamId) teamsById.set(teamId, team);
        });
        staffTeamResult = {
          ...retryResult,
          teams: [...teamsById.values()]
        };
      }
    } catch {
      staffTeamResult = await loadStaffTeams(user, Promise.resolve(profile)).catch(() => ({ teams: [], isPartial: true }));
    }
  } else {
    staffTeamResult = await loadStaffTeams(user, Promise.resolve(profile)).catch(() => ({ teams: [], isPartial: true }));
  }
  return staffTeamResult;
}

async function buildParentScheduleTeamChildren(
  user: AuthUser,
  profile: Record<string, unknown>,
  options: ParentScheduleLoadOptions = {},
  onVerifiedChildren?: (children: ParentScheduleChild[]) => void
) {
  const expandStaffPlayers = options.expandStaffPlayers !== false;
  const targetTeamId = compactString(options.targetTeamId);
  const delegatedGameId = compactString(options.delegatedGameId);
  const staffPromise = loadScheduleStaffTeams(user, profile, options);
  const childResult: ParentScheduleChildrenResult = options.parentScope?.children
    ? {
        children: options.parentScope.children.filter((child) => !targetTeamId || child.teamId === targetTeamId),
        isPartial: options.parentScope.isPartial === true
      }
    : await resolveParentScheduleChildren(user, profile as Record<string, unknown>, { targetTeamId });
  const children = childResult.children;
  // Children come from the existing access/active checks or a trusted complete scope.
  // Home may preview that subset while independent staff discovery continues.
  if (children.length) onVerifiedChildren?.(children);
  const byTeam = new Map<string, ParentScheduleChild[]>();
  const delegatedTeamContexts = new Map<string, Record<string, unknown>>();
  children.forEach((child) => {
    if (!byTeam.has(child.teamId)) byTeam.set(child.teamId, []);
    byTeam.get(child.teamId)?.push(child);
  });

  const staffTeamResult = await staffPromise;
  const staffTeams = staffTeamResult.teams.filter((team: any) => (
    !targetTeamId || compactString(team?.id || team?.teamId) === targetTeamId
  ));
  await mapWithConcurrency(staffTeams, parentScheduleTeamConcurrency, async (team: any) => {
    const teamId = compactString(team?.id || team?.teamId);
    if (!teamId) return;
    const teamName = compactString(team?.name || team?.teamName) || teamId;
    const existingPlayerIds = new Set((byTeam.get(teamId) || []).map((child) => child.playerId));
    if (!expandStaffPlayers) {
      if (!existingPlayerIds.size) {
        byTeam.set(teamId, [{
          teamId,
          teamName,
          playerId: `staff-team-${teamId}`,
          playerName: teamName,
          isLinkedParentChild: false,
          isStaffTeamScope: true
        }]);
      }
      return;
    }
    const players = await loadPlayers(teamId).catch(() => []);
    const staffChildren = (Array.isArray(players) ? players : [])
      .filter((player: any) => player?.active !== false && compactString(player?.id) && !existingPlayerIds.has(compactString(player.id)))
      .map((player: any) => ({
        teamId,
        teamName,
        playerId: compactString(player.id),
        playerName: compactString(player.name) || compactString(player.displayName) || 'Player',
        isLinkedParentChild: false
      }));
    if (staffChildren.length) {
      byTeam.set(teamId, [...(byTeam.get(teamId) || []), ...staffChildren]);
    }
  });

  const hasParentOrStaffTargetAccess = !targetTeamId
    || children.some((child) => child.teamId === targetTeamId)
    || staffTeams.some((team: any) => compactString(team?.id || team?.teamId) === targetTeamId);
  if (targetTeamId && delegatedGameId && !hasParentOrStaffTargetAccess) {
    const delegatedTeam = markDelegatedTeamContext(
      await getDelegatedTeamContext(targetTeamId, delegatedGameId).catch(() => null)
    );
    const delegatedAccess = delegatedTeam?.delegatedAccess;
    const hasDelegatedScheduleEventAccess = Boolean(
      delegatedTeam
      && compactString(delegatedTeam.id) === targetTeamId
      && delegatedAccess
      && typeof delegatedAccess === 'object'
      && !Array.isArray(delegatedAccess)
      && (
        (delegatedAccess as Record<string, unknown>).full === true
        || (delegatedAccess as Record<string, unknown>).parent === true
        || (delegatedAccess as Record<string, unknown>).scorekeeping === true
        || canManageGameReplayVideo(delegatedTeam, user)
      )
    );
    if (hasDelegatedScheduleEventAccess && delegatedTeam) {
      delegatedTeamContexts.set(targetTeamId, delegatedTeam);
      const teamName = compactString(delegatedTeam.name || delegatedTeam.teamName) || targetTeamId;
      byTeam.set(targetTeamId, [{
        teamId: targetTeamId,
        teamName,
        playerId: `delegated-team-${targetTeamId}`,
        playerName: 'Game Day',
        isLinkedParentChild: false,
        isStaffTeamScope: true
      }]);
    }
  }

  const targetAccessVerified = !targetTeamId
    || children.some((child) => child.teamId === targetTeamId)
    || staffTeams.some((team: any) => compactString(team?.id || team?.teamId) === targetTeamId)
    || delegatedTeamContexts.has(targetTeamId);
  if (targetTeamId && !targetAccessVerified && childResult.isPartial !== true && staffTeamResult.isPartial !== true) {
    throw new Error('You do not have permission to load this team schedule.');
  }
  return {
    children,
    byTeam,
    staffTeams,
    delegatedTeamContexts,
    targetAccessVerified,
    familyIncomplete: childResult.isPartial,
    staffTeamsPartial: staffTeamResult.isPartial,
    isParentScopePartial: options.requireCurrentSources
      ? childResult.isPartial
      : !(targetTeamId && targetAccessVerified) && (childResult.isPartial || staffTeamResult.isPartial)
  };
}

/**
 * Resolve already-cached schedule events for a route target from the parent
 * schedule summary cache, so ScheduleEventDetail can warm-start from known data
 * instead of showing a cold full-page skeleton (#2649). Returns every matching
 * child-event row for the event.
 */
export function resolveCachedParentScheduleEvents(
  userId: string,
  teamId: string,
  eventId: string
): ParentScheduleEvent[] {
  const normalizedTeamId = compactString(teamId);
  const normalizedEventId = compactString(eventId);
  if (!userId || !normalizedTeamId || !normalizedEventId) {
    return [];
  }
  const cached = getCachedAppData<ParentScheduleLoadResult>(getParentScheduleSummaryCacheKey(userId));
  if (!cached?.events?.length) {
    return [];
  }
  return cached.events.filter(
    (event) => event.teamId === normalizedTeamId && event.id === normalizedEventId
  );
}

export async function loadParentScheduleEventDetail(user: AuthUser | null, options: ParentScheduleEventDetailLoadOptions): Promise<ParentScheduleLoadResult> {
  const requestedTeamId = compactString(options?.teamId);
  const requestedEventId = compactString(options?.eventId);
  const sharedGamePath = normalizeSharedGameDocumentPath(options?.sharedGamePath);

  if (options?.sharedGamePath && !sharedGamePath) {
    throw new Error('The shared game path is invalid.');
  }

  if (!user?.uid || !requestedTeamId || !requestedEventId) {
    return { children: [], events: [] };
  }

  const timer = startUxTimer('parent schedule event detail load');
  const hydrateDetails = options.hydrateDetails !== false;
  const expandStaffPlayers = options.expandStaffPlayers === true;

  try {
    const profile = await loadProfileDocument(user.uid, { verifyParentAccess: true });
    const { children, byTeam, staffTeams, delegatedTeamContexts, familyIncomplete } = await buildParentScheduleTeamChildren(user, profile as Record<string, unknown>, {
      expandStaffPlayers,
      targetTeamId: requestedTeamId,
      delegatedGameId: requestedEventId
    });
    const teamChildren = byTeam.get(requestedTeamId) || [];

    if (!teamChildren.length) {
      timer.end({ hydrateDetails, expandStaffPlayers, teamId: requestedTeamId, eventId: requestedEventId, childLinks: children.length, teams: byTeam.size, staffTeams: staffTeams.length, eventRows: 0 });
      return { children, events: [], ...(familyIncomplete && { familyIncomplete }) };
    }

    let fallback = false;
    let sourcePartial = false;
    let teamEventRows: number | undefined;
    const delegatedTeamContext = delegatedTeamContexts.get(requestedTeamId) || null;
    let events = await buildTargetedTeamScheduleEvent(
      requestedTeamId,
      requestedEventId,
      teamChildren,
      user,
      delegatedTeamContext,
      sharedGamePath
    );
    if (!events.length && !delegatedTeamContext) {
      fallback = true;
      // Full history here so a deep-linked past event outside the default window is still found.
      const teamEvents = await buildTeamSchedule(requestedTeamId, teamChildren, user, {
        includePastGames: true,
        onSourcePartial: () => {
          sourcePartial = true;
        }
      });
      teamEventRows = teamEvents.length;
      events = teamEvents.filter((event) => event.id === requestedEventId);
    }
    let authoritativeEvents: ParentScheduleEvent[] = [];
    if (hydrateDetails && events.length) {
      const routeEventIds = sharedGamePath
        ? events.map((event) => event.id)
        : [];
      if (sharedGamePath) {
        const reversibleGameId = `shared_${encodeURIComponent(sharedGamePath)}`;
        events.forEach((event) => {
          event.id = reversibleGameId;
        });
      }
      try {
        authoritativeEvents = await hydrateEventDetails(events, user, false);
      } finally {
        routeEventIds.forEach((eventId, index) => {
          if (events[index]) events[index].id = eventId;
        });
      }
    }
    finalizeSessionRsvpHydration(events, authoritativeEvents, user.uid);
    timer.end({
      hydrateDetails,
      expandStaffPlayers,
      teamId: requestedTeamId,
      eventId: requestedEventId,
      childLinks: children.length,
      teams: byTeam.size,
      staffTeams: staffTeams.length,
      teamEventRows,
      eventRows: events.length,
      fallback
    });
    return { children, events, isPartial: sourcePartial, ...(familyIncomplete && { familyIncomplete }) };
  } catch (error: any) {
    timer.end({ hydrateDetails, expandStaffPlayers, teamId: requestedTeamId, eventId: requestedEventId, error: error?.message || 'Unable to load schedule event detail.' });
    throw error;
  }
}

export async function loadParentPlayerSchedule(user: AuthUser | null, options: ParentPlayerScheduleLoadOptions): Promise<ParentScheduleLoadResult> {
  const requestedTeamId = compactString(options?.teamId);
  const requestedPlayerId = compactString(options?.playerId);

  if (!user?.uid || !requestedPlayerId) {
    return { children: [], events: [] };
  }

  const timer = startUxTimer('parent player schedule load');
  const hydrateDetails = options.hydrateDetails !== false;

  try {
    const profile = await loadProfileDocument(user.uid, { verifyParentAccess: true });
    const { children } = await resolveParentScheduleChildren(user, profile as Record<string, unknown>);
    let child = (requestedTeamId && requestedPlayerId)
      ? children.find((entry) => entry.teamId === requestedTeamId && entry.playerId === requestedPlayerId)
      : children.find((entry) => entry.playerId === requestedPlayerId);

    if (!child && requestedTeamId) {
      const team = await loadTeam(requestedTeamId).catch(() => null);
      const teamWithId = team ? { ...team, id: team.id || requestedTeamId } : null;
      if (teamWithId && isTeamStaff(teamWithId, user)) {
        const player = (await loadPlayers(requestedTeamId).catch(() => []))
          .find((entry: any) => compactString(entry?.id) === requestedPlayerId && isActiveRosterPlayer(entry));
        if (player) {
          child = {
            teamId: requestedTeamId,
            teamName: compactString(teamWithId.name) || requestedTeamId,
            playerId: requestedPlayerId,
            playerName: normalizePlayerName(player)
          };
          children.push(child);
        }
      }
    }

    if (!child) {
      timer.end({ hydrateDetails, teamId: requestedTeamId || null, playerId: requestedPlayerId, childLinks: children.length, eventRows: 0 });
      return { children, events: [] };
    }

    // The player view only renders upcoming events plus a small recent-history
    // window. Keep this read bounded so long-lived teams do not scan every game
    // document before the player profile can open.
    let sourcePartial = false;
    const events = await buildTeamSchedule(child.teamId, [child], user, {
      onSourcePartial: () => {
        sourcePartial = true;
      }
    });
    const authoritativeEvents = hydrateDetails && events.length
      ? await hydrateEventDetails(events, user)
      : [];
    finalizeSessionRsvpHydration(events, authoritativeEvents, user.uid);
    timer.end({
      hydrateDetails,
      requestedTeamId: requestedTeamId || null,
      resolvedTeamId: child.teamId,
      playerId: child.playerId,
      childLinks: children.length,
      eventRows: events.length
    });
    return { children, events, isPartial: sourcePartial };
  } catch (error: any) {
    timer.end({ hydrateDetails, teamId: requestedTeamId || null, playerId: requestedPlayerId, error: error?.message || 'Unable to load player schedule.' });
    throw error;
  }
}

export async function resolveParentGameRoute(user: AuthUser | null, gameId: string, options: ParentScheduleLoadOptions & { sharedGamePath?: string } = {}): Promise<ParentGameRouteResolution | null> {
  const requestedGameId = compactString(gameId);
  const requestedTeamId = compactString(options.targetTeamId);
  const sharedGamePath = normalizeSharedGameDocumentPath(options.sharedGamePath);

  if (options.sharedGamePath && (!sharedGamePath || !requestedTeamId)) {
    throw new Error('The shared game route is invalid.');
  }

  if (!user?.uid || !requestedGameId) {
    return null;
  }

  const timer = startUxTimer('parent game route resolve');
  const expandStaffPlayers = options.expandStaffPlayers === true;
  const cachedSchedule = getCachedAppData<ParentScheduleLoadResult>(getParentScheduleSummaryCacheKey(user.uid));
  const cachedMatch = (cachedSchedule?.events || []).find((event) => (
    compactString(event?.id) === requestedGameId
    && event?.type === 'game'
    && compactString(event?.teamId)
    && (!requestedTeamId || compactString(event?.teamId) === requestedTeamId)
  ));

  if (cachedMatch) {
    const childId = compactString(cachedMatch.childId);
    const resolution = {
      teamId: compactString(cachedMatch.teamId),
      eventId: requestedGameId,
      childId: childId && !childId.startsWith(`staff-team-${compactString(cachedMatch.teamId)}`) ? childId : null,
      cachedEvent: cachedMatch
    };
    timer.end({ gameId: requestedGameId, expandStaffPlayers, cacheHit: true, matched: true });
    return resolution;
  }

  try {
    const profile = await loadProfileDocument(user.uid, { verifyParentAccess: true });
    const { children, byTeam, staffTeams } = await buildParentScheduleTeamChildren(user, profile as Record<string, unknown>, {
      expandStaffPlayers,
      targetTeamId: requestedTeamId || undefined,
      delegatedGameId: requestedGameId
    });
    const teamEntries = [...byTeam.entries()];

    const matches = await mapWithConcurrency(teamEntries, parentScheduleTeamConcurrency, async ([teamId, teamChildren]) => {
      try {
        const game = await loadGameById(teamId, requestedGameId, sharedGamePath);
        const eventId = compactString(game?.id || game?.gameId || requestedGameId);
        if (!game || eventId !== requestedGameId) return null;
        const childId = (teamChildren || [])
          .map((child) => compactString(child?.playerId))
          .find((value) => value && !value.startsWith(`staff-team-${teamId}`)) || null;
        return {
          teamId,
          eventId,
          childId
        };
      } catch (error) {
        logScheduleWarning('Failed to resolve game route for team.', 'parent-game-route-resolve', error, { teamId, gameId: requestedGameId });
        return null;
      }
    });

    const resolution = matches.find(Boolean) || null;
    timer.end({ gameId: requestedGameId, expandStaffPlayers, cacheHit: false, childLinks: children.length, teams: byTeam.size, staffTeams: staffTeams.length, matched: Boolean(resolution) });
    return resolution;
  } catch (error: any) {
    timer.end({ gameId: requestedGameId, expandStaffPlayers, cacheHit: false, error: error?.message || 'Unable to resolve game route.' });
    throw error;
  }
}

export async function loadTeamUpcomingCount(teamId: string, user: AuthUser): Promise<number | null> {
  const options = {
    targetTeamId: teamId,
    hydrateDetails: false,
    expandStaffPlayers: false,
    includePastGames: true,
    requireCurrentSources: true
  };
  return withTimeout((async () => {
    let result = await loadParentSchedule(user, options);
    if (result.isPartial === true) result = await loadParentSchedule(user, options);
    return result.isPartial === false ? countUpcomingTeamScheduleEvents(result.events, teamId) : null;
  })(), 'Team card schedule', 15000);
}

export async function loadParentSchedule(user: AuthUser | null, options: ParentScheduleLoadOptions = {}): Promise<ParentScheduleLoadResult> {
  if (!user?.uid) {
    return { children: [], events: [], staffTeams: [] };
  }
  const timer = startUxTimer('parent schedule service load', {
    category: 'service_load',
    service: 'schedule',
    operation: 'parent-schedule-load'
  });
  const hydrateDetails = options.hydrateDetails !== false;
  const expandStaffPlayers = options.expandStaffPlayers !== false;
  const includePastGames = options.includePastGames === true;
  const scheduleRangeByTeam = options.scheduleRangeByTeam || null;

  try {
    const scopeToken = getAppDataCacheInvalidationToken(getParentScheduleScopeCacheKey(user.uid));
    const explicitParentScope = options.parentScope
      && options.parentScope.isPartial !== true
      && options.parentScope.staffTeamsPartial !== true
      ? options.parentScope
      : undefined;
    const reusableParentScope = explicitParentScope;
    const canReuseParentScope = Boolean(reusableParentScope);
    const profile = canReuseParentScope
      ? reusableParentScope!.profile
      : options.nativeProfileLoader
        ? await options.nativeProfileLoader()
        : await loadProfileDocument(user.uid, { verifyParentAccess: true });
    const { children, byTeam, staffTeams, isParentScopePartial, staffTeamsPartial, targetAccessVerified } = await buildParentScheduleTeamChildren(user, profile as Record<string, unknown>, {
      ...options,
      expandStaffPlayers,
      parentScope: reusableParentScope
    }, options.previewParentChildren && options.onPartial ? (verifiedChildren) => {
      try {
        options.onPartial?.({ children: verifiedChildren, events: [], staffTeams: [], isPartial: true });
      } catch (error) {
        logScheduleWarning('Parent schedule partial callback failed.', 'parent-schedule-partial-callback', error);
      }
    } : undefined);
    // Only a complete live account-wide read can supersede the cached My Teams scope.
    if (!canReuseParentScope && !compactString(options.targetTeamId) && !isParentScopePartial && !staffTeamsPartial) {
      invalidateTeamsBootstrapIfParentLinksChanged(user, children, scopeToken);
    }
    if (options.targetTeamId && !targetAccessVerified) {
      throw new Error('The requested team schedule could not be verified. Retry before showing events.');
    }
    const staffTeamSummaries = staffTeams
      .map((team: any) => {
        const teamId = compactString(team?.id || team?.teamId);
        return teamId ? { teamId, teamName: compactString(team?.name || team?.teamName) || teamId } : null;
      })
      .filter(Boolean) as ParentScheduleStaffTeam[];

    const completedTeamResults: Array<{
      teamId: string;
      events: ParentScheduleEvent[];
      error: ReturnType<typeof toAppServiceError> | null;
      isPartial: boolean;
    }> = [];
    const emitPartial = () => {
      if (!options.onPartial) return;
      const partialEvents = completedTeamResults
        .flatMap((result) => result.events)
        .sort((a, b) => a.date.getTime() - b.date.getTime());
      applySessionRsvpState(partialEvents, user.uid);
      try {
        options.onPartial({
          children,
          events: partialEvents,
          staffTeams: staffTeamSummaries,
          isPartial: true
        });
      } catch (error) {
        logScheduleWarning('Parent schedule partial callback failed.', 'parent-schedule-partial-callback', error);
      }
    };

    // The Home page can render its player/team shell as soon as access scope is
    // known, without waiting for every team's games and practices to finish.
    emitPartial();

    const teamEntries = [...byTeam.entries()];
    const teamResults = await mapWithConcurrency(teamEntries, parentScheduleTeamConcurrency, async ([teamId, teamChildren]) => {
      let result: {
        teamId: string;
        events: ParentScheduleEvent[];
        error: ReturnType<typeof toAppServiceError> | null;
        isPartial: boolean;
      };
      try {
        let sourcePartial = false;
        const teamEvents = await buildTeamSchedule(teamId, teamChildren, user, {
          includePastGames,
          requireCurrentSources: options.requireCurrentSources,
          range: scheduleRangeByTeam?.[teamId],
          onSourcePartial: () => {
            sourcePartial = true;
          }
        });
        result = {
          teamId,
          events: teamEvents,
          error: null,
          isPartial: sourcePartial
        };
      } catch (error) {
        const appError = toAppServiceError(error, 'Unable to load schedule.');
        logScheduleWarning('Failed to load team schedule.', 'team-schedule-load', error, { teamId });
        result = {
          teamId,
          events: [] as ParentScheduleEvent[],
          error: appError,
          isPartial: true
        };
      }
      completedTeamResults.push(result);
      emitPartial();
      return result;
    });

    const failedTeamLoads = teamResults.filter((result) => result.error);
    if (failedTeamLoads.length === teamResults.length && failedTeamLoads.length > 0) {
      rethrowScheduleLoadError(failedTeamLoads[0].error);
    }
    if (failedTeamLoads.length > 0) {
      logScheduleWarning('Continuing with partial team schedule data.', 'parent-schedule-partial-load', failedTeamLoads[0].error, {
        failedTeamIds: failedTeamLoads.map((result) => result.teamId),
        failedTeams: failedTeamLoads.length,
        totalTeams: teamResults.length
      });
    }

    const events = teamResults.flatMap((result) => result.events).sort((a, b) => a.date.getTime() - b.date.getTime());
    const authoritativeEvents = hydrateDetails
      ? await hydrateEventDetails(events, user)
      : [];
    finalizeSessionRsvpHydration(events, authoritativeEvents, user.uid);
    const isPartial = isParentScopePartial || teamResults.some((result) => result.isPartial);
    timer.end({
      hydrateDetails,
      expandStaffPlayers,
      childLinks: children.length,
      teams: byTeam.size,
      staffTeams: staffTeams.length,
      eventRows: events.length,
      isPartial
    });
    return { children, events, staffTeams: staffTeamSummaries, isPartial };
  } catch (error: any) {
    timer.end({ hydrateDetails, expandStaffPlayers, error: error?.message || 'Unable to load parent schedule.' });
    throw error;
  }
}

async function loadOwnRsvpDocuments(events: ParentScheduleEvent[], userId: string) {
  const firstEvent = events[0];
  if (!firstEvent) return {
    rsvps: [],
    responseReadsCompleteByChild: {} as Record<string, boolean>,
    noteReadsCompleteByChild: {} as Record<string, boolean>
  };
  const childIds = uniqueNonEmptyStrings(events.map((event) => event.childId));
  const rsvpIds = uniqueNonEmptyStrings([userId, ...childIds.map((childId) => `${userId}__${childId}`)]);
  const reads = rsvpIds.flatMap((rsvpId) => ([
    {
      kind: 'rsvp' as const,
      rsvpId,
      promise: getDoc(doc(db, `teams/${firstEvent.teamId}/games/${firstEvent.id}/rsvps`, rsvpId))
        .then((snapshot: any) => snapshot.exists() ? { kind: 'rsvp' as const, value: { id: snapshot.id, ...snapshot.data() } } : null)
    },
    {
      kind: 'note' as const,
      rsvpId,
      promise: getDoc(doc(db, `teams/${firstEvent.teamId}/games/${firstEvent.id}/rsvpNotes`, rsvpId))
        .then((snapshot: any) => snapshot.exists() ? { kind: 'note' as const, value: { id: snapshot.id, ...snapshot.data() } } : null)
    }
  ]));
  const results = await Promise.allSettled(reads.map((read) => read.promise));
  const loaded = results
    .filter((result): result is PromiseFulfilledResult<any> => result.status === 'fulfilled' && Boolean(result.value))
    .map((result) => result.value);
  const completedReads = new Set(
    results.flatMap((result, index) => result.status === 'fulfilled'
      ? [`${reads[index].kind}:${reads[index].rsvpId}`]
      : [])
  );
  const rsvps = loaded.filter((entry) => entry.kind === 'rsvp').map((entry) => entry.value);
  const notes = loaded.filter((entry) => entry.kind === 'note').map((entry) => entry.value);
  return {
    rsvps: mergeRsvpNotesIntoRsvps(rsvps, notes),
    responseReadsCompleteByChild: Object.fromEntries(childIds.map((childId) => [
      childId,
      completedReads.has(`rsvp:${userId}`) && completedReads.has(`rsvp:${userId}__${childId}`)
    ])),
    noteReadsCompleteByChild: Object.fromEntries(childIds.map((childId) => [
      childId,
      completedReads.has(`rsvp:${userId}`)
        && completedReads.has(`rsvp:${userId}__${childId}`)
        && completedReads.has(`note:${userId}`)
        && completedReads.has(`note:${userId}__${childId}`)
    ]))
  };
}

export async function hydrateParentScheduleRsvps(
  schedule: ParentScheduleLoadResult,
  user: AuthUser | null,
  options: { onProgress?: (events: ParentScheduleEvent[]) => void } = {}
): Promise<ParentScheduleLoadResult> {
  if (!user?.uid || !schedule.events.length) return schedule;

  applySessionRsvpState(schedule.events, user.uid);
  const groups = new Map<string, ParentScheduleEvent[]>();
  schedule.events
    .filter((event) => event.isDbGame && !event.isCancelled && event.isLinkedParentChild === true && Boolean(event.childId))
    .forEach((event) => {
      const key = `${event.teamId}::${event.id}`;
      groups.set(key, [...(groups.get(key) || []), event]);
    });

  await mapWithConcurrency([...groups.values()], parentScheduleTeamConcurrency, async (matchingEvents) => {
    const firstEvent = matchingEvents[0];
    if (!firstEvent) return;
    try {
      const { rsvps, responseReadsCompleteByChild, noteReadsCompleteByChild } = await loadOwnRsvpDocuments(matchingEvents, user.uid);
      const myRsvpByChild = resolveMyRsvpByChildForGame(schedule.events, firstEvent.teamId, firstEvent.id, rsvps, user.uid);
      const myRsvpNotesByChild = resolveMyRsvpNotesByChildForGame(schedule.events, firstEvent.teamId, firstEvent.id, rsvps, user.uid);
      matchingEvents.forEach((event) => {
        if (responseReadsCompleteByChild[event.childId]) {
          event.myRsvp = normalizeRsvpResponse(myRsvpByChild[event.childId]);
        }
        if (noteReadsCompleteByChild[event.childId]) {
          event.myRsvpNote = myRsvpNotesByChild[event.childId] || null;
          event.myRsvpNoteHydrated = true;
        }
      });
      const fullyHydratedEvents = matchingEvents.filter((event) => (
        responseReadsCompleteByChild[event.childId]
        && noteReadsCompleteByChild[event.childId]
      ));
      reconcileSessionRsvpResponses(
        matchingEvents.filter((event) => (
          responseReadsCompleteByChild[event.childId]
          && !noteReadsCompleteByChild[event.childId]
        )),
        user.uid
      );
      reconcileSessionRsvpState(fullyHydratedEvents, user.uid);
      options.onProgress?.([...schedule.events]);
    } catch (error) {
      logScheduleWarning('Failed to hydrate parent RSVP state.', 'parent-rsvp-hydration', error, {
        teamId: firstEvent.teamId,
        eventId: firstEvent.id
      });
    }
  });

  return schedule;
}

async function nativeSubmitRsvpForPlayer(teamId: string, gameId: string, user: AuthUser, childId: string, response: RsvpResponse, note = '', visibility: 'admins' | 'team' = 'admins') {
  const docId = `${user.uid}__${childId}`;
  const respondedAt = new Date();
  await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}/rsvps/${encodeURIComponent(docId)}`, {
    userId: user.uid,
    parentEmail: nativeDeleteFieldSentinel,
    email: nativeDeleteFieldSentinel,
    guardianEmail: nativeDeleteFieldSentinel,
    displayName: normalizeRsvpDisplayName(user.displayName),
    playerIds: [childId],
    playerId: childId,
    childId,
    response,
    respondedAt
  });
  await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}/rsvpNotes/${encodeURIComponent(docId)}`, {
    userId: user.uid,
    parentEmail: nativeDeleteFieldSentinel,
    email: nativeDeleteFieldSentinel,
    guardianEmail: nativeDeleteFieldSentinel,
    displayName: normalizeRsvpDisplayName(user.displayName),
    playerIds: [childId],
    playerId: childId,
    childId,
    response,
    respondedAt,
    note: compactString(note) || null,
    visibility,
    updatedAt: new Date()
  });
  return null;
}

async function nativeSubmitRsvpForChildren(teamId: string, gameId: string, user: AuthUser, childIds: string[], response: RsvpResponse, note = '', visibility: 'admins' | 'team' = 'admins') {
  const respondedAt = new Date();
  const gamePath = `teams/${teamId}/games/${gameId}`;
  const rsvpPayload = {
    userId: user.uid,
    displayName: normalizeRsvpDisplayName(user.displayName),
    playerIds: childIds,
    playerId: null,
    childId: null,
    response,
    respondedAt
  };
  await nativeCommitWrites([
    {
      update: {
        name: getFirestoreDocumentName(`${gamePath}/rsvps/${user.uid}`),
        fields: buildFirestoreFields(rsvpPayload)
      }
    },
    {
      update: {
        name: getFirestoreDocumentName(`${gamePath}/rsvpNotes/${user.uid}`),
        fields: buildFirestoreFields({
          ...rsvpPayload,
          note: compactString(note) || null,
          visibility,
          updatedAt: respondedAt
        })
      }
    },
    ...childIds.flatMap((childId) => {
      const overrideId = `${user.uid}__${childId}`;
      return [
        { delete: getFirestoreDocumentName(`${gamePath}/rsvps/${overrideId}`) },
        { delete: getFirestoreDocumentName(`${gamePath}/rsvpNotes/${overrideId}`) }
      ];
    })
  ]);
  return null;
}

function assertStaffRsvpManagementEvent(event: ParentScheduleEvent, user: AuthUser | null) {
  if (!event.isDbGame) {
    throw new Error('Availability opens after this event is tracked in the schedule.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before managing player RSVPs.');
  }
  if (!event.isTeamAdmin) {
    throw new Error('Only team owners and admins can manage player RSVPs.');
  }
}

function normalizeStaffScheduleRsvpBreakdown(value: any): StaffScheduleRsvpBreakdown {
  const grouped = value?.grouped || {};
  const normalizeRows = (rows: any[], fallbackResponse: RsvpResponse): StaffScheduleRsvpRow[] => (
    Array.isArray(rows)
      ? rows.map((row) => ({
        playerId: compactString(row?.playerId),
        playerName: compactString(row?.playerName) || 'Player',
        playerNumber: compactString(row?.playerNumber ?? ''),
        response: normalizeRsvpResponse(row?.response || fallbackResponse),
        respondedAt: row?.respondedAt || null,
        note: compactString(row?.note) || null,
        responderUserId: compactString(row?.responderUserId) || null
      })).filter((row) => row.playerId)
      : []
  );

  const normalizedGrouped = {
    going: normalizeRows(grouped.going, 'going'),
    maybe: normalizeRows(grouped.maybe, 'maybe'),
    not_going: normalizeRows(grouped.not_going, 'not_going'),
    not_responded: normalizeRows(grouped.not_responded, 'not_responded')
  };
  const unmatchedResponders = (Array.isArray(value?.unmatchedResponders) ? value.unmatchedResponders : [])
    .map((entry: any): StaffScheduleUnmatchedRsvpResponder => ({
      responderUserId: compactString(entry?.responderUserId) || null,
      responderName: compactString(entry?.responderName) || compactString(entry?.responderUserId) || 'Unknown responder',
      response: normalizeRsvpResponse(entry?.response),
      respondedAt: entry?.respondedAt || null
    }))
    .filter((entry: StaffScheduleUnmatchedRsvpResponder) => entry.response !== 'not_responded');

  return {
    grouped: normalizedGrouped,
    unmatchedResponders,
    counts: {
      going: normalizedGrouped.going.length,
      maybe: normalizedGrouped.maybe.length,
      notGoing: normalizedGrouped.not_going.length,
      notResponded: normalizedGrouped.not_responded.length,
      total: normalizedGrouped.going.length + normalizedGrouped.maybe.length + normalizedGrouped.not_going.length + normalizedGrouped.not_responded.length
    }
  };
}

function buildRosterRsvpFallbackByUser(players: any[] = []) {
  const fallbackByUser = new Map<string, string[]>();
  (Array.isArray(players) ? players : []).forEach((player) => {
    const playerId = compactString(player?.id || player?.playerId);
    if (!playerId) return;
    getPlayerParentUserIds(player).forEach((userId) => {
      const normalizedUserId = compactString(userId);
      if (!normalizedUserId) return;
      fallbackByUser.set(normalizedUserId, uniqueNonEmptyStrings([
        ...(fallbackByUser.get(normalizedUserId) || []),
        playerId
      ]));
    });
  });
  return fallbackByUser;
}

async function loadStaffRsvpEventData(event: ParentScheduleEvent): Promise<StaffRsvpEventData> {
  try {
    // The breakdown fans out across every roster player + their RSVPs, so it
    // needs more headroom than the default primary-data timeout.
    const source = await withTimeout(Promise.resolve(getRsvpBreakdownByPlayer(event.teamId, event.id)), 'Staff RSVP event data', 15000);
    return {
      breakdown: normalizeStaffScheduleRsvpBreakdown(source),
      reminderPreview: buildStaffRsvpReminderPreview(source?.players, source?.rsvps)
    };
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST staff RSVP event data load.', 'staff-rsvp-event-data-load', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id });
    const [players, rsvps] = await Promise.all([
      loadPlayers(event.teamId),
      loadRsvps(event.teamId, event.id)
    ]);
    const fallbackByUser = buildRosterRsvpFallbackByUser(players);
    return {
      breakdown: normalizeStaffScheduleRsvpBreakdown(buildGameDayRsvpBreakdown({ players, rsvps, fallbackByUser })),
      reminderPreview: buildStaffRsvpReminderPreview(players, rsvps)
    };
  }
}

export async function loadStaffScheduleRsvpBreakdown(event: ParentScheduleEvent, user: AuthUser | null): Promise<StaffScheduleRsvpBreakdown> {
  assertStaffRsvpManagementEvent(event, user);
  return (await loadStaffRsvpEventData(event)).breakdown;
}

export async function submitStaffScheduleRsvpOverride(event: ParentScheduleEvent, user: AuthUser | null, playerId: string, response: Exclude<RsvpResponse, 'not_responded'>) {
  assertStaffRsvpManagementEvent(event, user);
  const normalizedPlayerId = compactString(playerId);
  if (!normalizedPlayerId) {
    throw new Error('Select a player before updating the RSVP.');
  }
  if (event.isCancelled) {
    throw new Error('Cancelled events cannot be updated.');
  }
  if (event.availabilityLocked) {
    throw new Error('Availability is locked for this event.');
  }

  try {
    await withTimeout(Promise.resolve(submitRsvpForPlayer(event.teamId, event.id, user!.uid, {
      displayName: user!.displayName || null,
      playerId: normalizedPlayerId,
      response,
      note: null
    })), 'Staff RSVP override');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST staff RSVP override.', 'staff-rsvp-override', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id, playerId: normalizedPlayerId });
    await nativeSubmitRsvpForPlayer(event.teamId, event.id, user!, normalizedPlayerId, response, '', event.availabilityNoteVisibility === 'team' ? 'team' : 'admins');
  }

  invalidateParentScheduleCaches(user, event);
  return {
    playerId: normalizedPlayerId,
    response
  };
}

export async function submitParentScheduleRsvp(event: ParentScheduleEvent, user: AuthUser, response: Exclude<RsvpResponse, 'not_responded'>, note = '') {
  if (!event.isDbGame) {
    throw new Error('Availability opens after this event is tracked in the schedule.');
  }
  if (event.availabilityLocked) {
    throw new Error('Availability is locked for this event.');
  }
  if (!event.childId) {
    throw new Error('Select a child before submitting RSVP.');
  }

  try {
    const result = await withTimeout(Promise.resolve(submitRsvpForPlayer(event.teamId, event.id, user.uid, {
      displayName: user.displayName || null,
      playerId: event.childId,
      response,
      note: compactString(note) || null
    })), 'RSVP submit');
    rememberSessionRsvpState(user, [event], response, note);
    invalidateParentScheduleCaches(user, event);
    return result;
  } catch (error) {
    if (!isNativeRuntime()) {
      throw error;
    }
    logScheduleWarning('Falling back to REST RSVP submit.', 'parent-rsvp-submit', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id, childId: event.childId });
    const result = await nativeSubmitRsvpForPlayer(event.teamId, event.id, user, event.childId, response, note, event.availabilityNoteVisibility === 'team' ? 'team' : 'admins');
    rememberSessionRsvpState(user, [event], response, note);
    invalidateParentScheduleCaches(user, event);
    return result;
  }
}

export async function submitParentScheduleRsvpForChildren(events: ParentScheduleEvent[], user: AuthUser, response: Exclude<RsvpResponse, 'not_responded'>, note = '') {
  const firstEvent = events[0];
  if (!firstEvent) {
    throw new Error('Select at least one child before submitting RSVP.');
  }

  const childIds = uniqueNonEmptyStrings(events.map((event) => (
    event.teamId === firstEvent.teamId && event.id === firstEvent.id ? event.childId : ''
  )));
  if (childIds.length !== events.length) {
    throw new Error('Family availability can only update children on the same event.');
  }
  if (events.some((event) => !event.isDbGame)) {
    throw new Error('Availability opens after this event is tracked in the schedule.');
  }
  if (events.some((event) => event.isCancelled)) {
    throw new Error('Cancelled events cannot be updated.');
  }
  if (events.some((event) => event.availabilityLocked)) {
    throw new Error('Availability is locked for this event.');
  }
  if (events.some((event) => event.isLinkedParentChild !== true)) {
    throw new Error('Family availability can only update children linked to your account.');
  }
  if (childIds.length === 1) {
    return submitParentScheduleRsvp(firstEvent, user, response, note);
  }

  try {
    const result = await withTimeout(Promise.resolve(submitRsvp(firstEvent.teamId, firstEvent.id, user.uid, {
      displayName: user.displayName || null,
      playerIds: childIds,
      response,
      note: compactString(note) || null
    })), 'Family RSVP submit');
    rememberSessionRsvpState(user, events, response, note);
    invalidateParentScheduleCaches(user, firstEvent);
    return result;
  } catch (error) {
    if (!isNativeRuntime()) {
      throw error;
    }
    logScheduleWarning('Falling back to REST family RSVP submit.', 'parent-family-rsvp-submit', error, { fallback: 'rest', teamId: firstEvent.teamId, gameId: firstEvent.id, childIds });
    const result = await nativeSubmitRsvpForChildren(firstEvent.teamId, firstEvent.id, user, childIds, response, note, firstEvent.availabilityNoteVisibility === 'team' ? 'team' : 'admins');
    rememberSessionRsvpState(user, events, response, note);
    invalidateParentScheduleCaches(user, firstEvent);
    return result;
  }
}

export async function updateGameScore(teamId: string, gameId: string, score: GameScoreInput, user: AuthUser) {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before updating the score.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before updating the score.');
  }

  const payload: Record<string, unknown> = {
    homeScore: normalizeGameScoreValue(score.homeScore),
    awayScore: normalizeGameScoreValue(score.awayScore),
    scoreUpdatedAt: new Date(),
    scoreUpdatedBy: user.uid
  };
  const scoreStreamSessionId = compactString(score.scoreStreamSessionId);
  if (scoreStreamSessionId) {
    payload.scoreStreamSessionId = scoreStreamSessionId;
  }

  try {
    await withTimeout(Promise.resolve(updateGame(teamId, gameId, payload)), 'Score update');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST score update.', 'game-score-update', error, { fallback: 'rest', teamId, gameId });
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, payload);
  }

  // Score writes must invalidate the schedule caches (#5326): the schedule
  // list, home, and detail warm-start read the cached summary, so without
  // this they keep showing the pre-write score until the TTL expires.
  invalidateParentScheduleCaches(user, { teamId, id: gameId });
  return payload;
}

/**
 * Atomically apply a score delta to a live game (#3419).
 *
 * The live stat tracker used to compute the new score from client-local state and
 * write it as an absolute value, so two devices tracking the same game clobbered
 * each other's score (while the increment()-based aggregate stats stayed correct).
 * This reads-modifies-writes the game score inside a Firestore transaction, so
 * concurrent writers each add their delta to the authoritative server value.
 *
 * `updateGameScore` remains the absolute setter for manual score edits.
 */
export async function adjustGameScore(
  teamId: string,
  gameId: string,
  scoreDelta: GameScoreInput,
  user: AuthUser
) {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before updating the score.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before updating the score.');
  }

  const homeDelta = Math.trunc(Number(scoreDelta.homeScore) || 0);
  const awayDelta = Math.trunc(Number(scoreDelta.awayScore) || 0);
  const scoreStreamSessionId = compactString(scoreDelta.scoreStreamSessionId);
  if (homeDelta === 0 && awayDelta === 0) {
    return { homeScore: null, awayScore: null, shared: false };
  }

  const gameRef = doc(db, `teams/${teamId}/games/${gameId}`);

  const buildPayload = (current: Record<string, any>) => {
    const payload: Record<string, unknown> = {
      homeScore: normalizeGameScoreValue(normalizeGameScoreValue(current?.homeScore) + homeDelta),
      awayScore: normalizeGameScoreValue(normalizeGameScoreValue(current?.awayScore) + awayDelta),
      scoreUpdatedAt: new Date(),
      scoreUpdatedBy: user.uid
    };
    if (scoreStreamSessionId) {
      payload.scoreStreamSessionId = scoreStreamSessionId;
    }
    return payload;
  };

  let resolved: Record<string, unknown> & { homeScore: number; awayScore: number };
  let shared = false;
  try {
    resolved = await runTransaction(db, async (transaction: any) => {
      const snapshot = await transaction.get(gameRef);
      const exists = typeof snapshot.exists === 'function' ? snapshot.exists() : snapshot.exists === true;
      if (!exists) {
        throw new Error('Scheduled game not found.');
      }
      const current = snapshot.data?.() || {};
      shared = Boolean(current.sharedScheduleId);
      const counterpartTeamId = shared ? compactString(current.sharedScheduleOpponentTeamId) : '';
      const counterpartGameId = shared ? compactString(current.sharedScheduleOpponentGameId) : '';
      const counterpartRef = counterpartTeamId && counterpartGameId
        ? doc(db, `teams/${counterpartTeamId}/games/${counterpartGameId}`)
        : null;
      if (counterpartRef) {
        const counterpartSnapshot = await transaction.get(counterpartRef);
        const counterpartExists = typeof counterpartSnapshot.exists === 'function'
          ? counterpartSnapshot.exists()
          : counterpartSnapshot.exists === true;
        if (!counterpartExists) {
          throw new Error('Shared scheduled game counterpart not found.');
        }
      }
      const payload = buildPayload(current);
      transaction.set(gameRef, payload, { merge: true });
      if (counterpartRef) {
        transaction.set(counterpartRef, {
          homeScore: payload.awayScore,
          awayScore: payload.homeScore,
          scoreUpdatedAt: payload.scoreUpdatedAt,
          scoreUpdatedBy: payload.scoreUpdatedBy,
          ...(scoreStreamSessionId ? { scoreStreamSessionId } : {})
        }, { merge: true });
      }
      return payload as Record<string, unknown> & { homeScore: number; awayScore: number };
    });
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST score adjust.', 'game-score-adjust', error, { fallback: 'rest', teamId, gameId });
    const current = await nativeGetDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`);
    if (!current) {
      throw new Error('Scheduled game not found.');
    }
    shared = Boolean((current as Record<string, any>).sharedScheduleId);
    resolved = buildPayload(current as Record<string, any>) as Record<string, unknown> & { homeScore: number; awayScore: number };
    const counterpartTeamId = shared ? compactString((current as Record<string, any>).sharedScheduleOpponentTeamId) : '';
    const counterpartGameId = shared ? compactString((current as Record<string, any>).sharedScheduleOpponentGameId) : '';
    let counterpartPath = '';
    if (counterpartTeamId && counterpartGameId) {
      counterpartPath = `teams/${encodeURIComponent(counterpartTeamId)}/games/${encodeURIComponent(counterpartGameId)}`;
      const counterpart = await nativeGetDocument(counterpartPath);
      if (!counterpart) {
        throw new Error('Shared scheduled game counterpart not found.');
      }
    }
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, resolved);
    if (counterpartPath) {
      await nativePatchDocument(counterpartPath, {
        homeScore: resolved.awayScore,
        awayScore: resolved.homeScore,
        scoreUpdatedAt: resolved.scoreUpdatedAt,
        scoreUpdatedBy: resolved.scoreUpdatedBy,
        ...(scoreStreamSessionId ? { scoreStreamSessionId } : {})
      });
    }
  }

  invalidateParentScheduleCaches(user, { teamId, id: gameId });
  return { ...resolved, shared };
}

export async function completeGameWrapupForApp(teamId: string, gameId: string, payload: Record<string, unknown>, user: AuthUser) {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before completing wrap-up.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before completing wrap-up.');
  }

  const wrappedPayload = {
    ...payload,
    wrapupUpdatedAt: new Date(),
    wrapupUpdatedBy: user.uid
  };

  try {
    await withTimeout(Promise.resolve(updateGame(teamId, gameId, wrappedPayload)), 'Wrap-up save');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST wrap-up save.', 'game-wrapup-save', error, { fallback: 'rest', teamId, gameId });
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, wrappedPayload);
  }

  return wrappedPayload;
}

export async function saveGameSummaryDraftForApp(
  teamId: string,
  gameId: string,
  payload: { summary: string },
  user: AuthUser
) {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before saving a summary.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before saving a summary.');
  }

  const summaryPayload = {
    summary: String(payload.summary || '').trim(),
    summaryUpdatedAt: new Date(),
    summaryUpdatedBy: user.uid
  };

  try {
    await withTimeout(Promise.resolve(updateGame(teamId, gameId, summaryPayload)), 'Summary save');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST summary save.', 'game-summary-save', error, { fallback: 'rest', teamId, gameId });
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, summaryPayload);
  }

  return summaryPayload;
}

type FinalRecapScope = {
  viewerUid: string; teamId: string; gameId: string; childId: string | null; sharedPath: '';
  session: PacketSession; generation: symbol;
};
type FinalRecapSnapshot = {
  id?: string;
  ref: { firestore: unknown; converter?: unknown; path: string; id?: string };
  metadata: { hasPendingWrites: boolean; fromCache: boolean };
  exists(): boolean;
  data(): unknown;
};
export type FinalRecapEvidence = FinalRecapScope & {
  complete: boolean; online: boolean; wrapup: boolean; delegated: boolean; accessTeamId: string;
  targets: readonly string[];
  // Issuer must retire generation on either Auth lifetime change or conflicting evidence.
  // Revisions bind the raw confirmed record, its non-recap fields, and a direct successor.
  revision: symbol; nonRecapRevision: symbol; previousRevision: symbol | null;
  game: FinalRecapSnapshot; team: FinalRecapSnapshot; user: FinalRecapSnapshot; pending: { snapshot: FinalRecapSnapshot; nonRecapRevision: symbol } | null;
};
type FinalRecapInput = FinalRecapScope & { revision: symbol; summary: string; getCurrent(): FinalRecapEvidence };
type FinalRecapOwner = NonNullable<ReturnType<typeof getFinalRecapWriteOwner>>;
type FinalRecapPrincipal = { uid: string; email?: string | null; emailVerified?: boolean };
type FinalRecapFailure = 'notSent' | 'refused' | 'commitStateUnknown' | 'stale';
const finalRecapError = (code: FinalRecapFailure) => Object.assign(new Error({
  notSent: 'Final recap was not sent.',
  refused: 'The server refused the Final recap.', stale: 'The Final recap attempt is no longer current.',
  commitStateUnknown: 'The Final recap may have been saved. Refresh from the server before retrying.'
}[code]), { code });

function isFinalRecapId(value: unknown): value is string {
  return isScheduleDocumentId(value) && !/^__[\s\S]*__$/.test(value) &&
    !/[\uD800-\uDFFF]/u.test(value) && new TextEncoder().encode(value).length <= 1500;
}

function finalRecapRaw(snapshot: FinalRecapSnapshot, db: unknown, path: string, pending = false) {
  const id = path.slice(path.lastIndexOf('/') + 1);
  if (snapshot?.ref?.converter !== null || snapshot.ref.firestore !== db || snapshot.ref.path !== path ||
    snapshot.ref.id !== id || snapshot.id !== id || snapshot.metadata?.fromCache !== false ||
    snapshot.metadata?.hasPendingWrites !== pending || snapshot.exists() !== true) return null;
  const data = snapshot.data();
  return data && typeof data === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(data))
    ? data as Record<string, unknown> : null;
}

const recapHas = (row: object, key: string) => Object.prototype.hasOwnProperty.call(row, key);

function matchesRecapIds(row: Record<string, unknown>, ids: Record<string, string>) {
  return Object.entries(ids).every(([key, value]) => !recapHas(row, key) || row[key] === value);
}

// Mirror the Firestore manager grants, not the more permissive audience helper.
function hasFinalRecapGrant(user: FinalRecapPrincipal, team: Record<string, unknown>, isAdmin: boolean) {
  if (isAdmin || team.ownerId === user.uid) return true;
  if (!user.email || user.emailVerified !== true) return false;
  const lower = user.email.toLowerCase();
  if (Array.isArray(team.adminEmails) && [user.email, lower].some(email =>
    ['', ' '].some(left => ['', ' '].some(right => (team.adminEmails as unknown[]).includes(left + email + right))))) return true;
  const owner = recapHas(team, 'ownerEmail') ? team.ownerEmail : '';
  const ownerLower = recapHas(team, 'ownerEmailLower') ? team.ownerEmailLower : '';
  return (!recapHas(team, 'ownerId') || team.ownerId === '') &&
    typeof owner === 'string' && typeof ownerLower === 'string' &&
    (!owner || !ownerLower || owner.toLowerCase() === ownerLower.toLowerCase()) &&
    (owner.toLowerCase() === lower || ownerLower.toLowerCase() === lower);
}

function finalRecapEvidence(e: FinalRecapEvidence, scope: FinalRecapScope, path: string, owner: FinalRecapOwner, principal: FinalRecapPrincipal) {
  if (e?.complete !== true || e.wrapup !== true || e.delegated !== false || e.accessTeamId !== scope.teamId ||
    e.viewerUid !== scope.viewerUid || e.teamId !== scope.teamId || e.gameId !== scope.gameId ||
    e.childId !== scope.childId || e.sharedPath !== '' || e.session !== scope.session || e.generation !== scope.generation ||
    !Array.isArray(e.targets) || e.targets.length !== 1 || e.targets[0] !== path ||
    typeof e.revision !== 'symbol' || typeof e.nonRecapRevision !== 'symbol' ||
    (e.previousRevision !== null && typeof e.previousRevision !== 'symbol')) return null;
  const game = finalRecapRaw(e.game, owner.db, path);
  const team = finalRecapRaw(e.team, owner.db, `teams/${scope.teamId}`);
  const user = finalRecapRaw(e.user, owner.db, `users/${scope.viewerUid}`);
  if (!game || !team || !user ||
    !matchesRecapIds(game, { id: scope.gameId, gameId: scope.gameId, teamId: scope.teamId }) ||
    !matchesRecapIds(team, { id: scope.teamId, teamId: scope.teamId }) ||
    !matchesRecapIds(user, { id: scope.viewerUid, uid: scope.viewerUid }) ||
    (recapHas(game, 'type') && game.type !== 'game') ||
    [game.status, game.liveStatus].some(v => v !== undefined &&
      (typeof v !== 'string' || ['cancelled', 'canceled', 'deleted'].includes(v.trim().toLowerCase()))) ||
    ['isCancelled', 'isCanceled', 'cancelled', 'canceled', 'deleted', 'isDeleted', 'badgeScoreControl', 'isSharedGame',
      'isImported', 'isOccurrenceFallback'].some(key => game[key] === true) ||
    [game.sharedGameId, game.sharedGamePath, game._sharedGamePath].some(v => v != null && v !== '') ||
    (game.sourceType !== undefined && game.sourceType !== 'db') ||
    !isFinalGame(game) || !isLegacyTrackingEngine(game.trackingEngine) || !isTeamActive(team)) return null;
  const isAdmin = user.isAdmin === true;
  return hasFinalRecapGrant(principal, team, isAdmin) &&
    hasScorekeepingTeamAccess({ ...principal, isAdmin }, team, game, null) ? game : null;
}

function matchesFinalRecapEcho(game: Record<string, unknown> | null, owner: FinalRecapOwner, summary: string, instant: number, uid: string) {
  const timestamp = game?.summaryUpdatedAt;
  return game?.summary === summary && game.summaryUpdatedBy === uid && timestamp instanceof owner.Timestamp &&
    owner.Timestamp.fromDate(new Date(instant)).isEqual(timestamp);
}

type NativeFinalRecapOutcome = 'ack' | 'refused' | 'incomplete';

function matchesRecapInstant(value: unknown, instant: number) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || match[0] !== value || match[1].startsWith('0000-')) return false;
  const [, local, fraction = '', offset] = match;
  const wall = Date.parse(local + 'Z');
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 19) !== local) return false;
  const seconds = Date.parse(local + offset);
  return seconds === Math.floor(instant / 1000) * 1000 &&
    fraction.padEnd(9, '0') === new Date(instant).toISOString().slice(-4, -1).padEnd(9, '0');
}

function recapRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchesNativeRecapAck(document: unknown, name: string, fields: ReturnType<typeof buildFirestoreFields>, instant: number) {
  if (!recapRecord(document) || recapHas(document, 'error') || document.name !== name) return false;
  const actual = document.fields;
  if (!recapRecord(actual)) return false;
  return Object.entries(fields).every(([field, expected]) => {
    const typed = actual[field];
    const [type] = Object.keys(expected);
    return recapHas(actual, field) && recapRecord(typed) && Object.keys(typed).length === 1 && recapHas(typed, type) &&
      (type === 'timestampValue' ? matchesRecapInstant(typed[type], instant) : typed[type] === expected[type]);
  });
}

async function dispatchNativeFinalRecap(
  path: string, projectId: string, patch: FinalRecapPatch, op: PacketOperation,
  markSent: () => void, checkReply: () => void
): Promise<NativeFinalRecapOutcome> {
  try {
    const fields = buildFirestoreFields(patch);
    const params = new URLSearchParams();
    for (const field of Object.keys(fields)) params.append('updateMask.fieldPaths', field);
    params.set('currentDocument.exists', 'true');
    const name = getFirestoreDocumentName(path, projectId);
    const url = new URL(getFirestoreBaseUrl(projectId) + '/' + path.split('/').map(encodeURIComponent).join('/') + '?' + params).href;
    const token = await packetToken(op.original, true, op.check, op);
    op.require(typeof token === 'string' && Boolean(token.trim()));
    const headers = await op.step(() => getGuardedPrimaryAppCheckHeaders({
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'
    }, url, op.check));
    op.require(Boolean(headers['X-Firebase-AppCheck']?.trim()));
    const options = {
      method: 'PATCH', redirect: 'error', cache: 'no-store', signal: op.signal, headers,
      body: JSON.stringify({ fields })
    } satisfies RequestInit;
    op.check();
    markSent();
    const response = await fetch(url, options);
    checkReply();
    if (response.redirected || response.url !== url) return 'incomplete';
    if ([401, 403, 404].includes(response.status)) return 'refused';
    if (response.status !== 200) return 'incomplete';
    const document: unknown = await response.json();
    checkReply();
    return matchesNativeRecapAck(document, name, fields, patch.summaryUpdatedAt.getTime()) ? 'ack' : 'incomplete';
  } catch {
    return 'incomplete';
  }
}

/** Dormant: activation requires a verified dual-Auth generation and revision issuer. */
export async function saveFinalGameSummaryForApp(input: FinalRecapInput): Promise<FinalRecapPatch> {
  const instant = Date.now(), monotonicStart = performance.now();
  const remaining = () => Math.min(instant + 12_000 - Date.now(), monotonicStart + 12_000 - performance.now());
  const native = isNativeRuntime();
  const controller = native ? new AbortController() : null;
  let sent = false;
  const timers = getTimerScope();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const start = () => {
    const { viewerUid, teamId, gameId, childId, sharedPath, session, generation, revision, getCurrent, summary: text } = input;
    if (!isFinalRecapId(viewerUid) || !isFinalRecapId(teamId) || !isFinalRecapId(gameId) ||
      !isTeamScheduleGameId(gameId) || parseRecurringPracticeOccurrenceId(gameId) ||
      (childId !== null && !isFinalRecapId(childId)) || sharedPath !== '' || typeof text !== 'string' ||
      typeof generation !== 'symbol' || typeof revision !== 'symbol') throw finalRecapError('notSent');
    const scope = { viewerUid, teamId, gameId, childId, sharedPath, session, generation };
    const summary = text.trim(), path = `teams/${teamId}/games/${gameId}`;
    const captured = capturePacketSession(viewerUid);
    const owner = getFinalRecapWriteOwner();
    const appUser = captured.sdk, ownerAuth = owner?.auth, ownerUser = ownerAuth?.currentUser;
    if (!owner || !appUser || !ownerUser || !session || captured.sdk !== session.sdk ||
      session.uid !== viewerUid || session.epoch !== captured.epoch || session.generation !== captured.generation ||
      session.provider !== captured.provider) throw finalRecapError('notSent');
    const { uid, email, emailVerified } = appUser;
    if ((email != null && typeof email !== 'string') || typeof emailVerified !== 'boolean') throw finalRecapError('notSent');
    const principal = { uid, email, emailVerified };
    const matches = (user: FinalRecapPrincipal) => user.uid === viewerUid && user.email === email && user.emailVerified === emailVerified;
    const projectId = owner.db.app.options.projectId;
    if (!projectId) throw finalRecapError('notSent');
    const currentAuth = () => {
      assertPacketSession(captured, true);
      return owner.db.app.options.projectId === projectId && getFinalRecapWriteOwner() === owner && owner.auth === ownerAuth && owner.auth.currentUser === ownerUser &&
        firebaseAuth.app?.name === owner.db.app.name && firebaseAuth.app?.options?.projectId === owner.db.app.options.projectId &&
        firebaseAuth.currentUser === appUser && matches(appUser) && matches(ownerUser);
    };
    if (!currentAuth() || isNativeRuntime() !== native || (native && remaining() <= 0)) throw finalRecapError('notSent');
    const read = () => {
      const e = getCurrent();
      return { e, game: finalRecapEvidence(e, scope, path, owner, principal) };
    };
    const initial = read();
    const nonRecapRevision = initial.e.nonRecapRevision;
    const check = ({ e, game }: ReturnType<typeof read>) => {
      if (!game || e.revision !== revision || e.nonRecapRevision !== nonRecapRevision || e.pending !== null ||
        e.online !== true || globalThis.navigator?.onLine === false || !currentAuth() || closed ||
        remaining() <= 0) throw finalRecapError('notSent');
    };
    check(initial);
    const result = () => ({ summary, summaryUpdatedAt: new Date(instant), summaryUpdatedBy: uid });
    let credentialCurrent = () => true;
    const stillCurrent = () => {
      try {
        const { e, game } = read();
        if (!game || e.nonRecapRevision !== nonRecapRevision ||
          (e.revision !== revision && (e.previousRevision !== revision ||
            !matchesFinalRecapEcho(game, owner, summary, instant, uid))) ||
          (e.pending !== null && (e.revision !== revision || e.pending.nonRecapRevision !== nonRecapRevision ||
            !matchesFinalRecapEcho(finalRecapRaw(e.pending.snapshot, owner.db, path, true), owner, summary, instant, uid)))) return false;
        return currentAuth() && credentialCurrent() && isNativeRuntime() === native;
      } catch { return false; }
    };
    const require = (condition: boolean) => { if (!condition) throw finalRecapError('notSent'); };
    const timeOpen = () => !closed && remaining() > 0;
    const runtimeOpen = () => isNativeRuntime() === native && timeOpen();
    const sdkPromise = () => dispatchFinalRecap(owner, teamId, gameId, result(), () => {
      check(read());
      require(runtimeOpen());
    });
    const nativePromise = (signal: AbortSignal) => {
      const guard = () => {
        require(timeOpen() && runtimeOpen());
        check(read());
        require(credentialCurrent() && runtimeOpen());
      };
      const op: PacketOperation = {
        original: captured, signal, deadline: instant + 12_000, check: guard, require,
        async step<T>(start: () => Promise<T>) {
          guard();
          try { return await start(); } finally { guard(); }
        },
        pinCredential(current) {
          guard();
          credentialCurrent = current;
          guard();
        }
      };
      const checkReply = () => {
        require(timeOpen() && runtimeOpen() && stillCurrent() && timeOpen());
      };
      return dispatchNativeFinalRecap(path, projectId, result(), op, () => { sent = true; }, checkReply);
    };
    return { sdkPromise, nativePromise, result, stillCurrent };
  };

  type Outcome = { ok: true; value: unknown } | { ok: false; code?: unknown };
  try {
    let attempt: ReturnType<typeof start>;
    try { attempt = start(); } catch { throw finalRecapError('notSent'); }
    if (controller) {
      const timeout = new Promise<NativeFinalRecapOutcome>(resolve => {
        timer = timers.setTimeout(() => resolve('incomplete'), Math.max(0, remaining()));
      });
      const outcome = await Promise.race([attempt.nativePromise(controller.signal), timeout]);
      // The race owns the final currency observation, even on expiry. Late
      // credential/transport continuations are fenced before reading evidence.
      if (!attempt.stillCurrent()) throw finalRecapError('stale');
      if (!sent) throw finalRecapError('notSent');
      if (remaining() > 0 && outcome === 'ack') return attempt.result();
      if (remaining() > 0 && outcome === 'refused') throw finalRecapError('refused');
      throw finalRecapError('commitStateUnknown');
    }
    let promise: ReturnType<typeof attempt.sdkPromise>;
    try { promise = attempt.sdkPromise(); } catch { throw finalRecapError('notSent'); }
    const settled = new Promise<Outcome>(resolve => {
      try {
        // Attach to the SDK promise itself; an arbitrary thenable is not an SDK ACK.
        Promise.prototype.then.call(promise,
          (value: unknown) => resolve({ ok: true, value }),
          (error: { code?: unknown } | null) => {
            try { resolve({ ok: false, code: error?.code }); } catch { resolve({ ok: false }); }
          });
      } catch { resolve({ ok: false }); }
    });
    const timeout = new Promise<Outcome>(resolve => {
      timer = timers.setTimeout(() => resolve({ ok: false }), Math.max(0, remaining()));
    });
    const outcome = await Promise.race([settled, timeout]);
    if (!attempt.stillCurrent()) throw finalRecapError('stale');
    if (remaining() <= 0) throw finalRecapError('commitStateUnknown');
    if (outcome.ok && outcome.value === undefined) return attempt.result();
    if (!outcome.ok && (outcome.code === 'permission-denied' || outcome.code === 'not-found')) throw finalRecapError('refused');
    throw finalRecapError('commitStateUnknown');
  } finally {
    closed = true;
    controller?.abort();
    if (timer !== undefined) timers.clearTimeout(timer);
  }
}

function buildLiveScoreUpdateDescription(score: GameScoreSnapshot) {
  return `Score update: Home ${normalizeGameScoreValue(score.homeScore)}, Away ${normalizeGameScoreValue(score.awayScore)}.`;
}

function createAppLiveEventId() {
  return `app-live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export type LiveGameClockSnapshot = {
  persistedClockMs: number;
  effectiveClockMs: number;
  running: boolean;
  period: string;
  updatedAt: Date;
};

function toClockDate(value: unknown, fallback = new Date()) {
  const normalized = normalizeScheduleDate(value);
  return normalized || fallback;
}

function normalizeClockMs(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

export function buildLiveGameClockPeriods(game: Record<string, any> | null | undefined) {
  const formation = game?.gamePlan || game?.rotationPlan || game || {};
  const periods = getPeriodsForFormation(formation).map((period: unknown) => compactString(period)).filter(Boolean);
  const activePeriod = compactString(game?.liveClockPeriod) || compactString(game?.period);
  if (activePeriod && !periods.includes(activePeriod)) {
    periods.unshift(activePeriod);
  }
  return periods.length ? periods : ['H1', 'H2'];
}

export function resolveLiveGameClockSnapshot(game: Record<string, any> | null | undefined, now = new Date()): LiveGameClockSnapshot {
  const persistedClockMs = normalizeClockMs(game?.liveClockMs ?? game?.gameClockMs);
  const running = game?.liveClockRunning === true;
  const updatedAt = toClockDate(game?.liveClockUpdatedAt ?? game?.clockUpdatedAt, now);
  const elapsedSinceUpdateMs = running ? Math.max(0, now.getTime() - updatedAt.getTime()) : 0;
  const periods = buildLiveGameClockPeriods(game);
  const requestedPeriod = compactString(game?.liveClockPeriod) || compactString(game?.period) || periods[0] || 'H1';
  const period = periods.includes(requestedPeriod) ? requestedPeriod : periods[0] || requestedPeriod;

  return {
    persistedClockMs,
    effectiveClockMs: persistedClockMs + elapsedSinceUpdateMs,
    running,
    period,
    updatedAt
  };
}

export async function updateLiveGameClockState(teamId: string, gameId: string, clock: {
  liveClockMs?: unknown;
  liveClockRunning?: boolean;
  liveClockPeriod?: string | null;
  currentGame?: Record<string, any> | null;
}, user: AuthUser) {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before updating the live clock.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before updating the live clock.');
  }

  assertGameAllowsLivePublishing(clock.currentGame);
  const now = new Date();
  const periods = buildLiveGameClockPeriods({ ...(clock.currentGame || {}), liveClockPeriod: clock.liveClockPeriod });
  const requestedPeriod = compactString(clock.liveClockPeriod) || compactString(clock.currentGame?.liveClockPeriod) || compactString(clock.currentGame?.period) || periods[0] || 'H1';
  const period = periods.includes(requestedPeriod) ? requestedPeriod : periods[0] || requestedPeriod;
  // The flip decision sees the incoming clock state (#5321): starting the
  // clock is the clock-started signal, so a start inside the pre-start grace
  // window flips the game live, while a start well before the game only
  // persists the clock state.
  const effectiveGameForLiveFlip = {
    ...(clock.currentGame || {}),
    ...(clock.liveClockMs !== undefined ? { liveClockMs: clock.liveClockMs } : {}),
    ...(clock.liveClockRunning !== undefined ? { liveClockRunning: clock.liveClockRunning } : {}),
    ...(clock.liveClockPeriod !== undefined && clock.liveClockPeriod !== null ? { liveClockPeriod: clock.liveClockPeriod } : {})
  };
  const payload: Record<string, unknown> = {
    liveClockMs: normalizeClockMs(clock.liveClockMs),
    liveClockRunning: clock.liveClockRunning === true,
    liveClockPeriod: period,
    liveClockUpdatedAt: now,
    liveClockUpdatedBy: user.uid,
    period,
    ...buildLiveTrackingGamePatch(effectiveGameForLiveFlip, user, now)
  };

  try {
    await withTimeout(Promise.resolve(updateGame(teamId, gameId, payload)), 'Live clock update');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST live clock update.', 'live-clock-update', error, { fallback: 'rest', teamId, gameId });
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, payload);
  }

  return payload;
}

function getLiveEventPeriod(game: Record<string, any> | null | undefined) {
  if (!compactString(game?.liveClockPeriod) && !compactString(game?.period)) return null;
  return resolveLiveGameClockSnapshot(game).period || compactString(game?.liveClockPeriod) || compactString(game?.period) || null;
}

function getLiveEventClockMs(game: Record<string, any> | null | undefined) {
  return resolveLiveGameClockSnapshot(game).effectiveClockMs;
}

function assertGameAllowsLivePublishing(game: Record<string, any> | null | undefined) {
  const reason = getLiveScoreBlockReason({
    status: game?.status,
    liveStatus: game?.liveStatus,
    date: toLiveStatusDate(game?.date) ?? undefined
  });
  if (reason) throw new LiveScorePublishingClosedError(reason);
}

// Legacy score writes set liveStartedAt even when the clock never ran.
export function isLiveClockStarted(game: Record<string, any> | null | undefined): boolean {
  return game?.liveClockRunning === true || normalizeClockMs(game?.liveClockMs ?? game?.gameClockMs) > 0;
}

export function gameAllowsLiveFlip(game: Record<string, any> | null | undefined, now: Date = new Date()): boolean {
  return Boolean(game && !isFinalGame(game)
    && toLiveStatusDate(game.date) && isLiveGameTimeWindowCurrent(game.date, now) && isLiveClockStarted(game));
}

function buildLiveTrackingGamePatch(game: Record<string, any> | null | undefined, _user: AuthUser, now: Date) {
  if (!game || !isLiveGameTimeWindowCurrent(game.date, now)) return {};
  const storedLive = String(game?.liveStatus || '').trim().toLowerCase() === 'live';
  if (storedLive) {
    // Already live: only canonicalize a padded/cased stored status, without
    // re-stamping liveStartedAt (#5321).
    const payload: Record<string, unknown> = {};
    if (game?.liveStatus !== 'live') {
      payload.liveStatus = 'live';
    }
    if (game?.liveHasData !== true) {
      payload.liveHasData = true;
    }
    return payload;
  }
  if (!gameAllowsLiveFlip(game, now)) return {};
  const payload: Record<string, unknown> = { liveStatus: 'live' };
  if (game?.liveHasData !== true) {
    payload.liveHasData = true;
  }
  if (!game?.liveStartedAt) {
    payload.liveStartedAt = now;
  }
  return payload;
}

/**
 * The live status a publish actually committed (#5321): 'live' when the game
 * was already live or this publish flipped it, otherwise null so callers do
 * not treat a deferred flip as a live game.
 */
function resolveCommittedLiveStatus(game: Record<string, any> | null | undefined, liveGamePatch: Record<string, unknown>, now: Date): { liveStatus: 'live' } | null {
  if (!isLiveGameTimeWindowCurrent(game?.date, now)) return null;
  if (liveGamePatch.liveStatus === 'live') return { liveStatus: 'live' };
  if (String(game?.liveStatus || '').trim().toLowerCase() === 'live') return { liveStatus: 'live' };
  return null;
}

// Only unambiguously premature stamps are safe to clear. Old games may need wrapup.
export function isGameLiveStatusStuck(game: Record<string, any> | null | undefined, now: Date = new Date()): boolean {
  if (!game || game.status !== 'scheduled' || String(game.liveStatus).trim().toLowerCase() !== 'live') return false;
  if ((game.type !== undefined && game.type !== 'game') || game.isCancelled || game.cancelled || game.deleted || game.isDeleted
    || game.trackingEngine === 'diamond-v2' || game.badgeScoreControl || isLiveClockStarted(game)) return false;
  const start = toLiveStatusDate(game.date);
  return Boolean(start && start.getTime() - now.getTime() > LIVE_STATUS_PRE_START_GRACE_MS);
}

export async function repairStuckLiveGameStatusForApp(teamId: string, gameId: string, game: Record<string, any> | null | undefined, user: AuthUser): Promise<boolean> {
  if (!teamId || !gameId || !user?.uid || !game?.isTeamAdmin || !isGameLiveStatusStuck(game)) return false;
  const session = capturePacketSession(user.uid);
  const assertCurrent = () => assertPacketSession(session);
  assertCurrent();
  const path = `teams/${teamId}/games/${gameId}`;
  const patch = { liveStatus: 'scheduled', liveStartedAt: null };
  if (isNativeRuntime()) {
    const snapshot = await nativeGetDocumentSnapshot(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, assertCurrent);
    assertCurrent();
    if (!snapshot.updateTime || !isGameLiveStatusStuck(snapshot.document)) return false;
    try {
      await nativeCommitWrites([{
        update: { name: getFirestoreDocumentName(path), fields: buildFirestoreFields(patch) },
        updateMask: { fieldPaths: Object.keys(patch) },
        currentDocument: { updateTime: snapshot.updateTime }
      }], assertCurrent);
      assertCurrent();
      return true;
    } catch (error) {
      if (isNativeConflictError(error)) return false;
      throw error;
    }
  }
  return withTimeout(runTransaction(db, async (transaction: any) => {
    assertCurrent();
    const ref = doc(db, path);
    const snapshot = await transaction.get(ref);
    assertCurrent();
    if (!snapshot.exists() || !isGameLiveStatusStuck(snapshot.data())) return false;
    transaction.set(ref, patch, { merge: true });
    return true;
  }), 'Live status repair');
}

async function runNativeScoreUpdatePublish(
  teamId: string,
  gameId: string,
  score: GameScoreSnapshot,
  user: AuthUser,
  previousScore?: Partial<GameScoreSnapshot> | null,
  createdAt = new Date(),
  assertCurrent?: () => void
) {
  const gamePath = `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const snapshot = await nativeGetDocumentSnapshot(gamePath, assertCurrent);
      assertCurrent?.();
      const currentGame = (snapshot.document || {}) as Record<string, unknown>;
      assertGameAllowsLivePublishing(currentGame);
      const lifecycleNow = new Date();
      const liveGamePatch = buildLiveTrackingGamePatch(currentGame, user, lifecycleNow);
      const payload = {
        eventId: createAppLiveEventId(),
        type: 'score_update',
        period: getLiveEventPeriod(currentGame),
        gameClockMs: getLiveEventClockMs(currentGame),
        description: buildLiveScoreUpdateDescription(score),
        homeScore: normalizeGameScoreValue(score.homeScore),
        awayScore: normalizeGameScoreValue(score.awayScore),
        previousHomeScore: previousScore?.homeScore !== undefined ? normalizeGameScoreValue(previousScore.homeScore) : normalizeGameScoreValue(currentGame?.homeScore),
        previousAwayScore: previousScore?.awayScore !== undefined ? normalizeGameScoreValue(previousScore.awayScore) : normalizeGameScoreValue(currentGame?.awayScore),
        createdBy: user.uid,
        createdByName: user.displayName || user.email || 'Staff',
        createdAt
      };
      await nativeCommitWrites([
        {
          update: {
            name: getFirestoreDocumentName(`teams/${teamId}/games/${gameId}`),
            fields: buildFirestoreFields({
              homeScore: payload.homeScore,
              awayScore: payload.awayScore,
              scoreUpdatedAt: createdAt,
              scoreUpdatedBy: user.uid,
              ...liveGamePatch
            })
          },
          updateMask: {
            fieldPaths: ['homeScore', 'awayScore', 'scoreUpdatedAt', 'scoreUpdatedBy', ...Object.keys(liveGamePatch)]
          },
          currentDocument: snapshot.exists
            ? { updateTime: snapshot.updateTime }
            : { exists: false }
        },
        {
          update: {
            name: getFirestoreDocumentName(`teams/${teamId}/games/${gameId}/liveEvents/${payload.eventId}`),
            fields: buildFirestoreFields(payload)
          },
          currentDocument: { exists: false }
        }
      ], assertCurrent);
      assertCurrent?.();
      updateLocalLiveGameSnapshot(teamId, gameId, (local) => ({
        ...local,
        homeScore: payload.homeScore,
        awayScore: payload.awayScore
      }));
      invalidateParentScheduleCaches(user, { teamId, id: gameId });
      return {
        ...payload,
        committedLifecycle: resolveCommittedLiveStatus(currentGame, liveGamePatch, lifecycleNow)
      };
    } catch (error) {
      if (isNativeConflictError(error) && attempt < 2) continue;
      throw error;
    }
  }
  throw new Error('Unable to publish live score update.');
}

export async function flushPendingLivePublishOperations(
  queue: PendingLivePublishOperation[],
  processor: (operation: PendingLivePublishOperation) => Promise<void>
) {
  const remaining: PendingLivePublishOperation[] = [];
  for (let index = 0; index < queue.length; index += 1) {
    const operation = queue[index];
    try {
      await processor(operation);
    } catch (error) {
      remaining.push(operation);
      if (isNativeOfflineError(error)) {
        remaining.push(...queue.slice(index + 1));
        break;
      }
    }
  }
  return remaining;
}

async function flushPendingLivePublishQueue() {
  if (!isNativeRuntime()) return;
  if (livePublishQueueFlushPromise) return livePublishQueueFlushPromise;

  livePublishQueueFlushPromise = (async () => {
    const queue = readPendingLivePublishQueue();
    if (!queue.length) return;
    const remaining = await flushPendingLivePublishOperations(queue, async (operation) => {
      if (operation.kind === 'score_update') {
        await runNativeScoreUpdatePublish(
          operation.teamId,
          operation.gameId,
          operation.score,
          operation.user as AuthUser,
          operation.previousScore,
          new Date(operation.createdAt)
        );
        return;
      }
      await runNativePlayerGameStatWrite(
        operation.teamId,
        operation.gameId,
        operation.playerId,
        operation.stat,
        operation.user as AuthUser,
        new Date(operation.createdAt)
      );
    });
    writePendingLivePublishQueue(remaining);
  })().finally(() => {
    livePublishQueueFlushPromise = null;
  });
  return livePublishQueueFlushPromise;
}

export async function publishLiveScoreUpdateEvent(teamId: string, gameId: string, score: GameScoreSnapshot, user: AuthUser, previousScore?: Partial<GameScoreSnapshot> | null, assertCurrent?: () => void) {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before posting live play-by-play.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before posting live play-by-play.');
  }

  assertCurrent?.();
  ensureLivePublishQueueFlushListener();
  const lockKey = `score-update:${teamId}:${gameId}`;
  return withLivePublishLock(lockKey, async () => {
    assertCurrent?.();
    if (isNativeRuntime()) {
      await flushPendingLivePublishQueue().catch(() => undefined);
    }

    assertCurrent?.();
    const createdAt = new Date();
    try {
      if (isNativeRuntime()) {
        return await runNativeScoreUpdatePublish(teamId, gameId, score, user, previousScore, createdAt, assertCurrent);
      }

      const gamePath = `teams/${teamId}/games/${gameId}`;
      const { payload, committedLifecycle } = await withTimeout(runTransaction(db, async (transaction: any) => {
        assertCurrent?.();
        const gameRef = doc(db, gamePath);
        const gameSnap = await transaction.get(gameRef);
        assertCurrent?.();
        const gameData = (gameSnap.exists?.() ? gameSnap.data() || {} : {}) as Record<string, unknown>;
        assertGameAllowsLivePublishing(gameData);
        const lifecycleNow = new Date();
        const liveGamePatch = buildLiveTrackingGamePatch(gameData, user, lifecycleNow);
        const nextPayload = {
          eventId: createAppLiveEventId(),
          type: 'score_update',
          period: getLiveEventPeriod(gameData),
          gameClockMs: getLiveEventClockMs(gameData),
          description: buildLiveScoreUpdateDescription(score),
          homeScore: normalizeGameScoreValue(score.homeScore),
          awayScore: normalizeGameScoreValue(score.awayScore),
          previousHomeScore: previousScore?.homeScore !== undefined ? normalizeGameScoreValue(previousScore.homeScore) : normalizeGameScoreValue(gameData?.homeScore),
          previousAwayScore: previousScore?.awayScore !== undefined ? normalizeGameScoreValue(previousScore.awayScore) : normalizeGameScoreValue(gameData?.awayScore),
          createdBy: user.uid,
          createdByName: user.displayName || user.email || 'Staff',
          createdAt
        };
        transaction.set(gameRef, {
          homeScore: nextPayload.homeScore,
          awayScore: nextPayload.awayScore,
          scoreUpdatedAt: createdAt,
          scoreUpdatedBy: user.uid,
          ...liveGamePatch
        }, { merge: true });
        transaction.set(doc(db, `${gamePath}/liveEvents/${nextPayload.eventId}`), nextPayload);
        return { payload: nextPayload, committedLifecycle: resolveCommittedLiveStatus(gameData, liveGamePatch, lifecycleNow) };
      }) as Promise<{ payload: LiveScoreEventPayload; committedLifecycle: { liveStatus: 'live' } | null }>, 'Live score event');
      assertCurrent?.();
      updateLocalLiveGameSnapshot(teamId, gameId, (local) => ({
        ...local,
        homeScore: payload.homeScore,
        awayScore: payload.awayScore
      }));
      invalidateParentScheduleCaches(user, { teamId, id: gameId });
      return {
        ...payload,
        committedLifecycle
      };
    } catch (error) {
      assertCurrent?.();
      if (error instanceof LiveScorePublishingClosedError || !isNativeRuntime()) throw error;
      logScheduleWarning('Queueing native live score event publish.', 'live-score-publish-queue', error, { fallback: 'queue', teamId, gameId });
      if (!isNativeOfflineError(error)) throw error;
      const queuedOperation: PendingLivePublishOperation = {
        id: buildPendingLivePublishId(),
        kind: 'score_update',
        teamId,
        gameId,
        score: {
          homeScore: normalizeGameScoreValue(score.homeScore),
          awayScore: normalizeGameScoreValue(score.awayScore)
        },
        previousScore,
        user: {
          uid: user.uid,
          displayName: compactString(user.displayName),
          email: compactString(user.email)
        },
        createdAt: createdAt.toISOString()
      };
      enqueuePendingLivePublish(queuedOperation);
      updateLocalLiveGameSnapshot(teamId, gameId, (local) => ({
        ...local,
        homeScore: normalizeGameScoreValue(score.homeScore),
        awayScore: normalizeGameScoreValue(score.awayScore)
      }));
      return {
        eventId: createAppLiveEventId(),
        type: 'score_update',
        period: null,
        gameClockMs: 0,
        description: buildLiveScoreUpdateDescription(score),
        homeScore: normalizeGameScoreValue(score.homeScore),
        awayScore: normalizeGameScoreValue(score.awayScore),
        previousHomeScore: previousScore?.homeScore !== undefined ? normalizeGameScoreValue(previousScore.homeScore) : null,
        previousAwayScore: previousScore?.awayScore !== undefined ? normalizeGameScoreValue(previousScore.awayScore) : null,
        createdBy: user.uid,
        createdByName: user.displayName || user.email || 'Staff',
        createdAt,
        committedLifecycle: null
      };
    }
  });
}

export async function loadGameDayLiveEventsForApp(teamId: string, gameId: string, options: { fullHistory?: boolean } = {}) {
  if (!teamId || !gameId) return [];
  try {
    const readOptions = options.fullHistory
      ? options
      : { ...options, maxEvents: MAX_ACTIVE_GAME_LIVE_EVENTS };
    return await withTimeout(Promise.resolve(getLiveEvents(teamId, gameId, readOptions)), 'Game day live events');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST game day live events.', 'game-day-live-events-load', error, { fallback: 'rest', teamId, gameId });
    const gamePath = `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`;
    let fullHistory = options.fullHistory === true;
    if (!fullHistory) {
      const game = await nativeGetDocument(gamePath);
      if (!game) throw new Error('Game could not be loaded before reading live events.');
      fullHistory = [game.status, game.liveStatus].some((value) => (
        ['completed', 'final'].includes(String(value || '').trim().toLowerCase())
      ));
    }
    if (fullHistory) {
      // The pager must finish or throw; a partial result would corrupt foul totals/replay.
      return await nativeListCollection(`${gamePath}/liveEvents`, { orderBy: 'createdAt asc' });
    }
    const events = await nativeListCollection(
      `${gamePath}/liveEvents`,
      {
        pageSize: MAX_ACTIVE_GAME_LIVE_EVENTS,
        orderBy: 'createdAt desc',
        stopAfterFullPage: true,
        stopAfterDocumentCount: MAX_ACTIVE_GAME_LIVE_EVENTS
      }
    );
    return events.slice(0, MAX_ACTIVE_GAME_LIVE_EVENTS).reverse();
  }
}

export async function saveGameDaySubstitutionForApp(
  teamId: string,
  gameId: string,
  user: AuthUser,
  payload: {
    rotationPlan: Record<string, any>;
    rotationActual: Record<string, any>;
    coachingNotes: any[];
  }
) {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before saving substitutions.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before saving substitutions.');
  }

  const patch = {
    rotationPlan: payload.rotationPlan || {},
    rotationActual: payload.rotationActual || {},
    coachingNotes: Array.isArray(payload.coachingNotes) ? payload.coachingNotes : []
  };

  try {
    await withTimeout(Promise.resolve(updateGame(teamId, gameId, patch)), 'Game day substitution save');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST game day substitution save.', 'game-day-substitution-save', error, { fallback: 'rest', teamId, gameId });
    await nativePatchDocument(`teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`, patch);
  }

  return patch;
}

function formatTrackerClock(clockMs: unknown) {
  const totalSeconds = Math.max(0, Math.floor(normalizeClockMs(clockMs) / 1000));
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function buildPlayerGameStatDescription(playerName: string, playerNumber: string, statKey: 'pts' | 'fouls', value: number) {
  const identity = playerNumber ? `#${playerNumber} ${playerName}` : playerName;
  if (statKey === 'fouls') {
    return `${identity} FOULS +${value}`;
  }
  return `${identity} scored ${value} points.`;
}

function buildUndoPlayerGameStatDescription(playerName: string, playerNumber: string, statKey: 'pts' | 'fouls', value: number) {
  const identity = playerNumber ? `#${playerNumber} ${playerName}` : playerName;
  if (statKey === 'fouls') {
    return `Undo ${identity} FOULS +${value}`;
  }
  return `Undo ${identity} ${value} point${value === 1 ? '' : 's'}.`;
}

function buildPlayerGameStatTrackerText(playerName: string, playerNumber: string, statKey: 'pts' | 'fouls', value: number) {
  const identity = playerNumber ? `#${playerNumber} ${playerName}` : playerName;
  if (statKey === 'fouls') {
    return `${identity} FOULS ${value >= 0 ? '+' : ''}${value}`;
  }
  return `${identity} PTS ${value >= 0 ? '+' : ''}${value}`;
}

function buildPlayerGameStatLiveEvent({
  playerId,
  playerName,
  playerNumber,
  statKey,
  value,
  homeScore,
  awayScore,
  user,
  game = null,
  eventId = createAppLiveEventId(),
  description = buildPlayerGameStatDescription(playerName, playerNumber, statKey, value)
}: {
  playerId: string;
  playerName: string;
  playerNumber: string;
  statKey: 'pts' | 'fouls';
  value: number;
  homeScore: number;
  awayScore: number;
  user: AuthUser;
  game?: Record<string, any> | null;
  eventId?: string;
  description?: string;
}) {
  return {
    eventId,
    ...liveStatsMetadata(game || {}),
    type: 'stat',
    period: getLiveEventPeriod(game),
    gameClockMs: getLiveEventClockMs(game),
    playerId,
    playerName,
    playerNumber,
    statKey,
    value,
    isOpponent: false,
    description,
    homeScore: normalizeGameScoreValue(homeScore),
    awayScore: normalizeGameScoreValue(awayScore),
    createdBy: user.uid,
    createdByName: user.displayName || user.email || 'Staff',
    createdAt: serverTimestamp()
  };
}

export function buildPlayerScoringLiveEvent({
  playerId,
  playerName,
  playerNumber,
  statKey,
  value,
  homeScore,
  awayScore,
  user,
  game = null,
  eventId = createAppLiveEventId()
}: {
  playerId: string;
  playerName: string;
  playerNumber: string;
  statKey: 'pts';
  value: 2;
  homeScore: number;
  awayScore: number;
  user: AuthUser;
  game?: Record<string, any> | null;
  eventId?: string;
}) {
  return buildPlayerGameStatLiveEvent({ playerId, playerName, playerNumber, statKey, value, homeScore, awayScore, user, game, eventId });
}

// Quick score controls publish public live events. Configured-private metrics
// must use the full tracker; never route them through this public-only path.
function assertPublicQuickStat(config: Record<string, unknown> | null, statKey: string) {
  if (!config) throw new Error('Stat configuration unavailable; no player stat was published.');
  if (privatePlayerStatIds(config).has(statKey)) throw new Error('Private player stats require the full tracker.');
}

async function verifyQuickStatConfig(transaction: any, teamId: string, game: Record<string, unknown>, statKey: string) {
  const configId = compactString(game.statTrackerConfigId);
  if (!configId) assertPublicQuickStat(null, statKey);
  const snapshot = await transaction.get(doc(db, `teams/${teamId}/statTrackerConfigs/${configId}`));
  assertPublicQuickStat(snapshot.data() || null, statKey);
}

async function nativeQuickStatConfigWrites(teamId: string, game: Record<string, unknown>, statKey: string) {
  const configId = compactString(game.statTrackerConfigId);
  if (!configId) assertPublicQuickStat(null, statKey);
  const path = `teams/${teamId}/statTrackerConfigs/${configId}`;
  const snapshot = await nativeGetDocumentSnapshot(`teams/${encodeURIComponent(teamId)}/statTrackerConfigs/${encodeURIComponent(configId)}`);
  assertPublicQuickStat(snapshot.exists ? snapshot.document as Record<string, unknown> : null, statKey);
  if (!snapshot.updateTime) throw new Error('Stat configuration revision unavailable; no player stat was published.');
  return [{ verify: getFirestoreDocumentName(path), currentDocument: { updateTime: snapshot.updateTime } }];
}

async function runNativePlayerGameStatWrite(
  teamId: string,
  gameId: string,
  playerId: string,
  stat: PlayerGameStatInput,
  user: AuthUser,
  scoreUpdatedAt = new Date()
): Promise<PlayerGameStatResult> {
  const playerName = compactString(stat.playerName) || 'Player';
  const playerNumber = compactString(stat.playerNumber);
  const teamSide = stat.teamSide === 'away' ? 'away' : 'home';
  const gamePath = `teams/${teamId}/games/${gameId}`;
  const encodedGamePath = `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`;
  const statKey = stat.statKey;
  const value = Number(stat.value) as 1 | 2;
  const integrityState = await loadLiveScoreIntegrityState(teamId, gameId).catch(() => null);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const [gameSnapshot, statsSnapshot] = await Promise.all([
        nativeGetDocumentSnapshot(encodedGamePath),
        nativeGetDocumentSnapshot(`${encodedGamePath}/aggregatedStats/${encodeURIComponent(playerId)}`)
      ]);
      const gameDoc = (gameSnapshot.document || {}) as Record<string, unknown>;
      assertGameAllowsLivePublishing(gameDoc);
      const configWrites = await nativeQuickStatConfigWrites(teamId, gameDoc, stat.statKey);
      const scoreBase = resolveScoreFromIntegrityState(gameDoc, integrityState);
      const statsDoc = (statsSnapshot.document || {}) as Record<string, unknown>;
      const awayScore = scoreBase.awayScore + (statKey === 'pts' && teamSide === 'away' ? value : 0);
      const homeScore = scoreBase.homeScore + (statKey === 'pts' && teamSide === 'home' ? value : 0);
      const existingStats = readLiveStats(statsDoc, gameDoc);
      const playerStatTotal = normalizeGameScoreValue(existingStats[statKey]) + value;
      existingStats[statKey] = playerStatTotal;
      const lifecycleNow = new Date();
      const liveGamePatch = buildLiveTrackingGamePatch(gameDoc, user, lifecycleNow);
      const liveEventId = createAppLiveEventId();
      const trackerEventId = createAppLiveEventId();
      const liveEvent = buildPlayerGameStatLiveEvent({ playerId, playerName, playerNumber, statKey, value, homeScore, awayScore, user, game: gameDoc, eventId: liveEventId });
      const trackerEvent = buildTrackerEventDocument({
        text: buildPlayerGameStatTrackerText(playerName, playerNumber, statKey, value),
        clock: formatTrackerClock(getLiveEventClockMs(gameDoc)),
        period: getLiveEventPeriod(gameDoc),
        timestamp: scoreUpdatedAt,
        playerName,
        playerNumber,
        teamSide,
        undoData: {
          type: 'stat',
          playerId,
          statKey,
          value,
          isOpponent: false
        }
      }, user);
      const gamePatch: Record<string, unknown> = {
        scoreUpdatedAt,
        scoreUpdatedBy: user.uid,
        ...liveGamePatch
      };
      if (statKey === 'pts') {
        gamePatch.homeScore = homeScore;
        gamePatch.awayScore = awayScore;
      }

      await nativeCommitWrites([
        ...configWrites,
        {
          update: {
            name: getFirestoreDocumentName(gamePath),
            fields: buildFirestoreFields(gamePatch)
          },
          updateMask: {
            fieldPaths: Object.keys(gamePatch)
          },
          currentDocument: gameSnapshot.exists
            ? { updateTime: gameSnapshot.updateTime }
            : { exists: false }
        },
        {
          update: {
            name: getFirestoreDocumentName(`${gamePath}/aggregatedStats/${playerId}`),
            fields: buildFirestoreFields({
              playerName,
              playerNumber,
              stats: existingStats,
              ...liveStatsMetadata(gameDoc)
            })
          },
          updateMask: {
            fieldPaths: ['playerName', 'playerNumber', 'stats', 'liveStatsVersion', 'liveStatsEpoch']
          },
          currentDocument: statsSnapshot.exists
            ? { updateTime: statsSnapshot.updateTime }
            : { exists: false }
        },
        {
          update: {
            name: getFirestoreDocumentName(`${gamePath}/liveEvents/${liveEventId}`),
            fields: buildFirestoreFields({
              ...liveEvent,
              eventId: liveEventId,
              createdAt: scoreUpdatedAt
            })
          },
          currentDocument: { exists: false }
        },
        {
          update: {
            name: getFirestoreDocumentName(`${gamePath}/events/${trackerEventId}`),
            fields: buildFirestoreFields({
              ...trackerEvent,
              eventId: trackerEventId,
              timestamp: scoreUpdatedAt.getTime()
            })
          },
          currentDocument: { exists: false }
        }
      ]);

      updateLocalLiveGameSnapshot(teamId, gameId, (local) => ({
        ...local,
        homeScore,
        awayScore,
        playerPoints: {
          ...(local.playerPoints || {}),
          [playerId]: statKey === 'pts' ? playerStatTotal : normalizeGameScoreValue(local.playerPoints?.[playerId])
        }
      }));
      invalidateParentScheduleCaches(user, { teamId, id: gameId });

      return {
        homeScore,
        awayScore,
        playerId,
        playerName,
        playerNumber,
        statKey,
        value,
        playerStatTotal,
        trackerEventId,
        liveEventId,
        liveEvent: {
          ...liveEvent,
          eventId: liveEventId,
          createdAt: scoreUpdatedAt
        },
        committedLifecycle: resolveCommittedLiveStatus(gameDoc, liveGamePatch, lifecycleNow)
      };
    } catch (error) {
      if (isNativeConflictError(error) && attempt < 2) continue;
      throw error;
    }
  }

  throw new Error('Unable to record player game stat.');
}

export async function recordPlayerGameStat(teamId: string, gameId: string, playerId: string, stat: PlayerGameStatInput, user: AuthUser): Promise<PlayerGameStatResult> {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before recording player stats.');
  }
  if (!playerId) {
    throw new Error('Select a player before recording player stats.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before recording player stats.');
  }
  if ((stat?.statKey !== 'pts' && stat?.statKey !== 'fouls') || ![1, 2].includes(Number(stat?.value))) {
    throw new Error('Unsupported player stat action.');
  }

  const playerName = compactString(stat.playerName) || 'Player';
  const playerNumber = compactString(stat.playerNumber);
  const teamSide = stat.teamSide === 'away' ? 'away' : 'home';
  const gamePath = `teams/${teamId}/games/${gameId}`;
  const statsPath = `${gamePath}/aggregatedStats/${playerId}`;
  const liveEventsPath = `${gamePath}/liveEvents`;
  const eventsPath = `${gamePath}/events`;
  const integrityState = await loadLiveScoreIntegrityState(teamId, gameId).catch(() => null);
  ensureLivePublishQueueFlushListener();

  return withLivePublishLock(`player-stat:${teamId}:${gameId}`, async () => {
    if (isNativeRuntime()) {
      await flushPendingLivePublishQueue().catch(() => undefined);
    }

    try {
      const result: PlayerGameStatResult = await withTimeout(runTransaction(db, async (transaction: any) => {
      const gameRef = doc(db, gamePath);
      const statsRef = doc(db, statsPath);
      const [gameSnap, statsSnap] = await Promise.all([
        transaction.get(gameRef),
        transaction.get(statsRef)
      ]);
      const gameData = (gameSnap.exists?.() ? gameSnap.data() || {} : {}) as Record<string, unknown>;
      assertGameAllowsLivePublishing(gameData);
      await verifyQuickStatConfig(transaction, teamId, gameData, stat.statKey);
      const scoreBase = resolveScoreFromIntegrityState(gameData, integrityState);
      const statsData = (statsSnap.exists?.() ? statsSnap.data() || {} : {}) as Record<string, unknown>;
      const scoreUpdatedAt = new Date();
      const statKey = stat.statKey;
      const value = Number(stat.value) as 1 | 2;
      const awayScore = scoreBase.awayScore + (statKey === 'pts' && teamSide === 'away' ? value : 0);
      const homeScore = scoreBase.homeScore + (statKey === 'pts' && teamSide === 'home' ? value : 0);
      const playerStats = readLiveStats(statsData, gameData);
      const playerStatTotal = normalizeGameScoreValue(playerStats[statKey]) + value;
      const liveGamePatch = buildLiveTrackingGamePatch(gameData, user, scoreUpdatedAt);
      const liveEventId = createAppLiveEventId();
      const trackerEventId = createAppLiveEventId();
      const liveEvent = buildPlayerGameStatLiveEvent({ playerId, playerName, playerNumber, statKey, value, homeScore, awayScore, user, game: gameData, eventId: liveEventId });
      const trackerEvent = buildTrackerEventDocument({
        text: buildPlayerGameStatTrackerText(playerName, playerNumber, statKey, value),
        clock: formatTrackerClock(getLiveEventClockMs(gameData)),
        period: getLiveEventPeriod(gameData),
        timestamp: scoreUpdatedAt,
        playerName,
        playerNumber,
        teamSide,
        undoData: {
          type: 'stat',
          playerId,
          statKey,
          value,
          isOpponent: false
        }
      }, user);

      const gamePatch: Record<string, unknown> = {
        scoreUpdatedAt,
        scoreUpdatedBy: user.uid,
        ...liveGamePatch
      };
      if (statKey === 'pts') {
        gamePatch.homeScore = homeScore;
        gamePatch.awayScore = awayScore;
      }

      transaction.set(gameRef, gamePatch, { merge: true });
      transaction.set(statsRef, {
        playerName,
        playerNumber,
        stats: { ...playerStats, [statKey]: playerStatTotal },
        ...liveStatsMetadata(gameData)
      }, { mergeFields: ['playerName', 'playerNumber', 'stats', 'liveStatsVersion', 'liveStatsEpoch'] });
      transaction.set(doc(collection(db, liveEventsPath), liveEventId), liveEvent);
      transaction.set(doc(collection(db, eventsPath), trackerEventId), trackerEvent);

      return {
        homeScore,
        awayScore,
        playerId,
        playerName,
        playerNumber,
        statKey,
        value,
        playerStatTotal,
        trackerEventId,
        liveEventId,
        liveEvent,
        committedLifecycle: resolveCommittedLiveStatus(gameData, liveGamePatch, scoreUpdatedAt)
      };
    }) as Promise<PlayerGameStatResult>, 'Player game stat');

      updateLocalLiveGameSnapshot(teamId, gameId, (local) => ({
        ...local,
        homeScore: result.homeScore,
        awayScore: result.awayScore,
        playerPoints: {
          ...(local.playerPoints || {}),
          [playerId]: stat.statKey === 'pts' ? result.playerStatTotal : normalizeGameScoreValue(local.playerPoints?.[playerId])
        }
      }));
      invalidateParentScheduleCaches(user, { teamId, id: gameId });
      return result;
    } catch (error) {
      if (!isNativeRuntime()) throw error;
      logScheduleWarning('Queueing native player stat write.', 'player-stat-write-queue', error, { fallback: 'queue', teamId, gameId, playerId });
      if (!isNativeOfflineError(error)) {
        return runNativePlayerGameStatWrite(teamId, gameId, playerId, stat, user);
      }

      const createdAt = new Date();
      enqueuePendingLivePublish({
        id: buildPendingLivePublishId(),
        kind: 'player_game_stat',
        teamId,
        gameId,
        playerId,
        stat,
        user: {
          uid: user.uid,
          displayName: compactString(user.displayName),
          email: compactString(user.email)
        },
        createdAt: createdAt.toISOString()
      });
      const localSnapshot = readLocalLiveGameSnapshot(teamId, gameId);
      const optimisticAwayScore = localSnapshot.awayScore + (stat.statKey === 'pts' && teamSide === 'away' ? Number(stat.value) : 0);
      const optimisticHomeScore = localSnapshot.homeScore + (stat.statKey === 'pts' && teamSide === 'home' ? Number(stat.value) : 0);
      const optimisticPlayerStatTotal = normalizeGameScoreValue(localSnapshot.playerPoints?.[playerId]) + (stat.statKey === 'pts' ? Number(stat.value) : 0);
      updateLocalLiveGameSnapshot(teamId, gameId, (local) => ({
        ...local,
        homeScore: optimisticHomeScore,
        awayScore: optimisticAwayScore,
        playerPoints: {
          ...(local.playerPoints || {}),
          [playerId]: optimisticPlayerStatTotal
        }
      }));

      const liveEventId = createAppLiveEventId();
      const trackerEventId = createAppLiveEventId();
      const liveEvent = {
        ...buildPlayerGameStatLiveEvent({
          playerId,
          playerName,
          playerNumber,
          statKey: stat.statKey,
          value: Number(stat.value),
          homeScore: optimisticHomeScore,
          awayScore: optimisticAwayScore,
          user,
          game: null,
          eventId: liveEventId
        }),
        eventId: liveEventId,
        createdAt
      };

      return {
        homeScore: optimisticHomeScore,
        awayScore: optimisticAwayScore,
        playerId,
        playerName,
        playerNumber,
        statKey: stat.statKey,
        value: Number(stat.value) as 1 | 2,
        playerStatTotal: optimisticPlayerStatTotal,
        trackerEventId,
        liveEventId,
        liveEvent,
        committedLifecycle: null
      };
    }
  });
}

export async function undoRecordedPlayerGameStat(teamId: string, gameId: string, stat: UndoPlayerGameStatInput, user: AuthUser): Promise<UndoPlayerGameStatResult> {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before undoing player stats.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before undoing player stats.');
  }

  const playerName = compactString(stat.playerName) || 'Player';
  const playerNumber = compactString(stat.playerNumber);
  const teamSide = stat.teamSide === 'away' ? 'away' : 'home';
  const gamePath = `teams/${teamId}/games/${gameId}`;
  const statsPath = `${gamePath}/aggregatedStats/${stat.playerId}`;

  try {
    const result: UndoPlayerGameStatResult = await withTimeout(runTransaction(db, async (transaction: any) => {
      const gameRef = doc(db, gamePath);
      const statsRef = doc(db, statsPath);
      const [gameSnap, statsSnap] = await Promise.all([
        transaction.get(gameRef),
        transaction.get(statsRef)
      ]);
      const gameData = gameSnap.exists?.() ? gameSnap.data() || {} : {};
      await verifyQuickStatConfig(transaction, teamId, gameData, stat.statKey);
      const statsData = statsSnap.exists?.() ? statsSnap.data() || {} : {};
      if (!liveStatsMatchEpoch(statsData, gameData)) throw new Error('Player totals were reset; this undo is no longer valid.');
      const originalEvent = await transaction.get(doc(db, `${gamePath}/liveEvents/${stat.liveEventId}`));
      if (!originalEvent.exists?.() || !liveStatsMatchEpoch(originalEvent.data?.() || {}, gameData)) {
        throw new Error('The original stat belongs to an earlier tracking session; this undo is no longer valid.');
      }
      const scoreUpdatedAt = new Date();
      const value = Number(stat.value) || 0;
      const nextHomeScore = normalizeGameScoreValue(gameData.homeScore) - (stat.statKey === 'pts' && teamSide === 'home' ? value : 0);
      const nextAwayScore = normalizeGameScoreValue(gameData.awayScore) - (stat.statKey === 'pts' && teamSide === 'away' ? value : 0);
      const playerStatTotal = Math.max(0, normalizeGameScoreValue(readLiveStats(statsData, gameData)[stat.statKey]) - value);
      const liveEventId = createAppLiveEventId();
      const trackerEventId = createAppLiveEventId();
      const liveEvent = buildPlayerGameStatLiveEvent({
        playerId: stat.playerId,
        playerName,
        playerNumber,
        statKey: stat.statKey,
        value: -value,
        homeScore: nextHomeScore,
        awayScore: nextAwayScore,
        user,
        game: gameData,
        eventId: liveEventId,
        description: buildUndoPlayerGameStatDescription(playerName, playerNumber, stat.statKey, value)
      });
      const trackerEvent = buildTrackerEventDocument({
        text: buildPlayerGameStatTrackerText(playerName, playerNumber, stat.statKey, -value),
        clock: formatTrackerClock(getLiveEventClockMs(gameData)),
        period: getLiveEventPeriod(gameData),
        timestamp: scoreUpdatedAt,
        playerName,
        playerNumber,
        teamSide,
        undoData: {
          type: 'stat',
          playerId: stat.playerId,
          statKey: stat.statKey,
          value: -value,
          isOpponent: false
        }
      }, user);

      transaction.set(gameRef, {
        ...(stat.statKey === 'pts' ? { homeScore: nextHomeScore, awayScore: nextAwayScore } : {}),
        scoreUpdatedAt,
        scoreUpdatedBy: user.uid
      }, { merge: true });
      transaction.set(statsRef, {
        playerName,
        playerNumber,
        stats: { ...readLiveStats(statsData, gameData), [stat.statKey]: playerStatTotal },
        ...liveStatsMetadata(gameData)
      }, { mergeFields: ['playerName', 'playerNumber', 'stats', 'liveStatsVersion', 'liveStatsEpoch'] });
      transaction.set(doc(db, `${gamePath}/liveEvents/${liveEventId}`), liveEvent);
      transaction.set(doc(db, `${gamePath}/events/${trackerEventId}`), trackerEvent);

      return {
        homeScore: nextHomeScore,
        awayScore: nextAwayScore,
        playerId: stat.playerId,
        statKey: stat.statKey,
        playerStatTotal,
        trackerEventId,
        liveEventId,
        liveEvent
      };
    }), 'Undo player game stat');
    invalidateParentScheduleCaches(user, { teamId, id: gameId });
    return result;
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST player stat undo.', 'player-stat-undo', error, { fallback: 'rest', teamId, gameId, playerId: stat.playerId });
    const encodedGamePath = `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(gameId)}`;
    const [gameSnapshot, statsSnapshot] = await Promise.all([
      nativeGetDocumentSnapshot(encodedGamePath),
      nativeGetDocumentSnapshot(`${encodedGamePath}/aggregatedStats/${encodeURIComponent(stat.playerId)}`)
    ]);
    const gameDoc = (gameSnapshot.document || {}) as Record<string, unknown>;
    const statsDoc = (statsSnapshot.document || {}) as Record<string, unknown>;
    const configWrites = await nativeQuickStatConfigWrites(teamId, gameDoc, stat.statKey);
    if (!liveStatsMatchEpoch(statsDoc, gameDoc)) throw new Error('Player totals were reset; this undo is no longer valid.');
    const originalEventSnapshot = await nativeGetDocumentSnapshot(`${encodedGamePath}/liveEvents/${encodeURIComponent(stat.liveEventId)}`);
    if (!originalEventSnapshot.exists || !liveStatsMatchEpoch((originalEventSnapshot.document || {}) as Record<string, unknown>, gameDoc)) {
      throw new Error('The original stat belongs to an earlier tracking session; this undo is no longer valid.');
    }
    const value = Number(stat.value) || 0;
    const nextHomeScore = normalizeGameScoreValue(gameDoc?.homeScore) - (stat.statKey === 'pts' && teamSide === 'home' ? value : 0);
    const nextAwayScore = normalizeGameScoreValue(gameDoc?.awayScore) - (stat.statKey === 'pts' && teamSide === 'away' ? value : 0);
    const existingStats = readLiveStats(statsDoc, gameDoc);
    const playerStatTotal = Math.max(0, normalizeGameScoreValue(existingStats[stat.statKey]) - value);
    existingStats[stat.statKey] = playerStatTotal;
    const scoreUpdatedAt = new Date();
    const liveEventId = createAppLiveEventId();
    const trackerEventId = createAppLiveEventId();
    const liveEvent = buildPlayerGameStatLiveEvent({
      playerId: stat.playerId,
      playerName,
      playerNumber,
      statKey: stat.statKey,
      value: -value,
      homeScore: nextHomeScore,
      awayScore: nextAwayScore,
      user,
      game: gameDoc,
      eventId: liveEventId,
      description: buildUndoPlayerGameStatDescription(playerName, playerNumber, stat.statKey, value)
    });
    const trackerEvent = buildTrackerEventDocument({
      text: buildPlayerGameStatTrackerText(playerName, playerNumber, stat.statKey, -value),
      clock: formatTrackerClock(getLiveEventClockMs(gameDoc)),
      period: getLiveEventPeriod(gameDoc),
      timestamp: scoreUpdatedAt,
      playerName,
      playerNumber,
      teamSide,
      undoData: {
        type: 'stat',
        playerId: stat.playerId,
        statKey: stat.statKey,
        value: -value,
        isOpponent: false
      }
    }, user);

    const gamePatch = {
      ...(stat.statKey === 'pts' ? { homeScore: nextHomeScore, awayScore: nextAwayScore } : {}),
      scoreUpdatedAt, scoreUpdatedBy: user.uid
    };
    const statsPatch = { playerName, playerNumber, stats: existingStats, ...liveStatsMetadata(gameDoc) };
    await nativeCommitWrites([
      ...configWrites,
      ...(originalEventSnapshot.exists ? [{
        verify: getFirestoreDocumentName(`${gamePath}/liveEvents/${stat.liveEventId}`),
        currentDocument: { updateTime: originalEventSnapshot.updateTime }
      }] : []),
      { update: { name: getFirestoreDocumentName(gamePath), fields: buildFirestoreFields(gamePatch) },
        updateMask: { fieldPaths: Object.keys(gamePatch) },
        currentDocument: gameSnapshot.exists ? { updateTime: gameSnapshot.updateTime } : { exists: false } },
      { update: { name: getFirestoreDocumentName(statsPath), fields: buildFirestoreFields(statsPatch) },
        updateMask: { fieldPaths: Object.keys(statsPatch) },
        currentDocument: statsSnapshot.exists ? { updateTime: statsSnapshot.updateTime } : { exists: false } },
      { update: { name: getFirestoreDocumentName(`${gamePath}/liveEvents/${liveEventId}`),
        fields: buildFirestoreFields({ ...liveEvent, eventId: liveEventId, createdAt: scoreUpdatedAt }) },
        currentDocument: { exists: false } },
      { update: { name: getFirestoreDocumentName(`${gamePath}/events/${trackerEventId}`),
        fields: buildFirestoreFields({ ...trackerEvent, eventId: trackerEventId, timestamp: scoreUpdatedAt.getTime() }) },
        currentDocument: { exists: false } }
    ]);

    invalidateParentScheduleCaches(user, { teamId, id: gameId });
    return {
      homeScore: nextHomeScore,
      awayScore: nextAwayScore,
      playerId: stat.playerId,
      statKey: stat.statKey,
      playerStatTotal,
      trackerEventId,
      liveEventId,
      liveEvent: {
        ...liveEvent,
        eventId: liveEventId,
        createdAt: scoreUpdatedAt
      }
    };
  }
}

export async function recordPlayerScoringStat(teamId: string, gameId: string, playerId: string, stat: PlayerScoringStatInput, user: AuthUser): Promise<PlayerScoringStatResult> {
  if (!teamId || !gameId) {
    throw new Error('A scheduled game is required before recording player scoring.');
  }
  if (!playerId) {
    throw new Error('Select a player before recording player scoring.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before recording player scoring.');
  }
  if (stat?.statKey !== 'pts' || stat?.value !== 2) {
    throw new Error('Only the +2 player scoring action is supported here.');
  }

  const result = await recordPlayerGameStat(teamId, gameId, playerId, stat, user);
  return {
    homeScore: result.homeScore,
    awayScore: result.awayScore,
    playerId: result.playerId,
    playerName: result.playerName,
    playerNumber: result.playerNumber,
    statKey: 'pts',
    value: 2,
    playerPoints: result.playerStatTotal,
    liveEvent: result.liveEvent,
    committedLifecycle: result.committedLifecycle
  };
}

function assertStaffRsvpReminderEvent(event: ParentScheduleEvent, user: AuthUser | null) {
  if (!user?.uid) throw new Error('Sign in before sending RSVP reminders.');
  if (!event.isTeamRsvpReminderManager) throw new Error('Only team owners and admins can send RSVP reminders.');
  if (!event.isDbGame) throw new Error('RSVP reminders are available only for schedule events.');
  if (event.isCancelled) throw new Error('RSVP reminders are unavailable for cancelled events.');
}

export async function loadStaffRsvpReminderPreview(event: ParentScheduleEvent, user: AuthUser | null): Promise<StaffRsvpReminderPreview> {
  assertStaffRsvpReminderEvent(event, user);
  return (await loadStaffRsvpEventData(event)).reminderPreview;
}

function getStaffRsvpEventDataCacheKey(event: ParentScheduleEvent) {
  return `${compactString(event.teamId)}:${compactString(event.id)}`;
}

export function createStaffRsvpAvailabilityLoader(scopeKey = '') {
  const eventDataByEventKey = new Map<string, Promise<StaffRsvpEventData>>();
  const normalizedScopeKey = compactString(scopeKey);

  const getEventKey = (event: ParentScheduleEvent) => (
    normalizedScopeKey
      ? `${normalizedScopeKey}:${getStaffRsvpEventDataCacheKey(event)}`
      : getStaffRsvpEventDataCacheKey(event)
  );

  const getEventData = (event: ParentScheduleEvent) => {
    const eventKey = getEventKey(event);
    const existing = eventDataByEventKey.get(eventKey);
    if (existing) return existing;
    const nextLoad = loadStaffRsvpEventData(event).catch((error) => {
      eventDataByEventKey.delete(eventKey);
      throw error;
    });
    eventDataByEventKey.set(eventKey, nextLoad);
    return nextLoad;
  };

  return {
    async loadBreakdown(event: ParentScheduleEvent, user: AuthUser | null): Promise<StaffScheduleRsvpBreakdown> {
      assertStaffRsvpManagementEvent(event, user);
      return (await getEventData(event)).breakdown;
    },
    async loadReminderPreview(event: ParentScheduleEvent, user: AuthUser | null): Promise<StaffRsvpReminderPreview> {
      assertStaffRsvpReminderEvent(event, user);
      return (await getEventData(event)).reminderPreview;
    },
    invalidateEvent(event: ParentScheduleEvent) {
      eventDataByEventKey.delete(getEventKey(event));
    }
  };
}

export function createStaffRsvpReminderPreviewLoader() {
  const playersByTeamId = new Map<string, Promise<any[]>>();
  const previewByEventKey = new Map<string, Promise<StaffRsvpReminderPreview>>();

  const getPlayersForTeam = (teamId: string) => {
    const normalizedTeamId = compactString(teamId);
    if (!normalizedTeamId) return Promise.resolve([]);
    const existing = playersByTeamId.get(normalizedTeamId);
    if (existing) return existing;
    const nextLoad = loadPlayers(normalizedTeamId).catch((error) => {
      playersByTeamId.delete(normalizedTeamId);
      throw error;
    });
    playersByTeamId.set(normalizedTeamId, nextLoad);
    return nextLoad;
  };

  return {
    async loadPreview(event: ParentScheduleEvent, user: AuthUser | null): Promise<StaffRsvpReminderPreview> {
      assertStaffRsvpReminderEvent(event, user);
      const previewKey = `${compactString(event.teamId)}:${compactString(event.id)}`;
      const existing = previewByEventKey.get(previewKey);
      if (existing) return existing;
      const nextLoad = Promise.all([
        getPlayersForTeam(event.teamId),
        loadRsvps(event.teamId, event.id)
      ])
        .then(([players, rsvps]) => buildStaffRsvpReminderPreview(players, rsvps))
        .catch((error) => {
          previewByEventKey.delete(previewKey);
          throw error;
        });
      previewByEventKey.set(previewKey, nextLoad);
      return nextLoad;
    }
  };
}

async function sendPublicRsvpReminderEmailsNativeSafe(event: ParentScheduleEvent) {
  if (!isNativeRuntime()) {
    return sendPublicRsvpReminderEmails({
      auth: firebaseAuth,
      teamId: event.teamId,
      gameId: event.id,
      eventType: event.type,
      eventTitle: getScheduleTitle(event),
      eventDate: event.date
    });
  }

  const token = await getNativeAuthIdToken(true);
  if (!token) throw new Error('Native auth token is unavailable.');
  const requestUrl = `https://us-central1-${getProjectId()}.cloudfunctions.net/sendPublicRsvpEmails`;
  const response = await withTimeout(fetch(requestUrl, {
    method: 'POST',
    headers: await getPrimaryAppCheckHeaders({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    }, requestUrl),
    body: JSON.stringify({
      teamId: event.teamId,
      gameId: event.id,
      eventType: event.type,
      eventTitle: getScheduleTitle(event),
      eventDate: event.date instanceof Date ? event.date.toISOString() : event.date || null
    })
  }), 'RSVP email reminders');
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || 'Unable to send RSVP email reminders.');
  }
  return payload;
}

function normalizeStaffRsvpReminderPushMetrics(source: Record<string, any> | null | undefined) {
  const normalizeCount = (value: unknown) => Math.max(0, Number.parseInt(String(value || 0), 10) || 0);
  return {
    rsvpPushSuccessCount: normalizeCount(source?.rsvpPushSuccessCount),
    rsvpPushFailureCount: normalizeCount(source?.rsvpPushFailureCount),
    rsvpPushTargetCount: normalizeCount(source?.rsvpPushTargetCount),
    rsvpPushError: compactString(source?.rsvpPushError) || null
  };
}

async function updateRsvpReminderMetadata(
  event: ParentScheduleEvent,
  user: AuthUser,
  missingCount: number,
  emailCount: number,
  pushMetrics = normalizeStaffRsvpReminderPushMetrics(null)
) {
  const sentAt = new Date().toISOString();
  const metadata = buildStaffRsvpReminderMetadata(user.uid, missingCount, emailCount, sentAt, pushMetrics);
  const { persistedEventId, occurrenceKey } = getStaffRsvpReminderMetadataTarget(event.id);

  if (isNativeRuntime()) {
    const existing = await nativeGetDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(persistedEventId)}`).catch(() => null);
    const existingNotifications = (existing?.scheduleNotifications && typeof existing.scheduleNotifications === 'object' && !Array.isArray(existing.scheduleNotifications)
      ? existing.scheduleNotifications
      : {}) as Record<string, any>;
    await nativePatchDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(persistedEventId)}`, {
      scheduleNotifications: {
        ...existingNotifications,
        ...metadata,
        rsvpReminderOccurrences: occurrenceKey
          ? {
              ...(existingNotifications.rsvpReminderOccurrences || {}),
              [occurrenceKey]: metadata
            }
          : existingNotifications.rsvpReminderOccurrences || null
      }
    });
    return;
  }

  const updates: Record<string, unknown> = {
    'scheduleNotifications.sent': true,
    'scheduleNotifications.sentAt': sentAt,
    'scheduleNotifications.lastAction': 'rsvp_reminder',
    'scheduleNotifications.lastSentAt': sentAt,
    'scheduleNotifications.lastSentBy': user.uid || null,
    'scheduleNotifications.lastRsvpReminderCount': missingCount,
    'scheduleNotifications.lastRsvpEmailCount': emailCount,
    'scheduleNotifications.lastRsvpPushSuccessCount': metadata.lastRsvpPushSuccessCount,
    'scheduleNotifications.lastRsvpPushFailureCount': metadata.lastRsvpPushFailureCount,
    'scheduleNotifications.lastRsvpPushTargetCount': metadata.lastRsvpPushTargetCount,
    'scheduleNotifications.lastRsvpPushError': metadata.lastRsvpPushError
  };
  if (occurrenceKey) {
    updates[`scheduleNotifications.rsvpReminderOccurrences.${occurrenceKey}`] = metadata;
  }

  await updateGame(event.teamId, persistedEventId, updates);
}

export async function sendStaffRsvpReminder(event: ParentScheduleEvent, user: AuthUser, profile: Record<string, any> = {}): Promise<StaffRsvpReminderSendResult> {
  assertStaffRsvpReminderEvent(event, user);
  const preview = await loadStaffRsvpReminderPreview(event, user);
  if (preview.missingPlayerCount <= 0) {
    throw new Error('Everyone has responded. No RSVP reminder was sent.');
  }

  const emailResult = await sendPublicRsvpReminderEmailsNativeSafe(event);
  const { sendTeamChatMessage } = await import('./chatService');
  await sendTeamChatMessage({
    teamId: event.teamId,
    user,
    profile,
    text: buildStaffRsvpReminderMessage({
      eventType: event.type,
      title: getScheduleTitle(event),
      dateLabel: `${event.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} at ${event.date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
      missingCount: preview.missingPlayerCount
    }),
    files: [],
    selectedConversationId: 'team',
    selectedRecipientTarget: 'full_team',
    selectedRecipientIds: []
  });
  const emailSentCount = resolveStaffRsvpReminderEmailSentCount(emailResult?.sentCount, preview.eligibleEmailCount);
  const rsvpPushMetrics = normalizeStaffRsvpReminderPushMetrics(emailResult);
  await updateRsvpReminderMetadata(event, user, preview.missingPlayerCount, emailSentCount, rsvpPushMetrics);
  return {
    ...preview,
    emailSentCount,
    ...rsvpPushMetrics
  };
}

export async function cancelScheduledGameForApp(event: ParentScheduleEvent, user: AuthUser): Promise<CancelScheduledGameResult> {
  if (!event?.teamId || !event?.id || !event.isDbGame || event.type !== 'game') {
    throw new Error('A scheduled game is required before cancelling.');
  }
  if (event.isCancelled) {
    throw new Error('This game is already cancelled.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before cancelling the game.');
  }
  const isDiamondGame = compactString(event.trackingEngine) === 'diamond-v2';
  if (isDiamondGame && !event.isTeamAdmin) {
    throw new Error('Team owner or admin access is required to cancel a Diamond game.');
  }
  if (!isDiamondGame && !event.canUpdateScore) {
    throw new Error('Coach or admin access is required to cancel this game.');
  }

  if (isDiamondGame) {
    const { cancelDiamondGame } = await import('./diamondScorebookService');
    await cancelDiamondGame({
      teamId: event.teamId,
      gameId: event.id,
      reason: 'Cancelled from schedule management.'
    });
  } else {
    const payload: Record<string, unknown> = {
      status: 'cancelled',
      liveStatus: 'cancelled',
      cancelledAt: new Date(),
      cancelledBy: user.uid
    };
    try {
      await withTimeout(Promise.resolve(updateGame(event.teamId, event.id, payload)), 'Game cancellation');
    } catch (error) {
      if (!isNativeRuntime()) throw error;
      logScheduleWarning('Falling back to REST game cancellation.', 'game-cancel', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id });
      const sourceGame = await nativeGetDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(event.id)}`);
      if (!sourceGame) {
        throw new Error('Scheduled game not found.');
      }
      const counterpartTeamId = compactString(sourceGame.sharedScheduleOpponentTeamId);
      const counterpartGameId = compactString(sourceGame.sharedScheduleOpponentGameId);
      const isSharedGame = Boolean(sourceGame.sharedScheduleId);
      await nativePatchDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(event.id)}`, payload);
      if (isSharedGame && counterpartTeamId && counterpartGameId) {
        try {
          const counterpartPath = `teams/${encodeURIComponent(counterpartTeamId)}/games/${encodeURIComponent(counterpartGameId)}`;
          const counterpartGame = await nativeGetDocument(counterpartPath);
          if (!counterpartGame) throw new Error('Shared scheduled game counterpart not found.');
          await nativePatchDocument(counterpartPath, payload);
        } catch (counterpartError) {
          logScheduleWarning('Unable to synchronize shared game cancellation.', 'game-cancel-counterpart', counterpartError, {
            fallback: 'rest',
            teamId: event.teamId,
            gameId: event.id,
            counterpartTeamId,
            counterpartGameId
          });
        }
      }
    }
  }

  const notificationFailures: string[] = [];
  const senderName = user.displayName || user.email;
  const senderEmail = user.email;
  const counterpartTeamId = isDiamondGame ? null : compactString(event.sharedScheduleOpponentTeamId) || null;

  try {
    await postChatMessage(event.teamId, {
      text: buildCancelScheduledGameChatMessage(event),
      senderId: user.uid,
      senderName,
      senderEmail
    });
  } catch (error: any) {
    notificationFailures.push(error?.message || 'Team chat notification failed.');
  }

  if (counterpartTeamId && counterpartTeamId !== event.teamId) {
    try {
      await postSharedGameCancellationNotification({
        teamId: event.teamId,
        gameId: event.id,
        counterpartTeamId,
        text: buildCancelScheduledGameChatMessage(event, event.counterpartTitle),
        senderName,
        senderEmail
      });
    } catch (error: any) {
      notificationFailures.push(error?.message || 'Counterpart team chat notification failed.');
    }
  }

  const notificationError = notificationFailures.length > 0 ? notificationFailures.join('; ') : null;

  invalidateParentScheduleCaches(user);
  return {
    cancelled: true,
    notificationError
  };
}

export async function cancelPracticeOccurrenceForApp(event: ParentScheduleEvent, user: AuthUser | null): Promise<CancelPracticeOccurrenceResult> {
  if (!event?.teamId || !event?.id || !event.isDbGame || event.type !== 'practice') {
    throw new Error('A recurring practice occurrence is required before cancelling.');
  }
  if (event.isCancelled) {
    throw new Error('This practice occurrence is already cancelled.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before cancelling this practice occurrence.');
  }
  if (!event.isTeamAdmin) {
    throw new Error('Team owner or admin access is required to cancel this practice occurrence.');
  }

  const occurrence = parseRecurringPracticeOccurrenceId(event.id);
  if (!occurrence) {
    throw new Error('Only recurring practice occurrences can be cancelled here.');
  }

  try {
    await withTimeout(Promise.resolve(cancelOccurrence(event.teamId, occurrence.masterId, occurrence.instanceDate)), 'Practice occurrence cancellation');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST practice occurrence cancellation.', 'practice-occurrence-cancel', error, { fallback: 'rest', teamId: event.teamId, eventId: event.id });
    const path = `teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(occurrence.masterId)}`;
    const existing = await nativeGetDocument(path);
    const nextExDates = uniqueNonEmptyStrings([...(Array.isArray(existing?.exDates) ? existing.exDates : []), occurrence.instanceDate]);
    await nativePatchDocument(path, {
      exDates: nextExDates,
      updatedAt: new Date(),
      updatedBy: user.uid
    });
  }

  invalidateParentScheduleCaches(user);
  return {
    cancelled: true,
    masterId: occurrence.masterId,
    instanceDate: occurrence.instanceDate
  };
}

function requireEventDeleteAccess(event: ParentScheduleEvent, user: AuthUser) {
  if (!user?.uid) throw new Error('Sign in before deleting a scheduled event.');
  if (!event?.isTeamAdmin) throw new Error('Team owner or admin access is required to delete this event.');
  const kind = getScheduledEventDeleteKind(event, user);
  if (!kind) throw new Error('This scheduled event cannot be deleted.');
  return kind;
}

function deleteEventDocumentPath(teamId: string, eventId: string) {
  return `teams/${encodeURIComponent(teamId)}/games/${encodeURIComponent(eventId)}`;
}

async function readPracticeDeleteTarget(teamId: string, id: string, isSeries: boolean) {
  const record = isNativeRuntime()
    ? await nativeGetDocument(deleteEventDocumentPath(teamId, id))
    : await getGame(teamId, id);
  if (!record || record.type !== 'practice' || (record.isSeriesMaster === true) !== isSeries
    || (isSeries && !record.recurrence) || record.sourceMetadata
    || record.source === 'calendar' || record.source === 'registration') {
    throw new Error(isSeries ? 'Practice series master not found.' : 'Only a one-off scheduled practice can be deleted here.');
  }
}

export async function deleteScheduledGameForApp(event: ParentScheduleEvent, user: AuthUser): Promise<DeleteScheduledEventResult> {
  if (requireEventDeleteAccess(event, user) !== 'game') throw new Error('A scheduled game is required.');
  const { teamId, id } = event;
  let counterpart: { teamId: string; id: string } | null = null;
  if (isNativeRuntime()) {
    // Pick one write transport. Retrying a timed-out SDK delete over REST can
    // replay a write whose outcome is unknown, or replay a permission denial.
    const sourcePath = deleteEventDocumentPath(teamId, id);
    const source = await nativeGetDocument(sourcePath);
    if (!source) throw new Error('Scheduled game not found.');
    await nativeDeleteDocument(sourcePath);
    const { sharedScheduleId, sharedScheduleOpponentTeamId, sharedScheduleOpponentGameId } = source;
    if (isScheduleDocumentId(sharedScheduleId)
      && isScheduleDocumentId(sharedScheduleOpponentTeamId) && isTeamScheduleGameId(sharedScheduleOpponentGameId)
      && sharedScheduleOpponentTeamId !== teamId) {
      counterpart = { teamId: sharedScheduleOpponentTeamId, id: sharedScheduleOpponentGameId };
      try {
        await nativeDeleteDocumentIfExists(deleteEventDocumentPath(counterpart.teamId, counterpart.id));
      } catch (error) {
        logScheduleWarning('Unable to remove the linked game after deleting the source.', 'game-delete-counterpart', error);
      }
    }
  } else {
    await deleteGame(teamId, id);
    if (event.sharedScheduleOpponentTeamId && event.sharedScheduleOpponentGameId) {
      counterpart = { teamId: event.sharedScheduleOpponentTeamId, id: event.sharedScheduleOpponentGameId };
    }
  }
  if (counterpart) invalidateParentScheduleCaches(user, counterpart);
  invalidateParentScheduleCaches(user, event);
  return { deleted: true, scope: 'game' };
}

export async function deleteScheduledPracticeForApp(event: ParentScheduleEvent, user: AuthUser): Promise<DeleteScheduledEventResult> {
  if (requireEventDeleteAccess(event, user) !== 'practice') {
    throw new Error('A recurring practice occurrence cannot be deleted as a one-off practice.');
  }
  await readPracticeDeleteTarget(event.teamId, event.id, false);
  if (isNativeRuntime()) await nativeDeleteDocument(deleteEventDocumentPath(event.teamId, event.id));
  else await deleteEvent(event.teamId, event.id);
  invalidateParentScheduleCaches(user, event);
  return { deleted: true, scope: 'practice' };
}

export async function deleteScheduledPracticeSeriesForApp(event: ParentScheduleEvent, user: AuthUser): Promise<DeleteScheduledEventResult> {
  if (requireEventDeleteAccess(event, user) !== 'series') throw new Error('A recurring practice occurrence is required.');
  const { masterId } = parseRecurringPracticeOccurrenceId(event.id)!;
  await readPracticeDeleteTarget(event.teamId, masterId, true);
  if (isNativeRuntime()) await nativeDeleteDocument(deleteEventDocumentPath(event.teamId, masterId));
  else await deleteSeries(event.teamId, masterId);
  invalidateParentScheduleCaches(user, event);
  return { deleted: true, scope: 'practice-series' };
}

export async function removeScheduledPracticeDateForApp(event: ParentScheduleEvent, user: AuthUser): Promise<DeleteScheduledEventResult> {
  if (requireEventDeleteAccess(event, user) !== 'series' || event.isCancelled) {
    throw new Error('An active recurring practice occurrence is required.');
  }
  const { masterId, instanceDate } = parseRecurringPracticeOccurrenceId(event.id)!;
  await readPracticeDeleteTarget(event.teamId, masterId, true);
  if (isNativeRuntime()) {
    // Use the same atomic array union as the legacy adapter so another date
    // excluded concurrently is not lost.
    await nativeCommitWrites([{
      transform: {
        document: getFirestoreDocumentName(`teams/${event.teamId}/games/${masterId}`),
        fieldTransforms: [{ fieldPath: 'exDates', appendMissingElements: { values: [{ stringValue: instanceDate }] } }]
      },
      currentDocument: { exists: true }
    }]);
  } else {
    await cancelOccurrence(event.teamId, masterId, instanceDate);
  }
  invalidateParentScheduleCaches(user, event);
  return { deleted: true, scope: 'practice-occurrence' };
}

async function nativeClaimAssignment(event: ParentScheduleEvent, user: AuthUser, role: string, name: string) {
  const path = `teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(event.id)}/assignmentClaims/${encodeURIComponent(role)}`;
  const existing = await nativeGetDocument(path);
  if (existing) {
    throw new Error('This slot has already been claimed.');
  }
  await nativePatchDocument(path, {
    claimedByUserId: user.uid,
    claimedByName: name.slice(0, 100),
    claimedAt: new Date()
  });
}

async function nativeReleaseAssignment(event: ParentScheduleEvent, role: string) {
  const path = `teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(event.id)}/assignmentClaims/${encodeURIComponent(role)}`;
  const existing = await nativeGetDocument(path);
  if (!existing) return;
  await nativeDeleteDocument(path);
}

// Look-behind buffer for the officials game query so same-day / in-progress games stay
// in range while still bounding the read (avoids scanning a team's full game history).
const officialAssignmentsLookBehindMs = 24 * 60 * 60 * 1000;
const officialGameActiveFallbackMs = 3 * 60 * 60 * 1000;

function isCurrentOrUpcomingOfficialGame(game: any, now = new Date()) {
  const startDate = normalizeScheduleDate(game?.date);
  if (!startDate) return false;
  const statuses = [game?.status, game?.liveStatus]
    .map((value) => compactString(value).toLowerCase())
    .filter(Boolean);
  if (statuses.some((value) => ['cancelled', 'canceled', 'deleted', 'completed', 'complete', 'final', 'finished', 'ended'].includes(value))) {
    return false;
  }
  const explicitEndValue = [game?.endDate, game?.endsAt, game?.end, game?.dtend]
    .find((value) => value !== null && value !== undefined && value !== '');
  const explicitEnd = explicitEndValue === undefined ? null : normalizeScheduleDate(explicitEndValue);
  if (explicitEnd) return explicitEnd.getTime() >= now.getTime();

  const durationMinutes = Number(game?.durationMinutes || game?.duration || 0);
  const activeWindowMs = Number.isFinite(durationMinutes) && durationMinutes > 0
    ? durationMinutes * 60 * 1000
    : officialGameActiveFallbackMs;
  return startDate.getTime() + activeWindowMs >= now.getTime();
}

function isEligibleOpenOfficiatingSlotParticipant(
  team: any = {},
  userProfile: Record<string, any> = {},
  user: AuthUser,
  requestedTeamId = compactString(team?.id)
) {
  const uid = compactString(user?.uid);
  const email = normalizeOfficialLinkEmail(user?.email || '');
  if (!uid) return false;
  if (team?.ownerId === uid) return true;
  if (email && Array.isArray(team?.adminEmails) && team.adminEmails.map((value: unknown) => normalizeOfficialLinkEmail(value)).includes(email)) return true;
  if (userProfile?.isAdmin === true) return true;
  if (requestedTeamId && Array.isArray(userProfile?.parentTeamIds) && userProfile.parentTeamIds.includes(requestedTeamId)) return true;
  return false;
}

type OfficialLinkedTeamDiscoveryResult = {
  teamIds: string[];
  isPartial: false;
  assignments: OfficialAssignmentItem[];
  assignmentsComplete: boolean;
};

function normalizeSharedGameDocumentPath(value: unknown) {
  const path = compactString(value);
  if (!path || path.length > 6144) return '';
  const parts = path.split('/');
  return parts.length === 4 && ['organizations', 'tournaments'].includes(parts[0]) && parts[2] === 'sharedGames' &&
    parts.every((part) => part && part !== '.' && part !== '..' && part.length <= 1500)
    ? path
    : '';
}

function normalizeOfficialLinkedTeamIdsResponse(source: any, options: { requireAssignments?: boolean } = {}): OfficialLinkedTeamDiscoveryResult {
  if (!source || source.isPartial !== false || !Array.isArray(source.teamIds)) {
    throw new Error('Official team discovery returned an incomplete response.');
  }
  const teamIds = source.teamIds.map(compactString);
  if (teamIds.some((teamId: string) => !teamId || teamId.length > 128 || teamId.includes('/'))) {
    throw new Error('Official team discovery returned an invalid response.');
  }
  const normalizedTeamIds = [...new Set<string>(teamIds)].sort();
  const assignmentsComplete = source.assignmentsComplete === true;
  if (options.requireAssignments && (!assignmentsComplete || !Array.isArray(source.assignments))) {
    throw new Error('Official assignment discovery returned an incomplete response.');
  }
  const assignments = assignmentsComplete && Array.isArray(source.assignments)
    ? source.assignments.map((item: any) => {
      const kind = compactString(item?.kind);
      const teamId = compactString(item?.teamId);
      const gameId = compactString(item?.gameId);
      const sharedGamePath = normalizeSharedGameDocumentPath(item?.sharedGamePath);
      const slotId = compactString(item?.slotId);
      const date = normalizeScheduleDate(item?.date);
      if (!['assigned', 'open'].includes(kind) ||
        !teamId || !normalizedTeamIds.includes(teamId) || teamId.length > 128 || teamId.includes('/') ||
        !gameId || gameId.length > 128 || gameId.includes('/') ||
        (gameId.startsWith('sharedh_') && !sharedGamePath) ||
        (item?.sharedGamePath && !sharedGamePath) ||
        (sharedGamePath && !gameId.startsWith('shared_') && !gameId.startsWith('sharedh_') && !gameId.startsWith('shared::')) ||
        !slotId || slotId.length > 128 || slotId.includes('/') ||
        !date) {
        throw new Error('Official assignment discovery returned an invalid response.');
      }
      return {
        kind: kind as 'assigned' | 'open',
        teamId,
        teamName: compactString(item.teamName) || 'Team',
        gameId,
        ...(sharedGamePath ? { sharedGamePath } : {}),
        slotId,
        position: compactString(item.position) || 'Official',
        status: kind === 'open' ? 'open' : (compactString(item.status) || 'pending'),
        opponent: compactString(item.opponent) || 'TBD',
        location: compactString(item.location) || 'Location TBD',
        date,
        canClaim: kind === 'open' && item.canClaim === true,
        scheduleReviewRequired: kind === 'assigned' && item.scheduleReviewRequired === true
      } satisfies OfficialAssignmentItem;
    })
    : [];
  return {
    teamIds: normalizedTeamIds,
    isPartial: false,
    assignments,
    assignmentsComplete
  };
}

async function loadOfficialLinkedTeamIdsFromNativeCallable(options: { includeAssignments?: boolean; requestedTeamId?: string } = {}) {
  const requestUrl = `https://us-central1-${getProjectId()}.cloudfunctions.net/listOfficialLinkedTeamIds`;
  const response = await withTimeout(CapacitorHttp.post({
    url: requestUrl,
    headers: await getNativeHeaders(requestUrl) as Record<string, string>,
    data: {
      data: {
        includeAssignments: options.includeAssignments === true,
        ...(compactString(options.requestedTeamId) ? { requestedTeamId: compactString(options.requestedTeamId) } : {})
      }
    },
    connectTimeout: officialTeamDiscoveryTimeoutMs,
    readTimeout: officialTeamDiscoveryTimeoutMs
  }), 'Official team discovery', officialTeamDiscoveryTimeoutMs);
  const payload = response.data && typeof response.data === 'object' ? response.data : {};
  const result = payload?.result || payload?.data;
  if (response.status < 200 || response.status >= 300) {
    throw new Error(payload?.error?.message || 'Official team access could not be verified.');
  }
  return normalizeOfficialLinkedTeamIdsResponse(result, {
    requireAssignments: options.includeAssignments === true
  });
}

async function loadOfficialLinkedTeamIds(options: { includeAssignments?: boolean; requestedTeamId?: string } = {}): Promise<OfficialLinkedTeamDiscoveryResult> {
  if (isNativeRuntime()) {
    return loadOfficialLinkedTeamIdsFromNativeCallable(options);
  }
  if (options.includeAssignments) {
    try {
      return await loadOfficialLinkedTeamIdsFromNativeCallable(options);
    } catch (error) {
      logScheduleWarning(
        'Falling back to browser official assignment reads.',
        'official-assignment-callable-fallback',
        error,
        { fallback: 'browser-sdk' }
      );
    }
  }
  return normalizeOfficialLinkedTeamIdsResponse(await getOfficialLinkedTeamIds());
}

async function loadOfficialTeamGames(teamId: string, startDate: Date) {
  return readWithNativeFallback(
    `official games ${teamId}`,
    () => Promise.resolve(getGames(teamId, { startDate })),
    async () => {
      const payload = await nativeFirestoreRequest(`/teams/${encodeURIComponent(teamId)}:runQuery`, {
        method: 'POST',
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'games' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'date' },
                op: 'GREATER_THAN_OR_EQUAL',
                value: encodeFirestoreValue(startDate)
              }
            },
            orderBy: [{ field: { fieldPath: 'date' }, direction: 'ASCENDING' }]
          }
        })
      });
      return (Array.isArray(payload) ? payload : [])
        .map((entry) => mapFirestoreDocument(entry?.document as NativeFirestoreDocument))
        .filter(Boolean) as FirestoreDocument[];
    }
  );
}

export async function loadOfficialAssignmentsAccess(_user: AuthUser): Promise<OfficialAssignmentsAccess> {
  const result = await loadOfficialLinkedTeamIds();
  const teamIds = result.teamIds;
  return {
    hasAccess: teamIds.length > 0,
    teamIds,
    teamCount: teamIds.length,
    isPartial: result.isPartial
  };
}

export async function loadOfficialAssignments(user: AuthUser, options: { teamId?: string } = {}): Promise<OfficialAssignmentsResult> {
  const requestedTeamId = compactString(options.teamId);
  const nativeRuntime = isNativeRuntime();
  const userProfile = await loadProfileDocument(user.uid).catch(() => ({}));
  let linkedAssignments: OfficialAssignmentItem[] = [];
  let linkedAssignmentsComplete = false;
  let linkedTeamIds: string[] = [];
  let linkedTeamIdsPartial = false;
  let discoveryError: unknown = null;
  try {
    const linkedTeamResult = await loadOfficialLinkedTeamIds({
      includeAssignments: true,
      ...(requestedTeamId ? { requestedTeamId } : {})
    });
    linkedTeamIds = linkedTeamResult.teamIds;
    linkedTeamIdsPartial = linkedTeamResult.isPartial;
    linkedAssignments = linkedTeamResult.assignments;
    linkedAssignmentsComplete = linkedTeamResult.assignmentsComplete;
  } catch (error) {
    if (nativeRuntime || !requestedTeamId) throw error;
    discoveryError = error;
  }
  const linkedRequestedTeamIds = requestedTeamId ? linkedTeamIds.filter((teamId) => teamId === requestedTeamId) : linkedTeamIds;
  if (linkedAssignmentsComplete) {
    const projectedTeamIds = requestedTeamId ? linkedRequestedTeamIds : linkedTeamIds;
    const projectedAssignments = linkedAssignments
      .filter((item) => projectedTeamIds.includes(item.teamId))
      .sort((left, right) => left.date.getTime() - right.date.getTime());
    return {
      hasAccess: projectedTeamIds.length > 0,
      teamIds: projectedTeamIds,
      teamCount: projectedTeamIds.length,
      isPartial: false,
      assignments: projectedAssignments
    };
  }
  const teamIds = linkedRequestedTeamIds.length
    ? linkedRequestedTeamIds
    : (requestedTeamId ? [requestedTeamId] : linkedTeamIds);

  if (!teamIds.length) {
    return {
      hasAccess: false,
      teamIds: [],
      teamCount: 0,
      isPartial: false,
      assignments: []
    };
  }

  const now = new Date();
  // Bound the read to a small look-behind window instead of scanning the team's entire
  // game history on every officials load. The filter below preserves games still in progress
  // using their explicit end, configured duration, or the shared three-hour fallback.
  // A live status never bypasses that bounded window.
  const officialGamesSince = new Date(now.getTime() - officialAssignmentsLookBehindMs);
  const teamResults = await Promise.all(teamIds.map(async (teamId) => {
    const [teamResult, gamesResult] = await Promise.allSettled([
      readWithNativeFallback(
        `official team ${teamId}`,
        () => Promise.resolve(getTeam(teamId, { includeInactive: true })),
        () => nativeGetDocument(`teams/${encodeURIComponent(teamId)}`)
      ),
      loadOfficialTeamGames(teamId, officialGamesSince)
    ]);
    const team = teamResult.status === 'fulfilled' ? teamResult.value : null;
    const games = gamesResult.status === 'fulfilled' ? gamesResult.value : [];
    const isPartial = teamResult.status === 'rejected' || gamesResult.status === 'rejected';
    const canClaim = isEligibleOpenOfficiatingSlotParticipant(
      team || {},
      userProfile as Record<string, any>,
      user,
      teamId
    );
    const teamName = compactString(team?.name) || 'Team';

    const assignments = (Array.isArray(games) ? games : [])
      .filter((game) => isCurrentOrUpcomingOfficialGame(game, now))
      .flatMap((game) => {
        const eventDate = normalizeScheduleDate(game?.date);
        if (!eventDate) return [] as OfficialAssignmentItem[];

        const assigned = getAssignedOfficiatingSlots(game, user).map((slot: any) => ({
          kind: 'assigned' as const,
          teamId,
          teamName,
          gameId: compactString(game?.id),
          slotId: compactString(slot?.id),
          position: compactString(slot?.position) || 'Official',
          status: compactString(slot?.status) || 'pending',
          opponent: compactString(game?.opponent) || 'TBD',
          location: compactString(game?.location) || 'Location TBD',
          date: eventDate,
          canClaim: false,
          scheduleReviewRequired: slot?.scheduleReviewRequired === true
        }));

        const open = canClaim
          ? getOpenOfficiatingSlots(game).map((slot: any) => ({
            kind: 'open' as const,
            teamId,
            teamName,
            gameId: compactString(game?.id),
            slotId: compactString(slot?.id),
            position: compactString(slot?.position) || 'Official',
            status: 'open',
            opponent: compactString(game?.opponent) || 'TBD',
            location: compactString(game?.location) || 'Location TBD',
            date: eventDate,
            canClaim: true,
            scheduleReviewRequired: false
          }))
          : [];

        return [...assigned, ...open];
      });

    return {
      teamId,
      hasAccess: linkedTeamIds.includes(teamId) || (
        requestedTeamId === teamId &&
        (canClaim || assignments.some((item) => item.kind === 'assigned'))
      ),
      isPartial,
      assignments
    };
  }));

  const accessibleTeamIds = teamResults
    .filter((result) => result.hasAccess)
    .map((result) => result.teamId);

  if (!accessibleTeamIds.length) {
    if (discoveryError) throw discoveryError;
    if (teamResults.some((result) => result.isPartial)) {
      throw new Error('Official assignment details could not be completely loaded. Try again.');
    }
    return {
      hasAccess: false,
      teamIds: [],
      teamCount: 0,
      isPartial: false,
      assignments: []
    };
  }

  return {
    hasAccess: true,
    teamIds: accessibleTeamIds,
    teamCount: accessibleTeamIds.length,
    isPartial: linkedTeamIdsPartial
      || discoveryError !== null
      || teamResults.some((result) => result.hasAccess && result.isPartial),
    assignments: teamResults
      .filter((result) => result.hasAccess)
      .flatMap((result) => result.assignments)
      .sort((left, right) => left.date.getTime() - right.date.getTime() || left.teamName.localeCompare(right.teamName) || left.position.localeCompare(right.position))
  };
}

export async function respondToOfficialAssignmentItem(item: OfficialAssignmentItem, status: 'accepted' | 'declined') {
  if (isNativeRuntime() || item.sharedGamePath) {
    await callNativeFirebaseFunction('respondToOfficiatingAssignment', {
      teamId: item.teamId,
      gameId: item.gameId,
      ...(item.sharedGamePath ? { sharedGamePath: item.sharedGamePath } : {}),
      slotId: item.slotId,
      status
    }, { errorLabel: 'Officiating response' });
    return;
  }
  await withTimeout(Promise.resolve(respondToOfficiatingAssignment(item.teamId, item.gameId, item.slotId, status)), 'Officiating response');
}

export async function claimOfficialAssignmentItem(item: OfficialAssignmentItem, user: AuthUser) {
  if (isNativeRuntime() || item.sharedGamePath) {
    await callNativeFirebaseFunction('claimOpenOfficiatingSlot', {
      teamId: item.teamId,
      gameId: item.gameId,
      ...(item.sharedGamePath ? { sharedGamePath: item.sharedGamePath } : {}),
      slotId: item.slotId
    }, { errorLabel: 'Officiating claim' });
    return;
  }
  await withTimeout(Promise.resolve(claimOpenOfficiatingSlot(item.teamId, item.gameId, item.slotId, user)), 'Officiating claim');
}

export async function loadParentScheduleAssignments(event: ParentScheduleEvent) {
  const assignments = normalizeAssignments(event.assignments);
  if (!assignments.length || !event.isDbGame || event.isCancelled) {
    return assignments;
  }
  const claims = await loadCachedAssignmentClaims(event.teamId, event.id).catch(() => ({}));
  return normalizeAssignments(mergeAssignmentsWithClaims(assignments, claims) as ScheduleAssignment[]);
}

async function persistScheduleAssignments(event: ParentScheduleEvent, assignments: ScheduleAssignment[]) {
  const persistedAssignments = normalizeAssignments(assignments)
    .map(toPersistedScheduleAssignment);
  const payload = { assignments: persistedAssignments };

  try {
    await withTimeout(Promise.resolve(updateGame(event.teamId, event.id, payload)), 'Assignment save');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST assignment updateGame.', 'assignment-update', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id });
    await nativePatchDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(event.id)}`, payload);
  }

  return persistedAssignments;
}

async function clearScheduleAssignmentClaim(event: ParentScheduleEvent, role: string, operation: string) {
  const trimmedRole = normalizeAssignmentRole(role);
  if (!trimmedRole) return;

  try {
    await withTimeout(Promise.resolve(releaseAssignmentClaim(event.teamId, event.id, trimmedRole)), 'Assignment claim cleanup');
  } catch (error) {
    if (isNativeRuntime()) {
      try {
        await nativeReleaseAssignment(event, trimmedRole);
        return;
      } catch (nativeError) {
        logScheduleWarning('Unable to clear assignment claim during native assignment management.', operation, nativeError, { teamId: event.teamId, gameId: event.id, role: trimmedRole });
        return;
      }
    }
    logScheduleWarning('Unable to clear assignment claim during assignment management.', operation, error, { teamId: event.teamId, gameId: event.id, role: trimmedRole });
  }
}

async function reloadPersistedScheduleAssignments(event: ParentScheduleEvent, assignments: ScheduleAssignment[]) {
  return loadParentScheduleAssignments({ ...event, assignments });
}

export async function createScheduleAssignment(event: ParentScheduleEvent, user: AuthUser | null, input: ScheduleAssignmentInput) {
  assertAssignmentManagementEvent(event, user);
  const currentAssignments = normalizeAssignments(event.assignments);
  const nextAssignment = normalizeScheduleAssignmentInput(input);
  const nextRole = nextAssignment.role || '';
  assertUniqueAssignmentRole(currentAssignments, nextRole);

  const persistedAssignments = await persistScheduleAssignments(event, [...currentAssignments, nextAssignment]);
  await clearScheduleAssignmentClaim(event, nextRole, 'assignment-create-claim-cleanup');
  invalidateScheduleEventAssignmentClaimsCache(event);
  return reloadPersistedScheduleAssignments(event, persistedAssignments);
}

export async function updateScheduleAssignment(event: ParentScheduleEvent, user: AuthUser | null, currentRole: string, input: ScheduleAssignmentInput) {
  assertAssignmentManagementEvent(event, user);
  const currentAssignments = normalizeAssignments(event.assignments);
  const currentKey = normalizeAssignmentRoleKey(currentRole);
  const assignmentIndex = currentAssignments.findIndex((assignment) => normalizeAssignmentRoleKey(assignment.role) === currentKey);
  if (assignmentIndex < 0) {
    throw new Error('Assignment not found.');
  }

  const previousAssignment = currentAssignments[assignmentIndex];
  const nextAssignment = normalizeScheduleAssignmentInput(input);
  const nextRole = nextAssignment.role || '';
  assertUniqueAssignmentRole(currentAssignments, nextRole, assignmentIndex);

  const nextAssignments = currentAssignments.map((assignment, index) => (
    index === assignmentIndex ? nextAssignment : assignment
  ));
  const persistedAssignments = await persistScheduleAssignments(event, nextAssignments);

  const roleChanged = normalizeAssignmentRole(previousAssignment.role || currentRole) !== normalizeAssignmentRole(nextRole);
  if (roleChanged) {
    await clearScheduleAssignmentClaim(event, previousAssignment.role || currentRole, 'assignment-update-old-claim-cleanup');
    await clearScheduleAssignmentClaim(event, nextRole, 'assignment-update-new-claim-cleanup');
  } else if (!nextAssignment.claimable || nextAssignment.value) {
    await clearScheduleAssignmentClaim(event, nextRole, 'assignment-update-claim-cleanup');
  }

  invalidateScheduleEventAssignmentClaimsCache(event);
  return reloadPersistedScheduleAssignments(event, persistedAssignments);
}

export async function removeScheduleAssignment(event: ParentScheduleEvent, user: AuthUser | null, role: string) {
  assertAssignmentManagementEvent(event, user);
  const currentAssignments = normalizeAssignments(event.assignments);
  const currentKey = normalizeAssignmentRoleKey(role);
  const nextAssignments = currentAssignments.filter((assignment) => normalizeAssignmentRoleKey(assignment.role) !== currentKey);
  if (nextAssignments.length === currentAssignments.length) {
    throw new Error('Assignment not found.');
  }

  const persistedAssignments = await persistScheduleAssignments(event, nextAssignments);
  await clearScheduleAssignmentClaim(event, role, 'assignment-remove-claim-cleanup');
  invalidateScheduleEventAssignmentClaimsCache(event);
  return reloadPersistedScheduleAssignments(event, persistedAssignments);
}

export async function claimParentScheduleAssignmentSlot(event: ParentScheduleEvent, user: AuthUser, role: string) {
  assertAssignmentEvent(event);
  const trimmedRole = normalizeAssignmentRole(role);
  if (!trimmedRole) {
    throw new Error('Role is required.');
  }
  assertAssignmentRoleCanBeClaimDocumentId(trimmedRole);
  const name = String(user.displayName || user.email || 'Parent').trim();
  if (!name) {
    throw new Error('Name is required.');
  }

  try {
    await withTimeout(Promise.resolve(claimAssignmentSlot(event.teamId, event.id, trimmedRole, { name })), 'Assignment claim');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST assignment claim.', 'assignment-claim', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id, role });
    await nativeClaimAssignment(event, user, trimmedRole, name);
  }
  invalidateScheduleEventAssignmentClaimsCache(event);
}

export async function releaseParentScheduleAssignmentClaim(event: ParentScheduleEvent, role: string) {
  assertAssignmentEvent(event);
  const trimmedRole = normalizeAssignmentRole(role);
  if (!trimmedRole) {
    throw new Error('Role is required.');
  }
  assertAssignmentRoleCanBeClaimDocumentId(trimmedRole);

  try {
    await withTimeout(Promise.resolve(releaseAssignmentClaim(event.teamId, event.id, trimmedRole)), 'Assignment release');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST assignment release.', 'assignment-release', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id, role });
    await nativeReleaseAssignment(event, trimmedRole);
  }
  invalidateScheduleEventAssignmentClaimsCache(event);
}

function getPracticePacketSessionId(event: Pick<ParentScheduleEvent, 'id' | 'practiceSessionId'>) {
  return compactString(event.practiceSessionId) || compactString(event.id);
}

function normalizePracticeAttendanceStatus(value: unknown): PracticeAttendanceStatus {
  return value === 'present' || value === 'late' || value === 'absent' ? value : 'not_marked';
}

function assertPracticeAttendanceManagementEvent(event: ParentScheduleEvent, user: AuthUser | null) {
  if (event.type !== 'practice') {
    throw new Error('Practice attendance is only available for practice sessions.');
  }
  if (!event.isDbGame) {
    throw new Error('Practice attendance opens after this event is tracked in the schedule.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before managing practice attendance.');
  }
  if (!event.isTeamAdmin) {
    throw new Error('Only team owners and admins can manage practice attendance.');
  }
}

async function loadPracticeSessionForAttendance(event: ParentScheduleEvent) {
  const sessionId = compactString(event.practiceSessionId);
  if (sessionId) {
    return readWithNativeFallback(
      `practice session ${event.teamId}/${sessionId}`,
      () => Promise.resolve(getPracticeSession(event.teamId, sessionId)),
      () => nativeGetDocument(`teams/${encodeURIComponent(event.teamId)}/practiceSessions/${encodeURIComponent(sessionId)}`)
    );
  }
  return readWithNativeFallback(
    `practice session by event ${event.teamId}/${event.id}`,
    () => Promise.resolve(getPracticeSessionByEvent(event.teamId, event.id)),
    async () => {
      const sessions = await nativeListCollection(`teams/${encodeURIComponent(event.teamId)}/practiceSessions`);
      return sessions.find((session) => compactString(session?.eventId) === event.id) || null;
    }
  );
}

export function buildStaffPracticeAttendance(session: any, players: any[], event: Pick<ParentScheduleEvent, 'id' | 'teamId' | 'practiceSessionId'>): StaffPracticeAttendance {
  const attendancePlayers = Array.isArray(session?.attendance?.players) ? session.attendance.players : [];
  const attendanceByPlayerId = new Map(attendancePlayers
    .map((player: any) => {
      const playerId = compactString(player?.playerId);
      return playerId ? [playerId, player] : null;
    })
    .filter(Boolean) as Array<[string, any]>);

  const rosterPlayers = (Array.isArray(players) ? players : [])
    .filter(isActiveRosterPlayer)
    .map((player: any) => {
      const playerId = compactString(player?.id);
      if (!playerId) return null;
      const saved = attendanceByPlayerId.get(playerId);
      return {
        playerId,
        displayName: normalizePlayerName(player),
        playerNumber: normalizePlayerNumber(player),
        status: normalizePracticeAttendanceStatus(saved?.status),
        checkedInAt: saved?.checkedInAt || null,
        note: compactString(saved?.note) || null
      };
    })
    .filter(Boolean) as PracticeAttendancePlayer[];

  rosterPlayers.sort((left, right) => {
    const leftNumber = compactString(left.playerNumber);
    const rightNumber = compactString(right.playerNumber);
    if (leftNumber && rightNumber && leftNumber !== rightNumber) {
      return leftNumber.localeCompare(rightNumber, undefined, { numeric: true, sensitivity: 'base' });
    }
    if (leftNumber && !rightNumber) return -1;
    if (!leftNumber && rightNumber) return 1;
    return left.displayName.localeCompare(right.displayName, undefined, { sensitivity: 'base' });
  });

  const checkedInCount = rosterPlayers.filter((player) => player.status === 'present' || player.status === 'late').length;

  return {
    sessionId: compactString(session?.id) || getPracticePacketSessionId(event) || event.id,
    teamId: event.teamId,
    eventId: event.id,
    rosterSize: rosterPlayers.length,
    checkedInCount,
    players: rosterPlayers
  };
}

export async function loadStaffPracticeAttendance(event: ParentScheduleEvent, user: AuthUser | null): Promise<StaffPracticeAttendance> {
  assertPracticeAttendanceManagementEvent(event, user);
  const [session, players] = await Promise.all([
    loadPracticeSessionForAttendance(event),
    loadPlayers(event.teamId)
  ]);
  if (!session?.id) {
    throw new Error('Practice attendance is not linked to a session yet.');
  }
  return buildStaffPracticeAttendance(session, players, event);
}

export async function saveStaffPracticeAttendance(event: ParentScheduleEvent, user: AuthUser | null, attendance: StaffPracticeAttendance): Promise<StaffPracticeAttendance> {
  assertPracticeAttendanceManagementEvent(event, user);
  const sessionId = compactString(attendance?.sessionId) || getPracticePacketSessionId(event);
  if (!sessionId) {
    throw new Error('Practice attendance is not linked to a session yet.');
  }

  const players = (Array.isArray(attendance?.players) ? attendance.players : [])
    .map((player) => ({
      playerId: compactString(player?.playerId),
      displayName: compactString(player?.displayName) || 'Player',
      playerNumber: compactString(player?.playerNumber ?? '') || null,
      status: normalizePracticeAttendanceStatus(player?.status),
      checkedInAt: player?.status === 'present' || player?.status === 'late'
        ? (player?.checkedInAt || new Date())
        : null,
      note: compactString(player?.note) || null
    }))
    .filter((player) => player.playerId);
  const recordedPlayers = players.filter((player) => player.status !== 'not_marked');

  const payload = {
    rosterSize: attendance.rosterSize,
    checkedInCount: recordedPlayers.filter((player) => player.status === 'present' || player.status === 'late').length,
    editedAt: new Date(),
    players: recordedPlayers
  };

  try {
    await withTimeout(Promise.resolve(updatePracticeAttendance(event.teamId, sessionId, payload)), 'Practice attendance save');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST practice attendance save.', 'practice-attendance-save', error, { fallback: 'rest', teamId: event.teamId, sessionId });
    await nativePatchDocument(`teams/${encodeURIComponent(event.teamId)}/practiceSessions/${encodeURIComponent(sessionId)}`, {
      attendance: {
        rosterSize: payload.rosterSize,
        checkedInCount: payload.checkedInCount,
        updatedAt: new Date(),
        editedAt: payload.editedAt,
        players: payload.players.map((player) => ({
          playerId: player.playerId,
          displayName: player.displayName,
          status: player.status,
          checkedInAt: player.checkedInAt,
          note: player.note || null
        }))
      },
      attendancePlayers: payload.checkedInCount,
      aiContext: {
        presentPlayerIds: payload.players.filter((player) => player.status === 'present' || player.status === 'late').map((player) => player.playerId),
        attendanceSummary: {
          present: payload.players.filter((player) => player.status === 'present').length,
          late: payload.players.filter((player) => player.status === 'late').length,
          absent: payload.players.filter((player) => player.status === 'absent').length
        }
      },
      updatedAt: new Date()
    });
  }

  return {
    sessionId,
    teamId: event.teamId,
    eventId: event.id,
    rosterSize: payload.rosterSize,
    checkedInCount: payload.checkedInCount,
    players
  };
}

function assertPracticePacketManagementEvent(event: ParentScheduleEvent, user: AuthUser | null) {
  if (event.type !== 'practice') {
    throw new Error('Home packets are only available for practice sessions.');
  }
  if (!event.isDbGame) {
    throw new Error('Home packets open after this practice is tracked in the schedule.');
  }
  if (!user?.uid) {
    throw new Error('Sign in before managing practice packets.');
  }
  if (!event.isTeamAdmin) {
    throw new Error('Only team owners and admins can manage practice packets.');
  }
}

function normalizeStaffPracticePacketBlocks(blocks: StaffPracticePacketBlock[]): StaffPracticePacketBlock[] {
  return (Array.isArray(blocks) ? blocks : [])
    .map((block, index) => ({
      drillId: compactString(block?.drillId) || null,
      drillTitle: compactString(block?.drillTitle) || `Home Drill ${index + 1}`,
      type: compactString(block?.type) || 'Technical',
      duration: Math.max(1, Number.parseInt(String(block?.duration || 10), 10) || 10),
      description: compactString(block?.description),
      notes: compactString(block?.notes)
    }))
    .filter((block) => block.drillTitle);
}

function normalizeStaffPracticePacketDueDate(value: StaffPracticePacketInput['dueDate']) {
  if (!value) return null;
  const parsed = normalizeScheduleDate(value);
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
}

function buildStaffPracticePacketContent(input: StaffPracticePacketInput, event: ParentScheduleEvent, user: AuthUser) {
  const blocks = normalizeStaffPracticePacketBlocks(input.blocks);
  if (!blocks.length) {
    throw new Error('Add at least one home drill before saving the packet.');
  }
  const totalMinutes = blocks.reduce((sum, block) => sum + block.duration, 0);
  const dueAt = normalizeStaffPracticePacketDueDate(input.dueDate);
  const packetTitle = compactString(input.packetTitle) || `${event.title || 'Practice'} home packet`;
  return {
    packetTitle,
    blocks,
    totalMinutes,
    dueDate: dueAt ? dueAt.toISOString() : null,
    dueAt,
    updatedAt: new Date(),
    updatedBy: user.uid
  };
}

function getStaffPracticePacketTitle(homePacket: any, event: ParentScheduleEvent) {
  return compactString(homePacket?.packetTitle) || `${event.title || 'Practice'} home packet`;
}

function getStaffPracticePacketDueDate(homePacket: any) {
  const dueDate = normalizeScheduleDate(homePacket?.dueDate || homePacket?.dueAt);
  return dueDate ? dueDate.toISOString() : null;
}

function buildStaffPracticePacketResult(event: ParentScheduleEvent, sessionId: string, homePacket: PracticeHomePacket, completions: PracticePacketCompletion[], childEvents: ParentScheduleEvent[]): StaffPracticePacket {
  return {
    sessionId,
    teamId: event.teamId,
    eventId: event.id,
    title: event.title || 'Practice',
    date: event.date,
    location: getScheduleLocationLabel(event),
    homePacket,
    completions,
    children: getPracticePacketChildren(childEvents, event),
    packetTitle: getStaffPracticePacketTitle(homePacket, event),
    dueDate: getStaffPracticePacketDueDate(homePacket),
    totalMinutes: homePacket.totalMinutes || (Array.isArray(homePacket.blocks) ? homePacket.blocks.reduce((sum, block) => sum + (Number.parseInt(String(block?.duration || 0), 10) || 0), 0) : 0)
  };
}

export async function loadStaffPracticePacket(event: ParentScheduleEvent, childEvents: ParentScheduleEvent[] = [], user: AuthUser | null): Promise<StaffPracticePacket> {
  assertPracticePacketManagementEvent(event, user);
  const session = await loadPracticeSessionForAttendance(event).catch(() => null);
  const sessionId = compactString(session?.id) || getPracticePacketSessionId(event) || event.id;
  const homePacket = (hasHomePacket(session) ? session.homePacketContent : event.practiceHomePacket) || { blocks: [], totalMinutes: 0 };
  const completions = sessionId ? normalizePracticePacketCompletions(await loadPracticePacketCompletions(event.teamId, sessionId).catch(() => [])) : [];
  return buildStaffPracticePacketResult(event, sessionId, homePacket, completions, childEvents);
}

export async function saveStaffPracticePacket(event: ParentScheduleEvent, user: AuthUser | null, input: StaffPracticePacketInput, childEvents: ParentScheduleEvent[] = []): Promise<StaffPracticePacket> {
  assertPracticePacketManagementEvent(event, user);
  const authUser = user as AuthUser;
  const homePacketContent = buildStaffPracticePacketContent(input, event, authUser);
  const homePacketReminderDueAt = homePacketContent.dueAt || event.date;
  const sessionPayload = {
    eventId: event.id,
    eventType: 'practice',
    sourcePage: 'app-schedule',
    title: event.title || 'Practice',
    date: event.date,
    location: event.location || '',
    duration: homePacketContent.totalMinutes,
    status: 'draft',
    homePacketGenerated: true,
    homePacketReminderDueAt,
    homePacketContent,
    updatedBy: authUser.uid
  };

  let sessionId = compactString(event.practiceSessionId);
  try {
    if (sessionId) {
      await withTimeout(Promise.resolve(updatePracticeSession(event.teamId, sessionId, sessionPayload)), 'Practice packet save');
    } else {
      sessionId = await withTimeout(Promise.resolve(upsertPracticeSessionForEvent(event.teamId, event.id, sessionPayload)), 'Practice packet save');
    }
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    sessionId = sessionId || event.id;
    logScheduleWarning('Falling back to REST practice packet save.', 'practice-packet-save', error, { fallback: 'rest', teamId: event.teamId, sessionId });
    await nativePatchDocument(`teams/${encodeURIComponent(event.teamId)}/practiceSessions/${encodeURIComponent(sessionId)}`, {
      ...sessionPayload,
      updatedAt: new Date()
    });
  }

  const completions = normalizePracticePacketCompletions(await loadPracticePacketCompletions(event.teamId, sessionId).catch(() => []));
  return buildStaffPracticePacketResult(event, sessionId, homePacketContent, completions, childEvents);
}

function getPracticePacketChildren(events: ParentScheduleEvent[], fallbackEvent: ParentScheduleEvent): ParentPracticePacketChild[] {
  const byId = new Map<string, ParentPracticePacketChild>();
  const candidates = (Array.isArray(events) && events.length ? events : [fallbackEvent])
    .filter((event) => event.teamId === fallbackEvent.teamId && event.id === fallbackEvent.id);
  candidates.forEach((event) => {
    if (!event.childId || byId.has(event.childId)) return;
    byId.set(event.childId, {
      id: event.childId,
      name: event.childName || 'Player'
    });
  });
  if (!byId.size && fallbackEvent.childId) {
    byId.set(fallbackEvent.childId, {
      id: fallbackEvent.childId,
      name: fallbackEvent.childName || 'Player'
    });
  }
  return [...byId.values()];
}

async function loadPracticePacketCompletions(teamId: string, sessionId: string) {
  return readWithNativeFallback(
    `packet completions ${teamId}/${sessionId}`,
    () => Promise.resolve(getPracticePacketCompletions(teamId, sessionId)),
    () => nativeListCollection(`teams/${encodeURIComponent(teamId)}/practiceSessions/${encodeURIComponent(sessionId)}/packetCompletions`)
  );
}

export type ScopedParentPracticePacket = ParentPracticePacket & { unavailableChildIds: string[]; statusUnavailable?: boolean };
type PacketTarget = Parameters<typeof sdkPackets.read>[1];
type PacketBinding = Pick<ParentPracticePacket, 'teamId' | 'eventId' | 'sessionId'> & {
  session: PacketSession;
  children: Map<ParentPracticePacketChild, ParentPracticePacketChild & { linked: boolean }>;
};

// Public packets are display data, not authority to choose a write destination.
const packetBindings = new WeakMap<ScopedParentPracticePacket, PacketBinding>();
const pendingMarks = new Map<string, Promise<PracticePacketCompletion>>();
const uncertainMarks = new Set<string>();
let packetGeneration = '';

function markKey(s: PacketSession, t: PacketTarget) {
  return JSON.stringify([s.uid, s.epoch, s.generation, t.teamId, t.sessionId, t.childId]);
}

function packetRefused(error: unknown) {
  return /(^|\/)(permission-denied|unauthenticated|invalid-argument)$/i.test(String((error as { code?: unknown })?.code));
}

function canRetryPacketRead(api: typeof sdkPackets, error: unknown) {
  return api === sdkPackets && isNativeRuntime() && !packetRefused(error) && isRetryableReadTransportError(error);
}

async function packetReadWithFallback<T>(s: PacketSession, api: typeof sdkPackets, read: (route: typeof sdkPackets) => Promise<T>) {
  try {
    return await read(api);
  } catch (error) {
    assertPacketSession(s);
    if (!canRetryPacketRead(api, error)) throw error;
    return read(nativePackets);
  }
}

async function packetAccess(s: PacketSession, teamId: string, fixedRoute?: typeof sdkPackets) {
  assertPacketSession(s);
  let api = fixedRoute ?? (s.sdk ? sdkPackets : nativePackets);
  let profile;
  try {
    profile = await api.profile(s);
  } catch (error) {
    assertPacketSession(s);
    if (fixedRoute || !canRetryPacketRead(api, error)) throw error;
    api = nativePackets;
    profile = await api.profile(s);
  } finally {
    assertPacketSession(s);
  }
  const scope = packetLinks(profile, teamId);
  async function allows(childId: string, linked: boolean) {
    const grant = scope.allows(childId, linked);
    if (grant !== undefined) return grant;
    // A key without a matching profile row needs independent live membership,
    // both when displaying the result and again at the write boundary.
    const player = await packetReadWithFallback(s, api, route => route.player(s, teamId, childId));
    assertPacketSession(s);
    return playerListsParent(player, s.uid);
  }
  return { api, allows };
}

function packetLinks(profile: Record<string, unknown> | null, teamId: string) {
  if (!profile || Object.prototype.toString.call(profile) !== '[object Object]') throw Error('Invalid packet profile');
  const array = (key: string): unknown[] => {
    if (!Object.prototype.hasOwnProperty.call(profile, key)) return [];
    if (!Array.isArray(profile[key])) throw Error('Invalid packet links');
    return profile[key];
  };
  const links = array('parentOf'), teams = array('parentTeamIds'), keys = array('parentPlayerKeys');
  function allows(childId: string, linked: boolean) {
    const key = teamId + '::' + childId;
    if (!teams.includes(teamId) || !keys.includes(key)) return false;
    let matched = false;
    for (const link of links) {
      if (!packetMap(link) || typeof link.teamId !== 'string' || link.teamId.trim() !== teamId) continue;
      const ids = [link.playerId, link.childId].filter(id => id != null && id !== '');
      if (!ids.some(id => typeof id === 'string' && id.trim() === childId)) continue;
      if (ids.some(id => typeof id !== 'string' || id.trim() !== childId) || getParentLinkKey(link) !== key) return false;
      if (linked || (link.teamId === teamId && link.playerId === childId)) matched = true;
    }
    if (matched) return true;
    return linked ? undefined : false;
  }
  return { links, allows };
}

function packetStatus(row: Record<string, unknown> | null) {
  if (row === null) return null;
  const { id, parentUserId, parentName, childId, childName, status, completedAt, updatedAt } = row;
  const [result] = normalizePracticePacketCompletions([{ id, parentUserId, parentName, childId, childName, status, completedAt, updatedAt }]);
  if (!result) throw Error('Invalid packet status');
  return result;
}

function publishedPractice(row: ParentScheduleEvent) {
  return row?.type === 'practice' && !!row.practiceHomePacketSummary && hasHomePacket({ homePacketContent: row.practiceHomePacket });
}

type PracticeSelector = Readonly<{
  mode: 'lookup' | 'intent';
  teamId: string;
  eventId: string;
  startMs: number;
  kind: 'stored' | 'recurring' | 'calendar' | 'standalone';
  masterId?: string;
  instanceDate?: string;
  trackingId?: string;
  childId?: string | null;
  sessionId?: string | null;
  prior?: ParentScheduleEvent;
}>;
type PracticeInventory = Awaited<ReturnType<typeof readPacketInventory>>;
type PacketFields = Record<string, unknown>;
type PacketTime = import('firebase/firestore').Timestamp;
const publicationBindings = new WeakMap<ParentScheduleEvent, string>();

function requirePacket(ok: unknown): asserts ok {
  if (!ok) throw Error('Practice packet unavailable.');
}

function packetMap(value: unknown): value is PacketFields {
  return !!value && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function linkedPacketIds(profile: PacketFields, teamId: string) {
  const { links, allows } = packetLinks(profile, teamId);
  const ids = new Set<string>();
  for (const link of links) {
    if (!packetMap(link) || link.teamId !== teamId) continue;
    const id = link.playerId ?? link.childId;
    if (typeof id === 'string' && validPacketId(id) && !id.startsWith('staff-team-') && allows(id, true)) ids.add(id);
  }
  return ids;
}

function packetDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function checkPracticeFields(data: PacketFields) {
  for (const key of ['eventId', 'gameId', 'seriesId', 'uid', 'calendarEventUid', 'sharedGameId', 'homeTeamId', 'awayTeamId', 'type', 'eventType', 'liveStatus']) {
    if (data[key] != null) requirePacket(validPacketId(data[key]));
  }
  for (const key of ['isSeriesMaster', 'isCancelled', 'deleted', 'isDeleted']) {
    if (key in data) requirePacket(typeof data[key] === 'boolean');
  }
}

function checkPracticeSeries(game: PacketFields) {
  const r = game.recurrence;
  requirePacket(packetMap(r) && (r.freq === 'daily' || r.freq === 'weekly'));
  for (const n of [r.interval, r.count]) if (n != null) requirePacket(typeof n === 'number' && Number.isSafeInteger(n) && n > 0);
  if (r.byDays !== undefined) requirePacket(Array.isArray(r.byDays) && r.byDays.every(d => ['SU','MO','TU','WE','TH','FR','SA'].includes(d)));
  if (r.until != null) requirePacket(r.until instanceof Timestamp || packetDay(r.until));
  if (game.exDates !== undefined) requirePacket(Array.isArray(game.exDates) && game.exDates.every(packetDay));
  const clock = (t: unknown) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  if (game.startTime != null) requirePacket(clock(game.startTime));
  const overrides = game.overrides ?? {};
  requirePacket(packetMap(overrides));
  for (const [day, change] of Object.entries(overrides)) {
    requirePacket(packetDay(day) && packetMap(change));
    checkPracticeFields(change);
    if (change.startTime != null) requirePacket(game.startTime && clock(change.startTime));
  }
  return overrides;
}

// Preserve physical paths and aliases until every duplicate has been accounted for.
function packetGames({ team, games, home, away }: PracticeInventory) {
  const shared = new Map<string, PacketFields>();
  const homePaths = new Set(home.map(r => r.path)), awayPaths = new Set(away.map(r => r.path));
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const aliasFields = ['eventId', 'calendarEventUid', 'uid'];
  const flags = ['isCancelled', 'deleted', 'isDeleted', 'isSeriesMaster'];
  const identity = ['homeTeamId', 'awayTeamId', 'type', 'eventType', 'status', 'liveStatus', 'date', 'seriesId', 'recurrence',
    'exDates', 'overrides', 'startTime', ...flags, ...aliasFields];
  for (const { path, id, data } of [...home, ...away]) {
    checkPracticeFields(data);
    for (const key of ['sharedGamePath', '_sharedGamePath']) if (key in data) requirePacket(data[key] === path);
    for (const key of ['sharedGameId', 'gameId']) if (data[key] != null) requirePacket(data[key] === id);
    requirePacket(homePaths.has(path) === (data.homeTeamId === team.id) && awayPaths.has(path) === (data.awayTeamId === team.id));
    const old = shared.get(path);
    if (old) requirePacket(identity.every(k => equal(old[k], data[k])));
    else shared.set(path, { ...data, id, _sharedGamePath: path });
  }
  const result: { data: PacketFields; keys: Set<string> }[] = [];
  function add(data: PacketFields, aliases: unknown[]) {
    const keys = new Set([data.id, ...aliases, ...aliasFields.map(k => data[k])].filter(k => k != null) as string[]);
    requirePacket(keys.size && [...keys].every(validPacketId));
    result.push({ data, keys });
    return keys;
  }
  // A leaf can name a mirror only when exactly one physical path owns it.
  const byLeaf = new Map<string, (typeof result)[number] | null>();
  for (const raw of shared.values()) {
    const data = projectSharedGameForTeam(raw, team.id);
    requirePacket(data);
    const id = raw.id as string;
    const keys = add(data, [id]);
    byLeaf.set(id, byLeaf.has(id) ? null : { data, keys });
  }
  for (const { data, id } of games) {
    checkPracticeFields(data);
    requirePacket(data.gameId == null || data.gameId === id);
    if (!data.sharedGameId) {
      requirePacket(!data.sharedGamePath && !data._sharedGamePath);
      add({ ...data, id }, []);
      continue;
    }
    const leaf = data.sharedGameId as string;
    const mirror = byLeaf.get(leaf);
    requirePacket(mirror);
    byLeaf.delete(leaf);
    const other = mirror.data;
    requirePacket((data.type ?? 'game') === other.type && equal(data.date, other.date));
    requirePacket(flags.every(k => !!data[k] === !!other[k]) && isTerminalScheduleRecord(data) === isTerminalScheduleRecord(other));
    for (const key of ['sharedGamePath', '_sharedGamePath']) if (key in data) requirePacket(data[key] === other.sharedGamePath);
    for (const key of ['homeTeamId', 'awayTeamId', 'eventType', 'seriesId', 'recurrence', 'exDates', 'overrides', 'startTime']) {
      if (data[key] != null) requirePacket(equal(data[key], other[key]));
    }
    for (const key of identity) {
      if (data[key] != null && other[key] != null) requirePacket(equal(data[key], other[key]));
    }
    mirror.keys.add(id);
    for (const key of aliasFields) if (data[key] != null) mirror.keys.add(data[key] as string);
  }
  return result;
}

function exactPractice(inventory: PracticeInventory, feeds: Awaited<ReturnType<typeof readPacketFeed>>, target: PracticeSelector) {
  const { eventId, kind, startMs, instanceDate, masterId } = target;
  const sources = packetGames(inventory);
  const games = sources.map(s => s.data);
  const tracked = getTrackedCalendarEventUidsFromLoadedGames([...games, ...inventory.games.map(row => row.data)]);
  const keys = new Set([eventId]), series = new Set<string>();
  let selected: PacketFields | undefined;
  function select(data: PacketFields, date: Date) {
    requirePacket(!selected && date.getTime() === startMs && !isTerminalScheduleRecord(data));
    requirePacket(data.eventType == null || data.eventType === 'practice');
    selected = data;
  }
  for (const source of sources) {
    const { data, keys: aliases } = source;
    const master = data.isSeriesMaster === true;
    const dated = master && [...aliases].some(id => eventId.startsWith(id + '__') && packetDay(eventId.slice(id.length + 2)));
    if (!aliases.has(eventId) && !dated) continue;
    requirePacket(data.type === 'practice' && (data.eventType == null || data.eventType === 'practice') && !isTerminalScheduleRecord(data));
    if (master) {
      requirePacket(kind === 'recurring' && masterId === data.id && instanceDate);
      const overrides = checkPracticeSeries(data);
      const change = overrides[instanceDate] as PacketFields | undefined;
      if (change) {
        requirePacket(!isTerminalScheduleRecord(change) && (change.type == null || change.type === 'practice'));
        requirePacket(change.eventType == null || change.eventType === 'practice');
        for (const key of ['id', 'eventId']) if (change[key] != null) requirePacket(change[key] === eventId);
      }
      aliases.forEach(k => series.add(k));
      if (data.seriesId) series.add(data.seriesId as string);
      const record = { ...data, date: (data.date as PacketTime).toDate() } as ScheduleEventFirestoreRecord;
      for (const occurrence of expandSchedulePracticeOccurrences(record)) {
        if (occurrence.masterId === masterId && occurrence.instanceDate === instanceDate) select(occurrence, new Date(occurrence.date));
      }
    } else {
      requirePacket(kind === 'stored' && data.id === eventId && data.recurrence == null);
      aliases.forEach(k => keys.add(k));
      select(data, (data.date as PacketTime).toDate());
    }
  }
  for (const { data, keys: aliases } of sources) {
    if (data !== selected) requirePacket(![...aliases].some(key => keys.has(key) || (key === masterId && data.id !== masterId)));
  }
  for (const event of feeds) {
    const id = getCalendarEventTrackingId(event);
    requirePacket(validPacketId(id) && id === event.id);
    // The stored copy, not the suppressed import, owns this tracking alias.
    if (kind === 'stored' && selected?.calendarEventUid === id && isTrackedCalendarEvent(event, tracked)) continue;
    if (id !== eventId) {
      requirePacket(!keys.has(id) && !keys.has(event.uid));
      continue;
    }
    requirePacket(kind === 'calendar' && isPracticeEvent(event.summary));
    requirePacket(!isCalendarOccurrenceTracked(id, event.dtstart, tracked) && !isTrackedCalendarEvent(event, tracked));
    requirePacket(!games.some(g => Math.abs((g.date as PacketTime).toDate().getTime() - event.dtstart.getTime()) < 60000));
    if (id !== event.uid) series.add(event.uid);
    select({ title: event.summary, isCancelled: event.isCancelled }, event.dtstart);
  }
  requirePacket(selected || kind === 'standalone');
  const raw = inventory.sessions.map(({ id, data }) => ({ ...data, id } as PacketFields));
  const visible = filterVisiblePracticeSessions(raw, games);
  const matches = raw.filter(session => {
    checkPracticeFields(session);
    const key = (session.eventId ?? session.id) as string;
    requirePacket(!series.has(key));
    if (keys.has(session.id as string) || keys.has(session.gameId as string)) requirePacket(keys.has(key));
    if (!keys.has(key)) return false;
    requirePacket(session.eventId != null || key === eventId);
    requirePacket(session.gameId == null || keys.has(session.gameId as string));
    return true;
  });
  requirePacket(matches.length <= 1);
  const session = matches[0];
  if (target.sessionId != null) requirePacket(session?.id === target.sessionId);
  if (!session) {
    requirePacket(selected);
    return null;
  }
  requirePacket(visible.includes(session) && !isTerminalScheduleRecord(session));
  for (const field of ['type', 'eventType']) requirePacket(session[field] == null || session[field] === 'practice');
  const instant = session.date as PacketTime;
  const when = instant.toDate();
  if (kind === 'standalone') select(session, when);
  const utcDay = new Date(startMs).toISOString().slice(0, 10);
  const exact = selected?.date instanceof Timestamp ? instant.isEqual(selected.date as PacketTime) : instant.toMillis() === startMs;
  const midnight = instant.nanoseconds === 0 && (+when === Date.parse(utcDay) || (instanceDate && +when === Date.parse(instanceDate)));
  requirePacket(selected && (exact || midnight));
  return { selected, session };
}

function packetPublication(value: unknown) {
  if (value == null) return null;
  requirePacket(packetMap(value) && Array.isArray(value.blocks));
  const { totalMinutes, updatedAt } = value;
  const minutes = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  requirePacket(totalMinutes == null || minutes(totalMinutes));
  requirePacket(!('updatedAt' in value) || updatedAt instanceof Timestamp);
  const revision = updatedAt as PacketTime | undefined;
  const blocks = value.blocks.map(block => {
    requirePacket(packetMap(block));
    const fields: PacketFields = {};
    for (const key of ['type', 'drillTitle', 'title', 'description']) {
      const text = block[key];
      requirePacket(text == null || typeof text === 'string');
      if (text != null) fields[key] = text;
    }
    const d = block.duration;
    if (d != null) {
      requirePacket(minutes(d) || (typeof d === 'string' && /^\d+$/.test(d) && minutes(Number(d))));
      fields.duration = d;
    }
    requirePacket(d != null || Object.values(fields).some(v => typeof v === 'string' && v.trim()));
    return fields;
  });
  const content = { blocks, totalMinutes };
  if (!hasHomePacket({ homePacketContent: content })) return null;
  return { content, revision: revision ? [revision.seconds, revision.nanoseconds] : null };
}

/** Internal, read-only. A display anchor never supplies an implicit intent. */
export async function loadCurrentPracticePacketRows(
  original: PacketSession, user: AuthUser, caller: Parameters<typeof runPacketOperation>[1], selector: PracticeSelector
) {
  let target: PracticeSelector;
  try {
    target = { ...selector };
    const { teamId, eventId, startMs, childId, sessionId, kind, mode, masterId, instanceDate, trackingId, prior } = target;
    requirePacket(user.uid === original.uid && [user.uid, teamId, eventId].every(validPacketId));
    requirePacket([childId, sessionId].every(id => id == null || validPacketId(id)) && !childId?.startsWith('staff-team-'));
    requirePacket(Number.isFinite(startMs) && new Date(startMs).getTime() === startMs);
    requirePacket(['stored', 'recurring', 'calendar', 'standalone'].includes(kind));
    requirePacket(kind === 'recurring' ? validPacketId(masterId) && packetDay(instanceDate) && eventId === masterId + '__' + instanceDate :
      masterId == null && instanceDate == null);
    requirePacket(kind === 'calendar' ? trackingId === eventId : trackingId == null);
    requirePacket(mode === 'lookup' ? prior == null : mode === 'intent' && childId && sessionId && prior && publicationBindings.has(prior));
  } catch {
    throw Error('Practice packet unavailable.');
  }
  return runPacketOperation(original, caller, async op => {
    const { teamId, eventId, childId, kind, startMs } = target;
    const profile = await op.step(() => readPacketProfile(op));
    const ids = linkedPacketIds(profile.data, teamId);
    requirePacket(ids.size && (childId == null || ids.has(childId)));
    const inventory = await op.step(() => readPacketInventory(original, op, profile.route, { teamId, childIds: [...ids] }));
    const team = inventory.team.data;
    const eligible = inventory.players.filter(p => isActiveRosterPlayer(p.data));
    requirePacket(isTeamActive(team) && eligible.length && (childId == null || eligible.some(p => p.id === childId)));
    const urls = (team.calendarUrls ?? []) as string[];
    requirePacket(urls.length || !team.hasCalendarSources);
    const feeds: Awaited<ReturnType<typeof readPacketFeed>> = [];
    for (let i = 0; i < urls.length; i++) feeds.push(...await op.step(() => readPacketFeed(original, op, inventory.team, i)));
    const match = exactPractice(inventory, feeds, target);
    const publication = packetPublication(match?.session.homePacketContent);
    const renewed = await op.step(() => readPacketProfile(op, profile.route === 'rest'));
    const current = linkedPacketIds(renewed.data, teamId);
    requirePacket(current.size === ids.size && [...ids].every(id => current.has(id)));
    if (!publication || !match) {
      requirePacket(target.mode === 'lookup');
      return null;
    }
    const sessionId = match.session.id as string;
    const text = (v: unknown) => typeof v === 'string' ? v : '';
    const teamName = text(team.name) || teamId;
    const identity = [original.uid, original.epoch, original.generation, teamId, kind, eventId, startMs,
      target.masterId, target.instanceDate, target.trackingId, sessionId, publication];
    const childEvents = eligible.map(({ id, data }) => {
      const row = createScheduleEvent({
        teamId, teamName, id: eventId, type: 'practice', date: new Date(startMs), isDbGame: kind === 'stored' || kind === 'recurring',
        child: { teamId, teamName, playerId: id, playerName: text(data.name) || 'Player', isLinkedParentChild: true },
        sourceType: kind === 'standalone' ? 'practice-session' : undefined,
        title: text(match.selected.title) || 'Practice', location: text(match.selected.location),
        practiceSessionId: sessionId, practiceHomePacket: publication.content
      });
      requirePacket(publishedPractice(row));
      const binding = JSON.stringify([id, identity]);
      if (target.mode === 'intent' && id === childId) requirePacket(publicationBindings.get(target.prior!) === binding);
      publicationBindings.set(row, binding);
      return row;
    });
    const event = childId == null ? childEvents[0] : childEvents.find(row => row.childId === childId);
    requirePacket(event);
    return { event, childEvents };
  });
}

export async function loadScopedParentPracticePacket(
  event: ParentScheduleEvent, childEvents: ParentScheduleEvent[], viewerUid: string,
  scope: 'selected' | 'family' = 'selected'
): Promise<ScopedParentPracticePacket | null> {
  if (!publishedPractice(event)) return null;
  const { teamId, id: eventId, childId: selected, isStaffTeamScope: eventIsStaff } = event;
  const sessionId = event.practiceSessionId ?? eventId;
  // Imported UIDs are opaque matching keys. Only the resolved session enters the document path.
  const calendarKey = event.isImported && event.sourceType === 'calendar' &&
    typeof eventId === 'string' && eventId.trim() !== '' && eventId === eventId.trim();
  if (!Array.isArray(childEvents) || ![viewerUid, teamId, sessionId].every(validPacketId) ||
      (!calendarKey && !validPacketId(eventId)) ||
      (selected != null && !validPacketId(selected))) throw Error('Invalid practice packet scope.');
  const s = capturePacketSession(viewerUid);
  assertPacketSession(s);
  const generation = JSON.stringify([s.uid, s.epoch, s.generation]);
  if (generation !== packetGeneration) {
    packetGeneration = generation;
    pendingMarks.clear();
    uncertainMarks.clear();
  }
  const rows = childEvents.filter(row => publishedPractice(row) && row.teamId === teamId && row.id === eventId &&
    (row.practiceSessionId ?? row.id) === sessionId && validPacketId(row.childId) &&
    row.isLinkedParentChild !== false && !row.isStaffTeamScope && !row.childId.startsWith('staff-team-'));
  const candidates = rows.length ? getPracticePacketChildren(rows, rows[0]) : [];
  // Keep the display fallback out of the persisted label.
  const names = new Map<string, string>();
  for (const row of rows) if (!names.has(row.childId)) names.set(row.childId, row.childName || '');
  const packet: ScopedParentPracticePacket = {
    teamId, eventId, sessionId, title: event.title || 'Practice', date: new Date(event.date),
    location: getScheduleLocationLabel(event), homePacket: structuredClone(event.practiceHomePacket!),
    children: [], completions: [], unavailableChildIds: []
  };
  if (eventIsStaff || childEvents.length === 0) return packet;
  try {
    const { api, allows } = await packetAccess(s, teamId);
    assertPacketSession(s);
    // Legacy childId links also require independent membership from current detail.
    const linked = new Set(rows.filter(row => row.isLinkedParentChild === true).map(row => row.childId));
    const grants = await Promise.allSettled(candidates.map(child => allows(child.id, linked.has(child.id))));
    assertPacketSession(s);
    if (grants.some(grant => grant.status === 'rejected')) packet.statusUnavailable = true;
    const children = candidates.filter((_, index) => {
      const grant = grants[index];
      return grant.status === 'fulfilled' && grant.value;
    });
    if (scope === 'selected' && selected != null && !children.some(child => child.id === selected)) return packet;
    packet.children = children;
    const statuses = await Promise.allSettled(children.map(async ({ id: childId }) => {
      const target = { teamId, sessionId, childId }, key = markKey(s, target);
      const unsettled = () => pendingMarks.has(key) || uncertainMarks.has(key);
      const startedPending = unsettled();
      assertPacketSession(s);
      try {
        const row = await packetReadWithFallback(s, api, route => route.read(s, target));
        const status = packetStatus(row);
        if (!status && (startedPending || unsettled())) throw Error('Unconfirmed packet status');
        return status;
      } finally {
        assertPacketSession(s);
      }
    }));
    assertPacketSession(s);
    statuses.forEach((result, index) => {
      if (result.status === 'rejected') packet.unavailableChildIds.push(children[index].id);
      else if (result.value) packet.completions.push(result.value);
    });
    const bound = new Map(children.map(c => [c, { id: c.id, name: names.get(c.id)!, linked: linked.has(c.id) }]));
    packetBindings.set(packet, { session: s, teamId, eventId, sessionId, children: bound });
    return packet;
  } catch {
    throw Error('Could not load practice packet. Please try again.');
  } finally {
    assertPacketSession(s);
  }
}

async function saveScopedMark(s: PacketSession, target: PacketTarget, key: string, linked: boolean, payload: Parameters<typeof sdkPackets.write>[2]) {
  async function granted(route?: typeof sdkPackets) {
    const { api, allows } = await packetAccess(s, target.teamId, route);
    assertPacketSession(s);
    if (!await allows(target.childId, linked)) throw Error('Packet access unavailable');
    return api;
  }
  async function confirm(route?: typeof sdkPackets) {
    const api = await granted(route);
    assertPacketSession(s);
    let row;
    try {
      row = await api.read(s, target);
    } catch (error) {
      // A missing first completion can be unreadable. Only a new user action
      // may proceed to a fresh grant and rules-checked merge in that case.
      if (!route && (error as { code?: string })?.code === 'permission-denied') return undefined;
      throw error;
    }
    assertPacketSession(s);
    if (row === null) return null;
    const status = packetStatus(row);
    uncertainMarks.delete(key);
    return status;
  }
  // Reconcile before an explicit retry; never replay in the failure handler.
  if (uncertainMarks.has(key)) {
    const found = await confirm();
    assertPacketSession(s);
    if (found) return found;
  }
  const api = await granted();
  assertPacketSession(s);
  let dispatched = false;
  try {
    await api.write(s, target, payload, () => { dispatched = true; });
  } catch (error) {
    assertPacketSession(s);
    if (!dispatched || packetRefused(error)) throw error;
    uncertainMarks.add(key);
    const found = await confirm(api);
    assertPacketSession(s);
    if (!found) throw error;
    return found;
  }
  assertPacketSession(s);
  uncertainMarks.delete(key);
  return { ...payload, id: s.uid + '__' + target.childId, status: 'completed', completedAt: new Date(), updatedAt: new Date() };
}

type PacketListener = (teamId: string, eventId: string, sessionId: string, completion: PracticePacketCompletion) => void;
const packetListeners = new Set<PacketListener>();

export function onPracticePacketConfirmed(listener: PacketListener) {
  packetListeners.add(listener);
  return () => { packetListeners.delete(listener); };
}

export async function markScopedParentPracticePacketComplete(
  packet: ScopedParentPracticePacket, user: AuthUser, child: ParentPracticePacketChild
): Promise<PracticePacketCompletion> {
  const binding = packetBindings.get(packet), bound = binding?.children.get(child);
  if (!binding || !bound || child.id !== bound.id || user?.uid !== binding.session.uid || packet.teamId !== binding.teamId ||
      packet.eventId !== binding.eventId || packet.sessionId !== binding.sessionId) throw Error('Invalid practice packet selection.');
  const { session: s, teamId, sessionId } = binding;
  assertPacketSession(s);
  const target = { teamId, sessionId, childId: bound.id }, key = markKey(s, target);
  const { parentUserId, parentName, childId, childName } = buildPracticePacketCompletionPayloadBase({
    currentUserId: s.uid, currentUser: { displayName: user.displayName, email: user.email }, childId: bound.id, childName: bound.name
  });
  if (parentUserId !== s.uid || childId !== bound.id || typeof parentName !== 'string' ||
      (childName !== null && typeof childName !== 'string')) throw Error('Invalid practice packet labels.');
  let work = pendingMarks.get(key);
  if (!work) {
    work = Promise.resolve().then(() => saveScopedMark(s, target, key, bound.linked, { parentUserId, parentName, childId, childName }))
      .then(completion => {
        assertPacketSession(s);
        for (const notify of packetListeners) notify(teamId, binding.eventId, sessionId, completion);
        return completion;
      });
    pendingMarks.set(key, work);
  }
  try {
    return await work;
  } catch {
    throw Error('Could not confirm practice packet completion. Please try again.');
  } finally {
    if (pendingMarks.get(key) === work) pendingMarks.delete(key);
    assertPacketSession(s);
  }
}

export type RideOfferInput = {
  seatCapacity: number;
  direction: RideOfferDirection;
  note?: string;
};

export type RideRequestChildInput = {
  childId: string;
  childName: string;
};

function getRideOfferGameId(event: ParentScheduleEvent, offer?: Pick<ScheduleRideOffer, 'sourceGameId'> | null) {
  return compactString(offer?.sourceGameId) || event.id;
}

function getRideRequestId(user: AuthUser, childId: string) {
  return `${user.uid}__${childId}`;
}

function assertRideshareEvent(event: ParentScheduleEvent) {
  if (!event.isDbGame) {
    throw new Error('Rideshare opens after this event is tracked in the schedule.');
  }
  if (event.isCancelled) {
    throw new Error('Rideshare is closed for cancelled events.');
  }
}

async function ensureParentTeamAccess(user: AuthUser, teamId: string) {
  if (!user?.uid || !teamId) return;
  const profile = await loadProfileDocument(user.uid) as Record<string, any>;
  const existingTeamIds = Array.isArray(profile.parentTeamIds) ? profile.parentTeamIds : [];
  const parentOf = Array.isArray(profile.parentOf) ? profile.parentOf : Array.isArray(user.parentOf) ? user.parentOf : [];
  const parentTeamIds = [...new Set([...existingTeamIds, teamId].filter(Boolean))];
  const parentPlayerKeys = [...new Set(parentOf
    .map((link: any) => link?.teamId && (link?.playerId || link?.childId) ? `${link.teamId}::${link.playerId || link.childId}` : '')
    .filter(Boolean))];
  const currentParentPlayerKeys = Array.isArray(profile.parentPlayerKeys) ? profile.parentPlayerKeys : [];
  const teamsChanged = parentTeamIds.length !== existingTeamIds.length ||
    parentTeamIds.some((id) => !existingTeamIds.includes(id));
  const keysChanged = parentPlayerKeys.length !== currentParentPlayerKeys.length ||
    parentPlayerKeys.some((key) => !currentParentPlayerKeys.includes(key));

  if (teamsChanged || keysChanged) {
    await saveProfileDocument(user.uid, {
      ...profile,
      parentTeamIds,
      parentPlayerKeys
    } as any);
  }
}

async function nativeCreateRideOfferForEvent(event: ParentScheduleEvent, user: AuthUser, input: RideOfferInput) {
  const doc = await nativeCreateDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(event.id)}/rideOffers`, {
    driverUserId: user.uid,
    driverName: user.displayName || user.email || 'Parent Driver',
    seatCapacity: Math.max(1, Number.parseInt(String(input.seatCapacity), 10) || 0),
    seatCountConfirmed: 0,
    direction: normalizeRideOfferDirection(input.direction),
    note: compactString(input.note) || null,
    status: 'open',
    createdAt: new Date(),
    updatedAt: new Date()
  });
  return doc?.id || '';
}

async function nativeRequestRideSpotForChild(event: ParentScheduleEvent, offer: ScheduleRideOffer, user: AuthUser, child: RideRequestChildInput) {
  const gameId = getRideOfferGameId(event, offer);
  const requestId = getRideRequestId(user, child.childId);
  const offerPath = `teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(gameId)}/rideOffers/${encodeURIComponent(offer.id)}`;
  const requestPath = `teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(gameId)}/rideOffers/${encodeURIComponent(offer.id)}/requests/${encodeURIComponent(requestId)}`;
  const [offerDoc, existing] = await Promise.all([
    nativeGetDocument(offerPath),
    nativeGetDocument(requestPath)
  ]);
  if (!offerDoc) throw new Error('Ride offer not found.');
  if (normalizeRideOfferStatus(offerDoc.status) !== 'open') throw new Error('Ride offer is closed.');
  const existingStatus = normalizeRideRequestStatus(existing?.status);
  if (existing && existingStatus !== 'declined' && existingStatus !== 'waitlisted') {
    throw new Error('Ride request is already active.');
  }
  const requestStatus = getScheduleRideSeatInfo({ ...offer, ...offerDoc }).seatsLeft === 0 ? 'waitlisted' : 'pending';

  await nativePatchDocument(requestPath, {
    parentUserId: user.uid,
    childId: child.childId,
    childName: child.childName || null,
    status: requestStatus,
    requestedAt: new Date(),
    respondedAt: null,
    updatedAt: new Date()
  });
  return requestId;
}

async function nativeUpdateRideRequestDecision(event: ParentScheduleEvent, offer: ScheduleRideOffer, requestId: string, status: RideRequestStatus) {
  const gameId = getRideOfferGameId(event, offer);
  const offerPath = `teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(gameId)}/rideOffers/${encodeURIComponent(offer.id)}`;
  const requestPath = `${offerPath}/requests/${encodeURIComponent(requestId)}`;
  const [offerDoc, requestDoc] = await Promise.all([
    nativeGetDocument(offerPath),
    nativeGetDocument(requestPath)
  ]);
  if (!offerDoc) throw new Error('Ride offer not found.');
  if (!requestDoc) throw new Error('Ride request not found.');
  if (normalizeRideOfferStatus(offerDoc.status) !== 'open') throw new Error('Ride offer is closed.');

  const nextSeatCount = getNextRideConfirmedSeatCount(
    Number.parseInt(String(offerDoc.seatCountConfirmed || 0), 10) || 0,
    requestDoc.status,
    status
  );
  const seatCapacity = Math.max(0, Number.parseInt(String(offerDoc.seatCapacity || 0), 10) || 0);
  if (nextSeatCount > seatCapacity) {
    throw new Error('Offer is full.');
  }

  await Promise.all([
    nativePatchDocument(requestPath, {
      status,
      respondedAt: new Date(),
      updatedAt: new Date()
    }),
    nativePatchDocument(offerPath, {
      seatCountConfirmed: nextSeatCount,
      updatedAt: new Date()
    })
  ]);
  return { seatCountConfirmed: nextSeatCount };
}

async function nativeSetRideOfferStatus(event: ParentScheduleEvent, offer: ScheduleRideOffer, status: RideOfferStatus) {
  const gameId = getRideOfferGameId(event, offer);
  await nativePatchDocument(`teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(gameId)}/rideOffers/${encodeURIComponent(offer.id)}`, {
    status: normalizeRideOfferStatus(status),
    updatedAt: new Date()
  });
}

async function nativeCancelRideRequestForChild(event: ParentScheduleEvent, offer: ScheduleRideOffer, requestId: string) {
  const gameId = getRideOfferGameId(event, offer);
  const offerPath = `teams/${encodeURIComponent(event.teamId)}/games/${encodeURIComponent(gameId)}/rideOffers/${encodeURIComponent(offer.id)}`;
  const requestPath = `${offerPath}/requests/${encodeURIComponent(requestId)}`;
  const [offerDoc, requestDoc] = await Promise.all([
    nativeGetDocument(offerPath),
    nativeGetDocument(requestPath)
  ]);
  if (!requestDoc) return;
  await nativeDeleteDocument(requestPath);
  if (!offerDoc) return;
  const nextSeatCount = getNextRideConfirmedSeatCount(
    Number.parseInt(String(offerDoc.seatCountConfirmed || 0), 10) || 0,
    requestDoc.status,
    'declined'
  );
  await nativePatchDocument(offerPath, {
    seatCountConfirmed: nextSeatCount,
    updatedAt: new Date()
  });
}

export async function loadParentScheduleRideOffers(
  event: ParentScheduleEvent,
  user: AuthUser | null = firebaseAuth.currentUser as AuthUser | null,
  childEvents: ParentScheduleEvent[] = [event],
  force = false,
  isCurrent?: () => boolean
) {
  if (!event.isDbGame || event.isCancelled) return [];
  const ride = await loadCachedRideOffers(event.teamId, event.id, {
    requesterUserId: compactString(user?.uid),
    childIds: childEvents.filter((entry) => entry.teamId === event.teamId).map((entry) => entry.childId),
    canManageTeamRequests: event.isTeamAdmin === true
  }, force, isCurrent && { isCurrent, inFlightScope: 'rideshare-panel' });
  if (!ride.ownsKey()) throw new Error('Rideshare view changed.');
  return normalizeRideOffers(ride.offers);
}

export async function createParentScheduleRideOffer(event: ParentScheduleEvent, user: AuthUser, input: RideOfferInput) {
  assertRideshareEvent(event);
  const seatCapacity = Math.max(0, Number.parseInt(String(input.seatCapacity), 10) || 0);
  if (seatCapacity <= 0) {
    throw new Error('Seat capacity must be at least 1.');
  }

  await ensureParentTeamAccess(user, event.teamId);
  const payload = {
    seatCapacity,
    direction: normalizeRideOfferDirection(input.direction),
    note: compactString(input.note),
    driverName: user.displayName || user.email || 'Parent Driver'
  };

  let result;
  try {
    result = await withTimeout(Promise.resolve(createRideOffer(event.teamId, event.id, payload)), 'Ride offer create');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST ride offer create.', 'ride-offer-create', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id });
    result = await nativeCreateRideOfferForEvent(event, user, payload);
  }
  invalidateScheduleEventRideOffersCache(event);
  return result;
}

export async function requestParentScheduleRideSpot(event: ParentScheduleEvent, offer: ScheduleRideOffer, user: AuthUser, child: RideRequestChildInput) {
  assertRideshareEvent(event);
  if (!child.childId) {
    throw new Error('Select a child first.');
  }
  const gameId = getRideOfferGameId(event, offer);
  const payload = {
    childId: child.childId,
    childName: child.childName || 'Player'
  };

  let result;
  try {
    result = await withTimeout(Promise.resolve(requestRideSpot(event.teamId, gameId, offer.id, payload)), 'Ride request create');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST ride request create.', 'ride-request-create', error, { fallback: 'rest', teamId: event.teamId, gameId: event.id, offerId: offer.id });
    result = await nativeRequestRideSpotForChild(event, offer, user, payload);
  }
  invalidateScheduleEventRideOffersCache(event);
  return result;
}

export async function updateParentScheduleRideRequestStatus(event: ParentScheduleEvent, offer: ScheduleRideOffer, requestId: string, status: RideRequestStatus) {
  assertRideshareEvent(event);
  const normalizedStatus = normalizeRideRequestStatus(status);
  if (!['confirmed', 'waitlisted', 'declined'].includes(normalizedStatus)) {
    throw new Error('Status must be confirmed, waitlisted, or declined.');
  }
  const gameId = getRideOfferGameId(event, offer);

  let result;
  try {
    result = await withTimeout(Promise.resolve(updateRideRequestStatus(event.teamId, gameId, offer.id, requestId, normalizedStatus)), 'Ride request update');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST ride request update.', 'ride-request-update', error, { fallback: 'rest', teamId: event.teamId, gameId, offerId: offer.id, requestId });
    result = await nativeUpdateRideRequestDecision(event, offer, requestId, normalizedStatus);
  }
  invalidateScheduleEventRideOffersCache(event);
  return result;
}

export async function setParentScheduleRideOfferStatus(event: ParentScheduleEvent, offer: ScheduleRideOffer, status: RideOfferStatus) {
  assertRideshareEvent(event);
  const normalizedStatus = normalizeRideOfferStatus(status);
  const gameId = getRideOfferGameId(event, offer);

  try {
    await withTimeout(Promise.resolve(closeRideOffer(event.teamId, gameId, offer.id, normalizedStatus)), 'Ride offer status update');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST ride offer status update.', 'ride-offer-status-update', error, { fallback: 'rest', teamId: event.teamId, gameId, offerId: offer.id });
    await nativeSetRideOfferStatus(event, offer, normalizedStatus);
  }
  invalidateScheduleEventRideOffersCache(event);
}

export async function cancelParentScheduleRideRequest(event: ParentScheduleEvent, offer: ScheduleRideOffer, requestId: string) {
  assertRideshareEvent(event);
  const gameId = getRideOfferGameId(event, offer);

  try {
    await withTimeout(Promise.resolve(cancelRideRequest(event.teamId, gameId, offer.id, requestId)), 'Ride request cancel');
  } catch (error) {
    if (!isNativeRuntime()) throw error;
    logScheduleWarning('Falling back to REST ride request cancel.', 'ride-request-cancel', error, { fallback: 'rest', teamId: event.teamId, gameId, offerId: offer.id, requestId });
    await nativeCancelRideRequestForChild(event, offer, requestId);
  }
  invalidateScheduleEventRideOffersCache(event);
}

export function summarizeParentScheduleRideOffers(offers: ScheduleRideOffer[]) {
  return getScheduleRideshareSummary(offers);
}
